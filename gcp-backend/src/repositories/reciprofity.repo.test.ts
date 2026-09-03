import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../config/db";
import {
  getReciprofityProductDetailRecord,
  getReciprofityRecipeGraphRecords,
  listReciprofityRecipeAuditRecords,
  listReciprofityRecipeRecords,
  replaceReciprofityRecipeTags,
} from "./reciprofity.repo";

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

test("recipe list is brand-scoped, active-only, and counts direct lines", async (t: TestContext) => {
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      assert.deepEqual(values, ["dunn_brothers"]);
      assert.match(sql, /FROM reciprofity\.recipes recipe/);
      assert.match(sql, /component\.recipe_id = recipe\.recipe_id/);
      assert.match(sql, /recipe\.brand_key = \$1/);
      assert.match(sql, /recipe\.retired_at IS NULL/);
      assert.match(sql, /SELECT COUNT\(\*\)::integer AS component_count/);
      assert.match(sql, /LEFT JOIN LATERAL/);
      assert.match(sql, /array_agg\(assignment\.tag_key ORDER BY CASE/);
      return {
        rows: [
          {
            recipe_id: "1000667",
            name: "Vanilla Pina Colada W/ Espresso (24 Oz)",
            recipe_type: "Serving Recipe",
            category: "POSSIBLE LTO",
            component_count: 9,
            sells_for_amount: "6.50",
            yield_cost_amount: "1.25",
            portion_cost_amount: "1.25",
            margin_fraction: "0.1923",
            plu_code: "1000667",
            allergens_raw: "Milk",
            tags: ["current", "lto_summer"],
          },
        ],
      };
    },
  );

  const recipes = await listReciprofityRecipeRecords("dunn_brothers");
  assert.deepEqual(recipes, [
    {
      recipeId: "1000667",
      name: "Vanilla Pina Colada W/ Espresso (24 Oz)",
      recipeType: "Serving Recipe",
      category: "POSSIBLE LTO",
      componentCount: 9,
      sellsForAmount: "6.50",
      yieldCostAmount: "1.25",
      portionCostAmount: "1.25",
      marginFraction: "0.1923",
      pluCode: "1000667",
      allergensRaw: "Milk",
      tags: ["current", "lto_summer"],
    },
  ]);
});

test("recipe detail loads one bounded recursive graph without N+1 queries", async (t: TestContext) => {
  let queryCount = 0;
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      queryCount += 1;
      const sql = queryText(query);
      assert.deepEqual(values, ["dunn_brothers", "1000667", 20]);
      assert.match(sql, /WITH RECURSIVE recipe_walk/);
      assert.match(sql, /walk\.depth < \$3::integer/);
      assert.match(sql, /NOT child\.recipe_id = ANY\(walk\.recipe_path\)/);
      assert.match(sql, /component\.brand_key = \$1/);
      assert.match(sql, /ingredient\.retired_at IS NULL/);
      assert.match(sql, /product\.retired_at IS NULL/);
      return {
        rows: [
          {
            recipes: [
              {
                recipeId: "1000667",
                name: "Recipe",
                recipeType: "Serving Recipe",
                category: null,
              },
            ],
            components: [],
            ingredients: [],
            products: [],
          },
        ],
      };
    },
  );

  const graph = await getReciprofityRecipeGraphRecords({
    brandKey: "dunn_brothers",
    recipeId: "1000667",
    maxDepth: 20,
  });

  assert.equal(queryCount, 1);
  assert.equal(graph?.recipes[0]?.recipeId, "1000667");
});

test("recipe tag replacement locks the recipe and commits one full desired set", async (t: TestContext) => {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  let released = false;
  const client = {
    async query(query: string | QueryConfig, values?: unknown[]) {
      const sql = queryText(query);
      calls.push({ sql, values });
      if (/SELECT recipe_id::text/.test(sql)) {
        return { rows: [{ recipe_id: "100" }] };
      }
      if (/SELECT assignment\.tag_key/.test(sql)) {
        return { rows: [{ tag_key: "archive_historic" }] };
      }
      return { rows: [] };
    },
    release() {
      released = true;
    },
  };
  t.mock.method(pool, "connect", async () => client as never);

  const tags = await replaceReciprofityRecipeTags({
    brandKey: "dunn_brothers",
    recipeId: "100",
    tagKeys: ["current", "lto_fall"],
    assignedByUserId: 42,
  });

  assert.deepEqual(tags, ["current", "lto_fall"]);
  assert.deepEqual(
    calls.map((call) =>
      call.sql === "BEGIN" || call.sql === "COMMIT"
        ? call.sql
        : call.sql.split(" ")[0],
    ),
    ["BEGIN", "SELECT", "SELECT", "DELETE", "INSERT", "INSERT", "COMMIT"],
  );
  assert.match(calls[1]?.sql ?? "", /FOR UPDATE/);
  assert.deepEqual(calls[4]?.values, [
    "dunn_brothers",
    "100",
    ["current", "lto_fall"],
    42,
  ]);
  assert.match(
    calls[5]?.sql ?? "",
    /INSERT INTO reciprofity\.recipe_audit_events/,
  );
  assert.deepEqual(calls[5]?.values?.slice(0, 2), ["dunn_brothers", "100"]);
  assert.deepEqual(calls[5]?.values?.[3], [
    "recipe.tag_added",
    "recipe.tag_added",
    "recipe.tag_removed",
  ]);
  assert.deepEqual(calls[5]?.values?.[4], [
    "current",
    "lto_fall",
    "archive_historic",
  ]);
  assert.deepEqual(calls[5]?.values?.slice(5, 9), [
    ["archive_historic"],
    ["current", "lto_fall"],
    42,
    calls[5]?.values?.[8],
  ]);
  assert.equal(released, true);
});

test("recipe audit history is brand-scoped, bounded, and newest-first", async (t: TestContext) => {
  let queryCount = 0;
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      queryCount += 1;
      const sql = queryText(query);
      if (queryCount === 1) {
        assert.deepEqual(values, ["dunn_brothers", "100"]);
        assert.match(sql, /FROM reciprofity\.recipes/);
        return { rows: [{ exists: 1 }] };
      }
      assert.deepEqual(values, ["dunn_brothers", "100", 50]);
      assert.match(sql, /FROM reciprofity\.recipe_audit_events/);
      assert.match(sql, /ORDER BY occurred_at DESC, audit_event_id DESC/);
      assert.match(sql, /LIMIT \$3::integer/);
      return {
        rows: [
          {
            audit_event_id: "7",
            event_key: "event-7",
            subject_type: "recipe_tag_assignment",
            subject_id: "current",
            event_type: "recipe.tag_added",
            field_name: "tags",
            old_value: null,
            new_value: "current",
            metadata: { tagSetBefore: [], tagSetAfter: ["current"] },
            actor_user_id: "42",
            actor_email_snapshot: "viewer@example.com",
            actor_display_name_snapshot: null,
            actor_type: "user",
            source: "web_app",
            change_set_id: "change-1",
            occurred_at: "2026-09-03 12:00:00+00",
          },
        ],
      };
    },
  );

  const events = await listReciprofityRecipeAuditRecords({
    brandKey: "dunn_brothers",
    recipeId: "100",
    limit: 50,
  });

  assert.equal(queryCount, 2);
  assert.deepEqual(events, [
    {
      auditEventId: "7",
      eventKey: "event-7",
      subjectType: "recipe_tag_assignment",
      subjectId: "current",
      eventType: "recipe.tag_added",
      fieldName: "tags",
      oldValue: null,
      newValue: "current",
      metadata: { tagSetBefore: [], tagSetAfter: ["current"] },
      actor: {
        userId: "42",
        email: "viewer@example.com",
        displayName: null,
        type: "user",
      },
      source: "web_app",
      changeSetId: "change-1",
      occurredAt: "2026-09-03 12:00:00+00",
    },
  ]);
});

test("saving an unchanged recipe tag set creates no false audit event", async (t: TestContext) => {
  const calls: string[] = [];
  const client = {
    async query(query: string | QueryConfig) {
      const sql = queryText(query);
      calls.push(sql);
      if (/SELECT recipe_id::text/.test(sql)) {
        return { rows: [{ recipe_id: "100" }] };
      }
      if (/SELECT assignment\.tag_key/.test(sql)) {
        return { rows: [{ tag_key: "current" }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  t.mock.method(pool, "connect", async () => client as never);

  const tags = await replaceReciprofityRecipeTags({
    brandKey: "dunn_brothers",
    recipeId: "100",
    tagKeys: ["current"],
    assignedByUserId: 42,
  });

  assert.deepEqual(tags, ["current"]);
  assert.equal(
    calls.some((sql) => /recipe_audit_events/.test(sql)),
    false,
  );
  assert.equal(
    calls.some((sql) => /DELETE FROM|INSERT INTO/.test(sql)),
    false,
  );
  assert.equal(calls.at(-1), "COMMIT");
});

test("product detail exposes only exact chart-safe history for that product", async (t: TestContext) => {
  let queryCount = 0;
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      queryCount += 1;
      const sql = queryText(query);
      assert.deepEqual(values, ["dunn_brothers", "64380"]);
      if (/FROM reciprofity\.products product/.test(sql)) {
        return {
          rows: [
            {
              product_id: "64380",
              ingredient_id: "36894",
              name: "Celery seed",
              vendor_name: "Vendor",
              item_code: "5228499",
              pack_description: "case",
              unit_raw: "1 lb",
              units_per_pack: "1",
              as_purchased_price_amount: "10.03",
              preferred: true,
              used_in_recipe: false,
              ingredient_name: "SPICE CELERY SEED WH",
            },
          ],
        };
      }
      assert.match(sql, /source_history\.product_resolution = 'exact'/);
      assert.match(sql, /source_history\.product_id = \$2::bigint/);
      assert.match(sql, /row_number\(\) OVER/);
      assert.match(sql, /history\.revision_rank = 1/);
      return { rows: [] };
    },
  );

  const detail = await getReciprofityProductDetailRecord({
    brandKey: "dunn_brothers",
    productId: "64380",
  });

  assert.equal(queryCount, 2);
  assert.equal(detail?.productId, "64380");
  assert.equal(detail?.ingredient.name, "SPICE CELERY SEED WH");
  assert.deepEqual(detail?.priceHistory, []);
});
