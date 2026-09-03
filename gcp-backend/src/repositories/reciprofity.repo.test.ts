import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../config/db";
import {
  getReciprofityRecipeGraphRecords,
  listReciprofityRecipeRecords,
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
      assert.match(sql, /COUNT\(component\.component_row_id\)/);
      return {
        rows: [
          {
            recipe_id: "1000667",
            name: "Vanilla Pina Colada W/ Espresso (24 Oz)",
            recipe_type: "Serving Recipe",
            category: "POSSIBLE LTO",
            component_count: 9,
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
