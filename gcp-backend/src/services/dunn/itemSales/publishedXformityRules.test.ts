import assert from "node:assert/strict";
import test from "node:test";
import {
  AthenaClient,
  GetQueryExecutionCommand,
  GetQueryResultsCommand,
  StartQueryExecutionCommand,
} from "@aws-sdk/client-athena";
import { pool } from "../../../config/db";
import { searchXformityCatalog } from "./xformityCatalog";
import { buildDunnItemSalesCsv } from "./itemSales.service";
import { getXformityRule } from "./xformityRegistry";

const published = {
  code: "906001",
  name: "Test Biscuit",
  plum_item_id: "91",
  plum_button_name: "TestBiscuit",
};

const secondPair = {
  ...published,
  plum_item_id: "92",
  plum_button_name: "Biscuit Counter",
};

test("a newly published item appears immediately by code and name and searches observations by its exact Plum pair", async (t) => {
  let available = false;
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (sql.includes("FROM serving.dunn_xformity_item_mappings")) {
      const codes = values[0] as string[] | undefined;
      assert.ok(!codes || codes.includes(published.code));
      return {
        rows: available
          ? [published, secondPair, { ...published, code: "2778" }]
          : [],
      };
    }
    assert.match(sql, /FROM serving.item_catalog_sync_state/);
    assert.deepEqual(values[0], ["23"]);
    const selectors = JSON.parse(String(values[1]));
    assert.deepEqual(
      selectors,
      available
        ? [
            { code: published.code, id: "91", name: "TestBiscuit" },
            { code: published.code, id: "92", name: "Biscuit Counter" },
          ]
        : [],
    );
    return {
      rows: [
        { ready: true, available_through: "2026-02-01", observations: [] },
      ],
    };
  });
  const byCode = { storeIds: [23], ids: ["xf:906001"] };
  assert.deepEqual((await searchXformityCatalog(byCode)).items, []);
  available = true;
  for (const query of [byCode, { storeIds: [23], search: "Test Biscuit" }]) {
    const { items } = await searchXformityCatalog(query);
    assert.equal(items.length, 1);
    assert.equal(items[0].itemId, "xf:906001");
    assert.equal(items[0].mappingStatus, "mapped");
    assert.deepEqual(items[0].buttonNames, ["Test Biscuit"]);
    assert.equal(items[0].storeCount, 0);
  }
  assert.equal(getXformityRule("906001"), undefined);
  assert.equal(getXformityRule("2778")?.name, "Croissant");
});

test("export resolves a formerly pending group selection once and uses its exact published Plum pair in Athena", async (t) => {
  let reads = 0;
  t.mock.method(pool, "query", async (sql: string, args: unknown[]) => {
    if (sql.includes("FROM serving.dunn_xformity_item_mappings")) {
      reads++;
      assert.deepEqual(args, [[published.code]]);
      return { rows: [published, secondPair] };
    }
    assert.match(sql, /LEFT JOIN public.dunn_daily_store_sales/);
    return {
      rows: [
        {
          store_number: "23",
          display_name: "Test store",
          business_date: "2026-02-01",
          trans_count: 0,
          net_sales: "0",
        },
      ],
    };
  });
  t.mock.method(AthenaClient.prototype, "send", async (command: unknown) => {
    if (command instanceof StartQueryExecutionCommand) {
      assert.match(
        command.input.QueryString!,
        /\(0,0,'91','TestBiscuit',false,1\)/,
      );
      assert.match(
        command.input.QueryString!,
        /\(0,1,'92','Biscuit Counter',false,1\)/,
      );
      return { QueryExecutionId: "test-published-mapping" };
    }
    if (command instanceof GetQueryExecutionCommand)
      return { QueryExecution: { Status: { State: "SUCCEEDED" } } };
    assert.ok(command instanceof GetQueryResultsCommand);
    return {};
  });
  const result = await buildDunnItemSalesCsv(
    {
      startDate: "2026-02-01",
      endDate: "2026-02-01",
      storeIds: [23],
      items: [
        { itemId: "xf:906001", itemName: "Item 906001", buttonNames: [] },
      ],
    },
    { requestId: "test", signal: new AbortController().signal },
  );
  assert.equal(reads, 1);
  assert.match(
    result.csv,
    /,906001,Test Biscuit,0,0\.00,available,0,0,xformity/,
  );
});
