import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { pool } from "../config/db";
import {
  listCatalogProductMatches,
  ProductMatchReviewConflictError,
  ProductMatchReviewNotFoundError,
  saveCatalogProductMatchReview,
  type ProductMatchDecision,
} from "./recipeCatalogProductReviews.repo";

const ingredientId = "11111111-1111-4111-8111-111111111111";
const productId = "22222222-2222-4222-8222-222222222222";
const date = new Date("2026-10-27T17:00:00Z");
const input = {
  brandKey: "mooyah",
  ingredientId,
  productId,
  userId: 1,
  decision: "bad" as ProductMatchDecision,
  notes: "Wrong cut; keep the source row.",
  expectedVersion: 0,
};
const stored = {
  decision: "bad" as ProductMatchDecision,
  notes: input.notes,
  reviewed_at: date,
  reviewed_by: 1,
  reviewer_email: "reviewer@example.com",
  version: 1,
};

test("review listing groups products and exposes real purchase evidence without leaking raw fields", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, args: unknown[]) => {
    assert.deepEqual(args, ["mooyah"]);
    if (++calls === 2)
      return {
        rows: [
          { ingredient_id: ingredientId, product_id: productId, ...stored },
        ],
      };
    assert.match(sql, /source.status = 'active'/);
    return {
      rows: [
        {
          ingredient_id: ingredientId,
          ingredient_name: "American cheese",
          source_id: "1013",
          base_unit: "oz",
          recipe_count: 36,
          product_id: productId,
          product_name: "Cheese Amer 120 Sli Yel",
          supplier: "Sysco",
          sku: "05132234",
          pack: "4 x 5 LB",
          mapping_status: "source_match",
          source_data: {
            private: "do not expose",
            links: [
              {
                sourceRefs: ["scratch/cogs/catalog.xlsx:row:3743"],
                scope: "Exact catalog name.",
              },
            ],
          },
          decision: "bad",
          notes: input.notes,
          reviewed_at: date,
          reviewed_by: 1,
          reviewer_email: "reviewer@example.com",
          version: 1,
          purchases: [
            {
              source_file: "purchases.csv",
              source_row: 735,
              purchase_date: "2026-05-30",
              store_id: "141",
              pack: "4 x 5 LB",
              raw_data: {
                "DC Prod Desc": "YELLOW AMERICAN CHEESE",
                "DC Product MFC": "Manufacturer",
                "Product Brand": "Brand",
                private: "do not expose",
              },
            },
          ],
        },
        {
          ingredient_id: ingredientId,
          ingredient_name: "American cheese",
          source_id: "1013",
          base_unit: "oz",
          recipe_count: 36,
          product_id: "33333333-3333-4333-8333-333333333333",
          product_name: "Comparable yellow cheese",
          supplier: "Ben E. Keith",
          sku: "735025",
          pack: "4 x 5 LB",
          mapping_status: "accepted",
          source_data: {
            links: [{ matchKind: "ingredient_equivalent", sourceRefs: [] }],
          },
          decision: null,
          notes: null,
          reviewed_at: null,
          reviewed_by: null,
          reviewer_email: null,
          version: null,
          purchases: null,
        },
      ],
    };
  });
  const result = await listCatalogProductMatches("mooyah", false);
  assert.deepEqual(result.summary, {
    ingredients: 1,
    links: 2,
    good: 0,
    bad: 1,
    unsure: 0,
    unreviewed: 1,
    equivalent: 1,
  });
  assert.equal(result.canReview, false);
  assert.equal(result.ingredients[0].products.length, 2);
  const [source, equivalent] = result.ingredients[0].products;
  assert.equal(source.sku, "05132234");
  assert.deepEqual(source.sourceRefs, [
    {
      fileName: "catalog.xlsx",
      row: 3743,
      label: "Row 3743",
      reference: "scratch/cogs/catalog.xlsx:row:3743",
    },
  ]);
  assert.equal(source.purchaseEvidence?.description, "YELLOW AMERICAN CHEESE");
  assert.equal(source.purchaseEvidence?.examples[0].sourceRow, 735);
  assert.equal(source.purchaseEvidence?.lastPurchase, "2026-05-30");
  assert.equal(source.history[0].reviewedBy, "reviewer@example.com");
  assert.equal(equivalent.review.version, 0);
  assert.equal(equivalent.review.decision, null);
  assert.equal(equivalent.purchaseEvidence, null);
  assert.match(equivalent.matchReason, /comparable ingredient/);
  assert.equal(JSON.stringify(result).includes("do not expose"), false);
});

test("empty catalog returns an honest zero summary", async (t) => {
  t.mock.method(pool, "query", async () => ({ rows: [] }));
  const result = await listCatalogProductMatches("mooyah");
  assert.equal(result.summary.links, 0);
  assert.equal(result.summary.ingredients, 0);
  assert.deepEqual(result.ingredients, []);
});

function fakeClient(
  t: TestContext,
  options: {
    previous?: typeof stored;
    exists?: boolean;
    historyFailure?: boolean;
    saved?: typeof stored;
  } = {},
) {
  const calls: { sql: string; args?: unknown[] }[] = [];
  let released = false;
  const client = {
    query: async (sql: string, args?: unknown[]) => {
      calls.push({ sql, args });
      if (sql.includes("FROM recipe_catalog.ingredient_products"))
        return {
          rows:
            options.exists === false ? [] : [{ ingredient_id: ingredientId }],
        };
      if (
        sql.startsWith("SELECT") &&
        sql.includes("FROM recipe_catalog.product_match_reviews")
      )
        return { rows: options.previous ? [options.previous] : [] };
      if (sql.startsWith("INSERT INTO recipe_catalog.product_match_reviews"))
        return { rows: [options.saved || stored] };
      if (
        sql.startsWith(
          "INSERT INTO recipe_catalog.product_match_review_history",
        ) &&
        options.historyFailure
      )
        throw new Error("History unavailable");
      if (sql.includes("FROM recipe_catalog.product_match_review_history"))
        return { rows: [options.saved || stored] };
      if (sql.includes("WITH RECURSIVE affected"))
        return { rows: [{ count: 36 }] };
      return { rows: [] };
    },
    release: () => {
      released = true;
    },
  };
  t.mock.method(pool, "connect", async () => client);
  return { calls, released: () => released };
}

test("first review records author/version and audit event atomically without changing source identity", async (t) => {
  const db = fakeClient(t);
  const result = await saveCatalogProductMatchReview(input);
  assert.equal(result.review.decision, "bad");
  assert.equal(result.review.version, 1);
  assert.equal(result.review.reviewedBy, "reviewer@example.com");
  assert.equal(result.review.reviewedAt, date.toISOString());
  assert.equal(result.history.length, 1);
  assert.equal(result.affectedRecipeCount, 36);
  assert.equal(db.calls[0].sql, "BEGIN READ WRITE");
  assert.match(db.calls[1].sql, /FOR UPDATE/);
  const write = db.calls.find((c) =>
    c.sql.startsWith("INSERT INTO recipe_catalog.product_match_reviews"),
  )!;
  assert.deepEqual(write.args, [
    "mooyah",
    ingredientId,
    productId,
    "bad",
    input.notes,
    1,
    1,
  ]);
  const audit = db.calls.find((c) =>
    c.sql.startsWith("INSERT INTO recipe_catalog.product_match_review_history"),
  )!;
  assert.deepEqual(audit.args, ["mooyah", ingredientId, productId, 1]);
  assert.match(
    audit.sql,
    /SELECT brand_key, ingredient_id, product_id, decision, notes, reviewed_by, reviewed_at, version/,
  );
  assert.equal(db.calls.at(-1)?.sql, "COMMIT");
  assert.equal(db.released(), true);
  assert.equal(
    db.calls.some((c) =>
      /UPDATE\s+recipe_catalog\.(?:ingredient_products|products|purchase_observations)/.test(
        c.sql,
      ),
    ),
    false,
  );
});

test("a rejected match can be restored with a new audit version", async (t) => {
  const saved = {
    ...stored,
    decision: "good" as const,
    notes: "Confirmed correct product",
    version: 2,
  };
  const db = fakeClient(t, { previous: stored, saved });
  const result = await saveCatalogProductMatchReview({
    ...input,
    decision: "good",
    notes: saved.notes,
    expectedVersion: 1,
  });
  assert.equal(result.review.decision, "good");
  assert.equal(result.review.version, 2);
  const audit = db.calls.find((c) =>
    c.sql.startsWith("INSERT INTO recipe_catalog.product_match_review_history"),
  )!;
  assert.equal(audit.args?.[3], 2);
  assert.match(audit.sql, /FROM recipe_catalog\.product_match_reviews/);
});

test("stale decisions fail before writes and roll back the transaction", async (t) => {
  const db = fakeClient(t, { previous: stored });
  await assert.rejects(
    saveCatalogProductMatchReview(input),
    ProductMatchReviewConflictError,
  );
  assert.equal(
    db.calls.some((c) => c.sql.startsWith("INSERT")),
    false,
  );
  assert.equal(db.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(db.released(), true);
});

test("missing or cross-brand links cannot be reviewed", async (t) => {
  const db = fakeClient(t, { exists: false });
  await assert.rejects(
    saveCatalogProductMatchReview(input),
    ProductMatchReviewNotFoundError,
  );
  assert.deepEqual(db.calls[1].args, ["mooyah", ingredientId, productId]);
  assert.equal(
    db.calls.some((c) => c.sql.startsWith("INSERT")),
    false,
  );
  assert.equal(db.calls.at(-1)?.sql, "ROLLBACK");
});

test("an audit failure rolls back the current decision too", async (t) => {
  const db = fakeClient(t, { historyFailure: true });
  await assert.rejects(
    saveCatalogProductMatchReview(input),
    /History unavailable/,
  );
  assert.equal(
    db.calls.some((c) => c.sql === "COMMIT"),
    false,
  );
  assert.equal(db.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(db.released(), true);
});

test("unchanged reviews do not create duplicate history or overwrite the actor", async (t) => {
  const db = fakeClient(t, { previous: stored });
  const result = await saveCatalogProductMatchReview({
    ...input,
    expectedVersion: 1,
    userId: 2,
  });
  assert.equal(result.review.reviewedBy, "reviewer@example.com");
  assert.equal(result.review.version, 1);
  assert.equal(
    db.calls.some((c) => c.sql.startsWith("INSERT")),
    false,
  );
});

test("invalid decisions, oversized notes and invalid versions are rejected before acquiring a connection", async (t) => {
  t.mock.method(pool, "connect", async () => {
    throw new Error("Must not connect");
  });
  await assert.rejects(
    saveCatalogProductMatchReview({ ...input, notes: "x".repeat(4001) }),
    TypeError,
  );
  await assert.rejects(
    saveCatalogProductMatchReview({ ...input, expectedVersion: -1 }),
    TypeError,
  );
  await assert.rejects(
    saveCatalogProductMatchReview({ ...input, decision: "approved" as never }),
    TypeError,
  );
});
