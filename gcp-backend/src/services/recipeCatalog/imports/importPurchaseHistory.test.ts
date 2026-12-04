import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Pool } from "pg";
import {
  importPurchaseHistory,
  inspectPurchaseHistory,
  purchaseCatalogDigest,
  parsePurchaseObservation,
  purchasePackKey,
  readPurchaseCsv,
  PURCHASE_HISTORY_VERSION,
  type PurchaseProduct,
  type PurchaseInspection,
} from "./importPurchaseHistory";
import { catalogId } from "./importCatalog";
import { parsePurchaseHistoryArgs } from "../../../scripts/import_recipe_catalog_purchase_history";

const product: PurchaseProduct = {
  id: "b911cc4c-4c28-4db4-b44a-6e05f3b1cb5c",
  supplier: "Sysco",
  sku: "0012345",
  name: "Source product",
  pack: "4 x 5 LB",
};
const products = new Map([
  [JSON.stringify([product.supplier, product.sku]), product],
]);
const raw = {
  "Transaction Day": "2025-01-02:THURSDAY",
  CONCEPT: "MOOYAH",
  "Dc Name": "SYSCO - DALLAS",
  DCPN: "0012345",
  Store: "141:MOOYAH.141",
  "DC Product Pck Qty": "4.0",
  "DC Product Pck Sz": "5LB",
  "DC Product UOM": "CS",
  "Total Purchases": "201.5",
  "Total Cases": "2",
  "Avg Price Per Case": "100.75",
  "DC Product UPC": "000123456789",
};
test("purchase identity keeps exact supplier SKU and only normalizes physical-pack spelling", () => {
  assert.equal(purchasePackKey("4.00 × 05.0 lb"), "4x5 LB");
  assert.equal(purchasePackKey("4 x .50 GAL"), "4x0.5 GAL");
  assert.notEqual(
    purchasePackKey("4 x .05 GAL"),
    purchasePackKey("4 x .5 GAL"),
  );
  assert.notEqual(purchasePackKey("1 x 16 OZ"), purchasePackKey("1 x 1 LB"));
  assert.equal(purchasePackKey(null), null);
  const row = parsePurchaseObservation(raw, 9, products)!;
  assert.equal(row.sku, "0012345");
  assert.equal(row.product_id, product.id);
  assert.equal(row.status, "eligible");
  assert.equal(row.source_row, 9);
  assert.equal(row.raw_data.DCPN, "0012345");
  assert.equal(
    parsePurchaseObservation({ ...raw, DCPN: "12345" }, 9, products)?.status,
    "unmatched_product",
  );
  assert.equal(
    parsePurchaseObservation(
      { ...raw, "Dc Name": "BEN E. KEITH - DALLAS" },
      9,
      products,
    )?.status,
    "unmatched_product",
  );
});
test("credits, zero quantities, EA billing and suspect packs never become purchase-price points", () => {
  for (const [change, status] of [
    [{ "Total Purchases": "-20", "Total Cases": "-1" }, "credit"],
    [{ "Total Purchases": "-20", "Total Cases": "0" }, "credit"],
    [{ "Total Purchases": "20", "Total Cases": "0" }, "zero_quantity"],
    [{ "Total Purchases": "0", "Total Cases": "1" }, "zero_spend"],
    [{ "Total Purchases": "unknown" }, "invalid_amount"],
    [{ "DC Product UOM": "EA" }, "unsupported_billing_unit"],
    [{ "DC Product Pck Sz": "0.5 LB" }, "pack_mismatch"],
    [{ "DC Product Pck Sz": "UNKNOWN" }, "pack_unverified"],
    [{ "Avg Price Per Case": "50" }, "price_not_reconciled"],
    [{ "Avg Price Per Case": "" }, "price_not_reconciled"],
  ] as const)
    assert.equal(
      parsePurchaseObservation({ ...raw, ...change }, 9, products)?.status,
      status,
    );
  assert.equal(
    parsePurchaseObservation(
      { ...raw, "Transaction Day": "2026-01-02:FRIDAY" },
      9,
      products,
    ),
    null,
  );
  assert.equal(
    parsePurchaseObservation({ ...raw, CONCEPT: "DUNN" }, 9, products),
    null,
  );
  assert.throws(
    () =>
      parsePurchaseObservation(
        { ...raw, "Transaction Day": "2025-02-30" },
        9,
        products,
      ),
    /Invalid/,
  );
});
test("streaming CSV handles BOM, preamble, quoted commas/newlines/escaped quotes and physical rows", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "purchase-csv-"));
  try {
    const file = path.join(directory, "source.csv");
    await writeFile(
      file,
      '\uFEFFProduct Analysis\r\n\r\nA,B\r\n"one, two","line\nwith ""quotes"""\r\nlast,value',
    );
    const rows: { cells: string[]; row: number }[] = [];
    const hash = await readPurchaseCsv(file, (cells, row) =>
      rows.push({ cells, row }),
    );
    assert.match(hash, /^[a-f0-9]{64}$/);
    assert.deepEqual(rows.at(-2), {
      cells: ["one, two", 'line\nwith "quotes"'],
      row: 4,
    });
    assert.deepEqual(rows.at(-1), { cells: ["last", "value"], row: 6 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("inspection retains zero rows, stable import identity, and excludes conflicting UPC identities", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "purchase-inspect-"));
  try {
    const headers = Object.keys(raw);
    const serialize = (row: Record<string, string>) =>
      headers.map((h) => `"${row[h]!.replaceAll('"', '""')}"`).join(",");
    const file = path.join(directory, "source.csv");
    await writeFile(
      file,
      [
        "Product Analysis",
        "",
        headers.join(","),
        serialize(raw),
        serialize({ ...raw, "DC Product UPC": "999999999999" }),
        serialize({
          ...raw,
          "Total Cases": "0",
          "Total Purchases": "0",
          "Avg Price Per Case": "",
        }),
      ].join("\n"),
    );
    const first = await inspectPurchaseHistory(file, [product]);
    const second = await inspectPurchaseHistory(file, [product]);
    assert.equal(first.importId, second.importId);
    assert.equal(first.sourceSha256, second.sourceSha256);
    assert.equal(first.year, 2025);
    assert.equal(
      first.importId,
      catalogId(
        "mooyah",
        "purchase-history",
        "2025",
        PURCHASE_HISTORY_VERSION,
        first.sourceSha256,
        first.catalogSha256,
      ),
    );
    assert.equal(first.observations.length, 3);
    assert.deepEqual(first.counts, { identity_conflict: 2, zero_quantity: 1 });
    assert.deepEqual(
      first.observations.map((r) => r.source_row),
      [4, 5, 6],
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("zero-padded UPC representations identify the same product", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "purchase-upc-"));
  try {
    const headers = Object.keys(raw);
    const rows = ["611628927534", "0611628927534", "00611628927534"].map(
      (upc) => ({ ...raw, "DC Product UPC": upc }),
    );
    const file = path.join(directory, "source.csv");
    await writeFile(
      file,
      [
        headers.join(","),
        ...rows.map((row) =>
          headers.map((key) => row[key as keyof typeof row]).join(","),
        ),
      ].join("\n"),
    );
    const result = await inspectPurchaseHistory(file, [product]);
    assert.deepEqual(result.counts, { eligible: 3 });
    assert.deepEqual(
      result.observations.map((row) => row.raw_data["DC Product UPC"]),
      rows.map((row) => row["DC Product UPC"]),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
const inspection: PurchaseInspection = {
  year: 2025,
  sourceFile: "source.csv",
  sourceSha256: "a".repeat(64),
  catalogSha256: purchaseCatalogDigest([product]),
  sourceStart: "2025-01-02",
  sourceEnd: "2025-01-02",
  importId: product.id,
  observations: [parsePurchaseObservation(raw, 9, products)!],
  counts: { eligible: 1 },
};
const environment = {
  APP_ENV: "staging",
  APP_PRODUCTION: "false",
  PGHOST: "test",
  PGDATABASE: "test",
  PGUSER: "test",
  PGPASSWORD: "test",
};
test("dry run never connects or writes; imports require explicit staging", async () => {
  const pool = {
    connect: async () => {
      throw new Error("Must not connect");
    },
  } as unknown as Pick<Pool, "connect">;
  assert.equal(
    (await importPurchaseHistory(pool, inspection, false, environment)).status,
    "validated",
  );
  await assert.rejects(
    () =>
      importPurchaseHistory(pool, inspection, true, {
        ...environment,
        APP_ENV: "prod",
      }),
    /staging/,
  );
  assert.equal(
    parsePurchaseHistoryArgs(["--source-file", "source.csv"]).apply,
    false,
  );
  assert.equal(
    parsePurchaseHistoryArgs(["--source-file", "source.csv"]).year,
    2025,
  );
  assert.equal(
    parsePurchaseHistoryArgs(["--source-file", "source.csv", "--year", "2026"])
      .year,
    2026,
  );
  for (const value of ["", "2026.5", "26", "1999", "2101", "--apply"])
    assert.throws(() =>
      parsePurchaseHistoryArgs([
        "--source-file",
        "source.csv",
        "--year",
        value,
      ]),
    );
  assert.throws(() => parsePurchaseHistoryArgs(["--apply"]), /required/);
});
test("repeat import verifies its raw row count and does not write duplicate observations", async () => {
  const statements: string[] = [];
  const client = {
    query: async (sql: string) => {
      statements.push(sql);
      return {
        rows: sql.includes("AS actual_count")
          ? [{ status: "active", year: 2025, row_count: 1, actual_count: "1" }]
          : [],
        rowCount: 0,
      };
    },
    release: () => {},
  };
  const pool = { connect: async () => client } as unknown as Pick<
    Pool,
    "connect"
  >;
  assert.equal(
    (await importPurchaseHistory(pool, inspection, true, environment)).status,
    "already_loaded",
  );
  assert.equal(
    statements.some((s) => /^INSERT|^UPDATE/.test(s)),
    false,
  );
  assert.equal(statements.at(-1), "COMMIT");
});
test("insertion failure rolls back the entire replacement including active-import state", async () => {
  const statements: string[] = [];
  const client = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes("INSERT INTO recipe_catalog.purchase_observations"))
        throw new Error("insert failed");
      return {
        rows: sql.includes("FROM recipe_catalog.products") ? [product] : [],
        rowCount: 1,
      };
    },
    release: () => {},
  };
  const pool = { connect: async () => client } as unknown as Pick<
    Pool,
    "connect"
  >;
  await assert.rejects(
    () => importPurchaseHistory(pool, inspection, true, environment),
    /insert failed/,
  );
  assert.equal(statements.at(-1), "ROLLBACK");
});

const raw2026: Record<string, string> = Object.fromEntries(
  Object.entries(raw).map(([key, value]) => [
    key === "Dc Name" ? "DC Name" : key,
    key === "Transaction Day" ? "2026-01-02:FRIDAY" : value,
  ]),
);
raw2026["DC Product Desc"] = 'A source description, with "quotes"';

async function withPurchaseCsv(
  headers: string[],
  rows: Record<string, string>[],
  run: (file: string) => Promise<void>,
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "purchase-year-"));
  try {
    const file = path.join(directory, "source.csv");
    await writeFile(
      file,
      [
        headers.join(","),
        ...rows.map((row) =>
          headers
            .map((key) => `"${(row[key] ?? "").replaceAll('"', '""')}"`)
            .join(","),
        ),
      ].join("\n"),
    );
    await run(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("2026 inspection selects only MOOYAH in the selected year and retains every raw status", async () => {
  const rows = [
    raw2026,
    { ...raw2026, "Total Purchases": "-100", "Total Cases": "-1" },
    { ...raw2026, "Total Purchases": "0", "Total Cases": "0" },
    { ...raw2026, "DC Product UOM": "EA" },
    { ...raw2026, DCPN: "unmatched" },
    { ...raw2026, CONCEPT: "DUNN" },
    { ...raw2026, "Transaction Day": "2025-12-31" },
  ];
  await withPurchaseCsv(Object.keys(raw2026), rows, async (file) => {
    const result = await inspectPurchaseHistory(file, [product], 2026);
    const repeat = await inspectPurchaseHistory(file, [product], 2026);
    const priorYear = await inspectPurchaseHistory(file, [product], 2025);
    assert.equal(result.year, 2026);
    assert.equal(result.observations.length, 5);
    assert.deepEqual(result.counts, {
      eligible: 1,
      credit: 1,
      zero_quantity: 1,
      unsupported_billing_unit: 1,
      unmatched_product: 1,
    });
    assert.equal(result.sourceStart, "2026-01-02");
    assert.equal(result.sourceEnd, "2026-01-02");
    assert.deepEqual(result.observations[0]!.raw_data, raw2026);
    assert.equal("Dc Name" in result.observations[0]!.raw_data, false);
    assert.equal(result.importId, repeat.importId);
    assert.notEqual(result.importId, priorYear.importId);
    assert.equal(priorYear.year, 2025);
    assert.equal(priorYear.observations.length, 1);
    assert.equal(
      result.importId,
      catalogId(
        "mooyah",
        "purchase-history",
        "2026",
        "mooyah-2026-exact-supplier-sku-pack-v3",
        result.sourceSha256,
        result.catalogSha256,
      ),
    );
  });
});

test("only the two exact DC header aliases are supported and raw keys are unchanged", async () => {
  const originalAliases = Object.fromEntries(
    Object.entries(raw2026).map(([key, value]) => [
      key === "DC Name"
        ? "Dc Name"
        : key === "DC Product Desc"
          ? "DC Prod Desc"
          : key,
      value,
    ]),
  );
  await withPurchaseCsv(
    Object.keys(originalAliases),
    [originalAliases],
    async (file) => {
      const result = await inspectPurchaseHistory(file, [product], 2026);
      assert.equal(result.observations[0]!.status, "eligible");
      assert.deepEqual(result.observations[0]!.raw_data, originalAliases);
    },
  );
  for (const [headers, message] of [
    [[...Object.keys(raw2026), "Dc Name"], /Ambiguous.*DC Name/],
    [[...Object.keys(raw2026), "DC Prod Desc"], /Ambiguous.*DC Prod Desc/],
    [
      Object.keys(raw2026).map((key) => (key === "DC Name" ? "dc name" : key)),
      /Missing.*Dc Name/,
    ],
    [
      Object.keys(raw2026).filter((key) => key !== "DC Product Desc"),
      /Missing.*DC Prod Desc/,
    ],
  ] as const)
    await withPurchaseCsv([...headers], [raw2026], async (file) => {
      await assert.rejects(
        () => inspectPurchaseHistory(file, [product], 2026),
        message,
      );
    });
});

const inspection2026: PurchaseInspection = {
  ...inspection,
  year: 2026,
  sourceStart: "2026-01-02",
  sourceEnd: "2026-01-02",
  observations: [parsePurchaseObservation(raw2026, 9, products, 2026)!],
};

test("apply rejects invalid or mixed-year inspections before connecting", async () => {
  const pool = {
    connect: async () => {
      throw new Error("Must not connect");
    },
  } as unknown as Pick<Pool, "connect">;
  for (const invalid of [
    { ...inspection2026, year: 2026.5 },
    { ...inspection2026, sourceStart: "2025-01-02" },
    { ...inspection2026, sourceEnd: "2026-02-30" },
    { ...inspection2026, observations: inspection.observations },
    { ...inspection2026, sourceEnd: "2026-01-03" },
    { ...inspection2026, observations: [] },
  ])
    await assert.rejects(
      () => importPurchaseHistory(pool, invalid, true, environment),
      /year|date bounds/,
    );
});

test("2026 import scopes its lock, supersession and metadata to 2026 and remains repeatable", async () => {
  const statements: { sql: string; values: unknown[] }[] = [];
  let existing = false;
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      statements.push({ sql, values });
      return {
        rows:
          existing && sql.includes("AS actual_count")
            ? [
                {
                  status: "active",
                  year: 2026,
                  row_count: 1,
                  actual_count: "1",
                },
              ]
            : sql.includes("FROM recipe_catalog.products")
              ? [product]
              : [],
        rowCount: 1,
      };
    },
    release: () => {},
  };
  const pool = { connect: async () => client } as unknown as Pick<
    Pool,
    "connect"
  >;
  const result = await importPurchaseHistory(
    pool,
    inspection2026,
    true,
    environment,
  );
  assert.equal(result.status, "loaded");
  assert.equal(result.year, 2026);
  assert.equal(result.parserVersion, "mooyah-2026-exact-supplier-sku-pack-v3");
  assert.deepEqual(
    statements.filter(({ sql }) => sql.includes("pg_advisory")).at(-1)?.values,
    ["recipe_catalog:mooyah:purchase-history:2026"],
  );
  const update = statements.find(({ sql }) => sql.startsWith("UPDATE"))!;
  assert.match(update.sql, /year = \$1/);
  assert.deepEqual(update.values, [2026]);
  const metadata = statements.find(({ sql }) =>
    sql.includes("INSERT INTO recipe_catalog.purchase_imports"),
  )!;
  assert.equal(metadata.values[4], "mooyah-2026-exact-supplier-sku-pack-v3");
  assert.equal(metadata.values[5], 2026);
  assert.equal(statements.at(-1)!.sql, "COMMIT");

  existing = true;
  statements.length = 0;
  assert.equal(
    (await importPurchaseHistory(pool, inspection2026, true, environment))
      .status,
    "already_loaded",
  );
  assert.equal(
    statements.some(({ sql }) => /^INSERT|^UPDATE/.test(sql)),
    false,
  );
  assert.equal(statements.at(-1)!.sql, "COMMIT");
});

test("2026 insertion failure rolls back and cannot supersede 2025", async () => {
  const statements: { sql: string; values: unknown[] }[] = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      statements.push({ sql, values });
      if (sql.includes("INSERT INTO recipe_catalog.purchase_observations"))
        throw new Error("insert failed");
      return {
        rows: sql.includes("FROM recipe_catalog.products") ? [product] : [],
        rowCount: 1,
      };
    },
    release: () => {},
  };
  const pool = { connect: async () => client } as unknown as Pick<
    Pool,
    "connect"
  >;
  await assert.rejects(
    () => importPurchaseHistory(pool, inspection2026, true, environment),
    /insert failed/,
  );
  assert.deepEqual(
    statements.find(({ sql }) => sql.startsWith("UPDATE"))!.values,
    [2026],
  );
  assert.equal(statements.at(-1)!.sql, "ROLLBACK");
});

test("annual apply revalidates the catalog pack under lock before replacing purchases", async () => {
  const statements: string[] = [];
  const client = {
    query: async (sql: string) => {
      statements.push(sql);
      return {
        rows: sql.includes("FROM recipe_catalog.products")
          ? [{ ...product, pack: "2 x 5 LB" }]
          : [],
        rowCount: 0,
      };
    },
    release: () => {},
  };
  const pool = { connect: async () => client } as unknown as Pick<
    Pool,
    "connect"
  >;
  await assert.rejects(
    () => importPurchaseHistory(pool, inspection2026, true, environment),
    /catalog changed/i,
  );
  assert.equal(statements[1], "SELECT pg_advisory_xact_lock(hashtext($1))");
  assert.ok(!statements.some((sql) => /^INSERT|^UPDATE/.test(sql)));
  assert.equal(statements.at(-1), "ROLLBACK");
});

test("annual import prices newly discovered case packs and recognizes its file on retry", async () => {
  await withPurchaseCsv(Object.keys(raw2026), [raw2026], async (file) => {
    const missing = { ...product, pack: null };
    const initial = await inspectPurchaseHistory(file, [missing], 2026);
    const updated = await inspectPurchaseHistory(
      file,
      [{ ...product, pack: "4x5 LB" }],
      2026,
    );
    let storedImportId: unknown;
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        if (sql.startsWith("SELECT id, supplier")) return { rows: [missing] };
        if (
          sql.startsWith("SELECT imported.status") &&
          values[0] === storedImportId
        )
          return {
            rows: [
              { status: "active", year: 2026, actual_count: "1", row_count: 1 },
            ],
          };
        if (sql.includes("INSERT INTO recipe_catalog.purchase_imports")) {
          storedImportId = values[0];
          assert.equal(values[3], updated.catalogSha256);
          assert.deepEqual(JSON.parse(String(values[9])), { eligible: 1 });
        }
        if (sql.includes("INSERT INTO recipe_catalog.purchase_observations")) {
          assert.equal(JSON.parse(String(values[1]))[0].status, "eligible");
        }
        return { rows: [], rowCount: 1 };
      },
      release: () => {},
    };
    const pool = { connect: async () => client } as unknown as Pick<
      Pool,
      "connect"
    >;
    const result = await importPurchaseHistory(
      pool,
      initial,
      true,
      environment,
    );
    assert.equal(result.status, "loaded");
    assert.equal(result.importId, updated.importId);
    assert.equal(storedImportId, updated.importId);
    assert.equal(result.eligibleProducts, 1);
    assert.equal(initial.observations[0]!.status, "pack_unverified");
    assert.equal(
      (await importPurchaseHistory(pool, updated, true, environment)).status,
      "already_loaded",
    );
  });
});
