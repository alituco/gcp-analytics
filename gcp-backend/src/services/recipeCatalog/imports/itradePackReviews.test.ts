import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import {
  parsePurchaseObservation,
  type PurchaseProduct,
} from "./importPurchaseHistory";
import {
  backfillItradePurchasePacks,
  findItradePurchasePacks,
  reclassifyItradePurchases,
} from "./itradePackReviews";

const catalogProduct: PurchaseProduct = {
  id: "00000000-0000-4000-8000-000000000001",
  supplier: "Sysco",
  sku: "00123",
  name: "Example product",
  pack: null,
};
const expected = [{ productId: catalogProduct.id, packKey: "8x1.5 LB" }];

function projectedUpload(
  sourceRows: Record<string, string>[],
  product = catalogProduct,
) {
  const catalog = [product];
  const lookup = new Map([
    [JSON.stringify([product.supplier, product.sku]), product],
  ]);
  const rows = sourceRows.map((overrides, index) => {
    const row = parsePurchaseObservation(
      {
        CONCEPT: "MOOYAH",
        Store: "101",
        "Transaction Day": "2026-11-18",
        "DC Name": "SYSCO DALLAS",
        DCPN: product.sku,
        "DC Product Desc": product.name,
        "DC Product Pck Qty": "8",
        "DC Product Pck Sz": "1.5 LB",
        "DC Product UOM": "CS",
        "DC Product UPC": "123456789012",
        "Total Purchases": "80",
        "Total Cases": "2",
        "Avg Price Per Case": "40",
        ...overrides,
      },
      index + 2,
      lookup,
      2026,
    );
    assert.ok(row);
    return row;
  });
  return { rows, catalog };
}

function history(rows: unknown[]) {
  return { query: async () => ({ rows }) } as unknown as Pick<Pool, "query">;
}

test("consistent case purchases automatically resolve one catalog pack", async () => {
  const input = projectedUpload([
    {},
    {},
    { "DC Product Pck Sz": "1.50 lb", "DC Product UPC": "00123456789012" },
    { "DC Product UPC": "UNKNOWN" },
    { "DC Product UOM": "EA", "DC Product UPC": "999456789012" },
  ]);
  assert.deepEqual(await findItradePurchasePacks(history([]), input), expected);
});

test("a pack needs a matched product with a missing pack and a usable case price", async () => {
  const ignored: Record<string, string>[] = [
    { "DC Product UOM": "EA" },
    { "Avg Price Per Case": "51" },
    { "Avg Price Per Case": "" },
    { "Total Purchases": "-80", "Total Cases": "-2" },
    { "Total Purchases": "0", "Total Cases": "0" },
    { "DC Product Pck Sz": "1.5 UNKNOWN" },
    { DCPN: "missing-sku" },
  ];
  for (const row of ignored) {
    assert.deepEqual(
      await findItradePurchasePacks(history([]), projectedUpload([row])),
      [],
      JSON.stringify(row),
    );
  }
  const known = projectedUpload([{}], { ...catalogProduct, pack: "10x1 LB" });
  assert.deepEqual(await findItradePurchasePacks(history([]), known), []);
});

test("contradictory case packs and UPCs stay excluded", async () => {
  const alternatives: Record<string, string>[] = [
    { "DC Product UPC": "999456789012" },
    { "DC Product Pck Qty": "4" },
    {
      "DC Product Pck Qty": "4",
      "Total Cases": "-2",
      "Total Purchases": "-80",
    },
  ];
  for (const alternative of alternatives) {
    const input = projectedUpload([{}, alternative]);
    assert.deepEqual(await findItradePurchasePacks(history([]), input), []);
  }
});

test("an adopted case pack prices only qualifying rows in the upload", async () => {
  const input = projectedUpload([
    {},
    { "DC Product UOM": "EA" },
    { "Avg Price Per Case": "12" },
    { "Total Purchases": "-80", "Total Cases": "-2" },
    { DCPN: "unknown-sku" },
  ]);
  const packs = await findItradePurchasePacks(history([]), input);
  reclassifyItradePurchases(input.rows, packs);
  assert.deepEqual(
    input.rows.map((row) => row.status),
    [
      "eligible",
      "unsupported_billing_unit",
      "price_not_reconciled",
      "credit",
      "unmatched_product",
    ],
  );
});

const matchingCase = {
  product_id: catalogProduct.id,
  pack_key: expected[0]!.packKey,
  upc: "123456789012",
  conflict: false,
  eligible_price: true,
};

test("prior active case evidence and the upload must agree", async () => {
  const input = projectedUpload([{}]);
  assert.deepEqual(
    await findItradePurchasePacks(history([matchingCase]), input),
    expected,
  );
  for (const past of [
    { ...matchingCase, upc: "999456789012", eligible_price: false },
    { ...matchingCase, pack_key: "4x1.5 LB", eligible_price: false },
    { ...matchingCase, conflict: true },
  ]) {
    assert.deepEqual(await findItradePurchasePacks(history([past]), input), []);
  }
});

test("a previously imported case pack can be reconciled without another upload", async () => {
  assert.deepEqual(
    await findItradePurchasePacks(history([matchingCase])),
    expected,
  );
  assert.deepEqual(
    await findItradePurchasePacks(
      history([{ ...matchingCase, eligible_price: false }]),
    ),
    [],
  );
});

test("ambiguity on another product does not exclude a consistent supplier pack", async () => {
  const other = {
    ...matchingCase,
    product_id: "00000000-0000-4000-8000-000000000002",
  };
  assert.deepEqual(
    await findItradePurchasePacks(
      history([other, matchingCase, { ...other, upc: "999456789012" }]),
    ),
    expected,
  );
});

test("backfill updates the affected import once and a retry has no writes", async () => {
  const importId = "00000000-0000-4000-8000-000000000123";
  const packParams = [[catalogProduct.id], [matchingCase.pack_key]];
  let resolved = false;
  let recounts = 0;
  let releases = 0;
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT p.id AS product_id")) {
        return { rows: resolved ? [] : [matchingCase] };
      }
      if (sql.startsWith("UPDATE recipe_catalog.products")) {
        assert.equal(resolved, false);
        assert.deepEqual(params, packParams);
        resolved = true;
        return { rowCount: 1 };
      }
      if (sql.startsWith("WITH promoted")) {
        assert.deepEqual(params, packParams);
        return { rows: [{ import_id: importId, total: 3 }] };
      }
      if (sql.startsWith("UPDATE recipe_catalog.purchase_imports")) {
        assert.deepEqual(params, [[importId]]);
        recounts++;
        return { rowCount: 1 };
      }
      if (
        sql === "BEGIN" ||
        sql === "COMMIT" ||
        sql.includes("pg_advisory_xact_lock")
      ) {
        return { rows: [] };
      }
      throw new Error("Unexpected SQL: " + sql);
    },
    release: () => {
      releases++;
    },
  };
  const db = { connect: async () => client } as unknown as Pick<
    Pool,
    "connect"
  >;
  assert.deepEqual(await backfillItradePurchasePacks(db), {
    products: 1,
    eligibleRows: 3,
  });
  assert.deepEqual(await backfillItradePurchasePacks(db), {
    products: 0,
    eligibleRows: 0,
  });
  assert.equal(recounts, 1);
  assert.equal(releases, 2);
});
