import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import {
  comparePurchaseUpload,
  ingestPurchaseUpload,
} from "./ingestPurchaseUpload";
import {
  parsePurchaseObservation,
  inspectPurchaseHistory,
  type PurchaseProduct,
} from "./importPurchaseHistory";

const product = {
  id: "ac015936-5535-4043-93b2-bbba41f027ea",
  name: "Onion",
  supplier: "Sysco",
  sku: "00123",
  pack: "1 x 5 LB",
};
const catalog = new Map([
  [JSON.stringify([product.supplier, product.sku]), product],
]);
const raw: Record<string, string> = {
  "Transaction Day": "2026-04-15",
  CONCEPT: "MOOYAH",
  "DC Name": "SYSCO - DALLAS",
  DCPN: product.sku,
  Store: "141:MOOYAH.141",
  "DC Product Pck Qty": "1",
  "DC Product Pck Sz": "5LB",
  "DC Product UOM": "CS",
  "DC Product UPC": "0611628927534",
  UPC: "222222",
  "DC Product MFC": "Manufacturer A",
  "DC Account Number": "0005",
  "DC Product Desc": "Onion",
  "Total Purchases": "30",
  "Total Cases": "2",
  "Avg Price Per Case": "15",
};
function obs(changes: Record<string, string> = {}, index = 1) {
  return parsePurchaseObservation(
    { ...raw, ...changes },
    index,
    catalog,
    2026,
  )!;
}
async function withFile(
  rows: Record<string, string>[],
  run: (file: string) => Promise<void>,
  headers = Object.keys(raw),
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "itrade-tests-"));
  try {
    const file = path.join(dir, "purchases.csv");
    await writeFile(
      file,
      [
        headers.join(","),
        ...rows.map((row) =>
          headers.map((header) => row[header] ?? "").join(","),
        ),
      ].join("\n"),
    );
    await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
test("day, store, DC account and manufacturer preserve real splits including identical totals", () => {
  const existing = obs();
  const secondAccount = obs({ "DC Account Number": "0006" });
  const secondManufacturer = obs({ "DC Product MFC": "Manufacturer B" });
  const later = obs({ "Transaction Day": "2026-04-16" });
  const result = comparePurchaseUpload(
    [secondAccount, secondManufacturer, later],
    [existing],
  );
  assert.deepEqual(result.additions, [
    secondAccount,
    secondManufacturer,
    later,
  ]);
  assert.equal(result.errorCount, 0);
});
test("one full identity with the same aggregate is harmless across reordered files and repeated rows", () => {
  const existing = obs();
  const duplicate = obs(
    {
      "Total Purchases": "30.00",
      "Total Cases": "2.0",
      "DC Product UPC": "611628927534",
    },
    4,
  );
  const added = obs({ "DC Account Number": "0006" }, 6);
  const copy = { ...added, source_row: 7 };
  const result = comparePurchaseUpload(
    [added, duplicate, copy, existing],
    [existing, existing],
  );
  assert.deepEqual(result.additions, [added]);
  assert.equal(result.matchedRows, 3);
  assert.equal(result.errorCount, 0);
});
test("a corrected or contradictory same-key daily total flags the whole upload", () => {
  const changed = obs(
    { "Total Purchases": "32", "Avg Price Per Case": "16" },
    4,
  );
  for (const [incoming, stored] of [
    [[changed], [obs()]],
    [[obs(), changed], []],
  ]) {
    const result = comparePurchaseUpload(incoming!, stored!);
    assert.equal(result.errorCount, 1);
    assert.match(result.issues[0]!, /Conflicting purchases.*file row 4/);
  }
});
test("auto-detect the MOOYAH year with reordered headers; reject mixed years or missing identity dimensions", async () => {
  await withFile(
    [raw, { ...raw, CONCEPT: "DUNN", "Transaction Day": "2025-04-15" }],
    async (file) => {
      const result = await inspectPurchaseHistory(file, [product], null);
      assert.equal(result.year, 2026);
      assert.equal(result.observations.length, 1);
    },
    Object.keys(raw).reverse(),
  );
  await withFile(
    [raw, { ...raw, "Transaction Day": "2025-04-15" }],
    async (file) => {
      await assert.rejects(
        inspectPurchaseHistory(file, [product], null),
        /each calendar year/,
      );
    },
  );
  await withFile(
    [raw],
    async (file) => {
      await assert.rejects(
        inspectPurchaseHistory(file, [product], null),
        /DC Account Number/,
      );
    },
    Object.keys(raw).filter((field) => field !== "DC Account Number"),
  );
});
function mockPool(
  respond: (sql: string, values: unknown[]) => unknown[],
  catalogProduct: PurchaseProduct = product,
) {
  const statements: string[] = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      statements.push(sql);
      const rows = sql.startsWith("SELECT id,supplier,sku,name,pack")
        ? [{ ...catalogProduct }]
        : respond(sql, values);
      const rowCount = sql.includes(
        "INSERT INTO recipe_catalog.purchase_observations",
      )
        ? JSON.parse(values[1] as string).length
        : rows.length;
      return { rows, rowCount };
    },
    release: () => {},
  };
  const pool = {
    query: async () => ({ rowCount: 1, rows: [catalogProduct] }),
    connect: async () => client,
  } as unknown as Pick<Pool, "query" | "connect">;
  return { statements, pool };
}
test("preview performs zero writes; changed digest rolls back without writing", async () => {
  const { pool, statements } = mockPool(() => []);
  await withFile([raw], async (file) => {
    const opts = {
      filePath: file,
      fileName: "purchases.csv",
      actorId: "admin",
      apply: false,
    };
    const preview = await ingestPurchaseUpload(pool, opts);
    assert.equal(preview.newRows, 1);
    assert.equal(preview.eligibleCount, 1);
    assert.equal(preview.canImport, true);
    assert.match(statements[0]!, /READ ONLY/);
    assert.ok(!statements.some((sql) => sql.includes("INSERT INTO")));
    await assert.rejects(
      ingestPurchaseUpload(pool, {
        ...opts,
        apply: true,
        expectedSha256: "0".repeat(64),
      }),
      /differs from the preview/,
    );
    assert.equal(statements.at(-1), "ROLLBACK");
    assert.ok(!statements.some((sql) => sql.includes("INSERT INTO")));
  });
});
test("a consistent supplier case pack is priced in preview, saved on import, and replayed without duplicate purchases", async () => {
  let stored: ReturnType<typeof obs>[] = [];
  const { pool, statements } = mockPool(
    (sql, values) => {
      if (sql.includes("o.purchase_date BETWEEN")) return stored;
      if (sql.includes("UPDATE recipe_catalog.products")) {
        assert.deepEqual(values, [[product.id], ["1x5 LB"]]);
        return [{}];
      }
      if (sql.includes("INSERT INTO recipe_catalog.purchase_observations"))
        stored = JSON.parse(values[1] as string);
      return [];
    },
    { ...product, pack: null },
  );
  await withFile([raw, raw], async (file) => {
    const options = {
      filePath: file,
      fileName: "purchases.csv",
      actorId: "admin",
      apply: false,
    };
    const preview = await ingestPurchaseUpload(pool, options);
    assert.equal(preview.canImport, true);
    assert.equal(preview.newRows, 1);
    assert.equal(preview.matchedRows, 1);
    assert.equal(preview.eligibleCount, 1);
    assert.equal(preview.excludedCount, 0);
    assert.deepEqual(preview.pricingExceptions, []);
    assert.match(statements[0]!, /READ ONLY/);
    assert.ok(
      !statements.some((sql) =>
        /\b(INSERT INTO|UPDATE recipe_catalog|DELETE FROM)\b/i.test(sql),
      ),
    );

    const imported = await ingestPurchaseUpload(pool, {
      ...options,
      apply: true,
      expectedSha256: preview.sha256,
    });
    assert.equal(imported.status, "imported");
    assert.equal(imported.eligibleCount, 1);
    assert.deepEqual(
      stored.map((row) => [row.pack_key, row.status]),
      [["1x5 LB", "eligible"]],
    );
    assert.ok(
      statements.some((sql) => sql.includes("UPDATE recipe_catalog.products")),
    );
    assert.equal(statements.at(-1), "COMMIT");

    statements.length = 0;
    const replay = await ingestPurchaseUpload(pool, {
      ...options,
      apply: true,
    });
    assert.equal(replay.status, "already_imported");
    assert.equal(replay.newRows, 0);
    assert.equal(replay.matchedRows, 2);
    assert.ok(
      !statements.some((sql) =>
        /\b(INSERT INTO|UPDATE recipe_catalog|DELETE FROM)\b/i.test(sql),
      ),
    );
  });
});
test("a conflicting case size in this file or in prior purchases is retained without establishing a pricing pack", async () => {
  const differentCase = { ...raw, "DC Product Pck Sz": "10LB" };
  const previousCase = {
    product_id: product.id,
    pack_key: "1x10 LB",
    upc: "611628927534",
    conflict: false,
    eligible_price: true,
  };
  for (const scenario of [
    { rows: [raw, differentCase], history: [] },
    { rows: [raw], history: [previousCase] },
  ]) {
    let stored: ReturnType<typeof obs>[] = [];
    const { pool, statements } = mockPool(
      (sql, values) => {
        if (sql.includes("p.id AS product_id")) return scenario.history;
        if (sql.includes("INSERT INTO recipe_catalog.purchase_observations"))
          stored = JSON.parse(values[1] as string);
        return [];
      },
      { ...product, pack: null },
    );
    await withFile(scenario.rows, async (file) => {
      const options = {
        filePath: file,
        fileName: "purchases.csv",
        actorId: "admin",
        apply: false,
      };
      const preview = await ingestPurchaseUpload(pool, options);
      assert.equal(preview.eligibleCount, 0);
      assert.equal(preview.excludedCount, scenario.rows.length);
      assert.equal(preview.errorCount, 0);
      const result = await ingestPurchaseUpload(pool, {
        ...options,
        apply: true,
        expectedSha256: preview.sha256,
      });
      assert.equal(result.status, "imported");
      assert.deepEqual(
        stored.map((r) => r.raw_data["DC Product Pck Sz"]),
        scenario.rows.map((r) => r["DC Product Pck Sz"]),
      );
      assert.ok(stored.every((row) => row.status !== "eligible"));
      assert.ok(
        !statements.some((sql) =>
          sql.includes("UPDATE recipe_catalog.products"),
        ),
      );
    });
  }
});
test("case pricing uses a trusted UPC across years and excludes other selling units without blocking purchases", async () => {
  let stored: ReturnType<typeof obs>[] = [];
  const { pool, statements } = mockPool((sql, values) => {
    if (sql.includes("bool_or")) {
      assert.doesNotMatch(sql, /i[.]year/);
      assert.deepEqual(values, [[product.id]]);
      return [
        {
          product_id: product.id,
          pack_key: "1x5 LB",
          upc: "611628927534",
          eligible: true,
        },
      ];
    }
    if (sql.includes("INSERT INTO recipe_catalog.purchase_observations"))
      stored = JSON.parse(values[1] as string);
    return [];
  });
  await withFile(
    [
      raw,
      { ...raw, "DC Product UPC": "999999" },
      { ...raw, "DC Product UOM": "EA", "DC Product UPC": "333333" },
    ],
    async (file) => {
      const options = {
        filePath: file,
        fileName: "purchases.csv",
        actorId: "admin",
        apply: false,
      };
      const preview = await ingestPurchaseUpload(pool, options);
      assert.equal(preview.canImport, true);
      assert.equal(preview.errorCount, 0);
      assert.equal(preview.eligibleCount, 1);
      assert.equal(preview.excludedCount, 2);
      assert.equal(preview.pricingExceptions.length, 1);
      assert.deepEqual(
        preview.pricingExceptions[0]?.reasons
          .map((reason) => reason.status)
          .sort(),
        ["identity_conflict", "unsupported_billing_unit"],
      );
      await ingestPurchaseUpload(pool, { ...options, apply: true });
      assert.deepEqual(
        stored.map((row) => row.status),
        ["eligible", "identity_conflict", "unsupported_billing_unit"],
      );
      assert.equal(stored[1]?.raw_data["DC Product UPC"], "999999");
      assert.equal(statements.at(-1), "COMMIT");
    },
  );
});
test("different case UPCs without an approved case identity stay excluded across files", async () => {
  for (const prior of [
    [],
    [
      {
        product_id: product.id,
        pack_key: "1x5 LB",
        upc: "999999",
        eligible: false,
      },
    ],
  ]) {
    const { pool } = mockPool((sql) => (sql.includes("bool_or") ? prior : []));
    const rows = prior.length
      ? [raw]
      : [raw, { ...raw, "DC Product UPC": "999999" }];
    await withFile(rows, async (file) => {
      const result = await ingestPurchaseUpload(pool, {
        filePath: file,
        fileName: "purchases.csv",
        actorId: "admin",
        apply: false,
      });
      assert.equal(result.canImport, true);
      assert.equal(result.errorCount, 0);
      assert.equal(result.excludedCount, rows.length);
      assert.equal(result.eligibleCount, 0);
      assert.equal(result.pricingExceptions[0]?.caseUpcs?.length, 2);
    });
  }
});
test("failed observation insert rolls back the import metadata and frees the transaction", async () => {
  const { pool, statements } = mockPool((sql) => {
    if (sql.includes("INSERT INTO recipe_catalog.purchase_observations"))
      throw Error("row rejected");
    return [];
  });
  await withFile([raw], async (file) => {
    await assert.rejects(
      ingestPurchaseUpload(pool, {
        filePath: file,
        fileName: "purchases.csv",
        apply: true,
        actorId: "admin",
      }),
      /row rejected/,
    );
    assert.ok(statements.some((sql) => sql.includes("pg_advisory_xact_lock")));
    assert.equal(statements.at(-1), "ROLLBACK");
  });
});

test("invoice preview warns for a new supplier SKU and an unmapped unit change while leaving import available", async () => {
  const known = {
    supplier: product.supplier,
    pack: product.pack,
    billing: "CS",
    masterCount: null,
    masterSize: null,
    masterUnit: null,
  };
  const { pool } = mockPool((sql) =>
    sql.includes('AS "masterUnit"')
      ? [
          { ...known, sku: product.sku },
          { ...known, sku: "OLD-UNLINKED" },
        ]
      : [],
  );
  await withFile(
    [
      { ...raw, DCPN: "NEW" },
      { ...raw, DCPN: "NEW", Store: "142:MOOYAH.142" },
      { ...raw, DCPN: "OLD-UNLINKED" },
      { ...raw, "DC Product UOM": "EA" },
      { ...raw, "Total Purchases": "80" },
    ],
    async (filePath) => {
      const result = await ingestPurchaseUpload(pool, {
        filePath,
        fileName: "purchases.csv",
        actorId: "admin",
        apply: false,
      });
      assert.equal(result.canImport, true);
      assert.deepEqual(
        result.invoiceWarnings.map((w) => [w.sku, w.warning]),
        [
          ["NEW", "New SKU"],
          [product.sku, "Measurement changed"],
        ],
      );
    },
  );
});
