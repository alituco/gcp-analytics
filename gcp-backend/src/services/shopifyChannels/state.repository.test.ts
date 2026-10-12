import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import type { PoolClient } from "pg";
import { SHOP_DOMAIN } from "../dbacSales/filters";
import {
  addressKey,
  type Account,
  type Binding,
  type Override,
} from "./classifier";

test("channel state reads live mappings in one query and retains linked-address evidence", async (t) => {
  const req = createRequire(__filename);
  const dbId = req.resolve("../../config/db"),
    oldDb = req.cache[dbId];
  req.cache[dbId] = Object.assign(new Module(dbId), {
    exports: { pool: {} },
    loaded: true,
  });
  const repoId = req.resolve("../../repositories/shopifyChannels.repo"),
    oldRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (oldDb) req.cache[dbId] = oldDb;
    else delete req.cache[dbId];
    if (oldRepo) req.cache[repoId] = oldRepo;
    else delete req.cache[repoId];
  });
  const { loadChannelState } = req(
    repoId,
  ) as typeof import("../../repositories/shopifyChannels.repo");
  type StoredState = {
    revision: number | null;
    accounts: Account[];
    bindings: Binding[];
    overrides: Override[];
    resolutions: { order_id: string; evidence_hash: string }[];
  };
  let stored: StoredState = {
    revision: 41,
    accounts: [
      {
        id: "company-a",
        name: "Alpha",
        channel: "wholesale",
        requireReview: false,
        revision: 3,
        source: "admin",
      },
      {
        id: "company-b",
        name: "Beta",
        channel: "cpg",
        requireReview: true,
        revision: 2,
        source: "workbook",
      },
    ],
    bindings: [
      {
        customerId: "gid://shopify/Customer/9007199254740993",
        accountId: "company-a",
        channel: null,
        requireReview: false,
        acceptedSignals: ["accepted-a"],
        source: "admin",
      },
      {
        customerId: "gid://shopify/Customer/2",
        accountId: null,
        channel: "fh_roasted",
        requireReview: false,
        acceptedSignals: [],
        source: "admin",
      },
    ],
    overrides: [
      { orderId: "9007199254740995", accountId: null, channel: "ecomm" },
    ],
    resolutions: [{ order_id: "9007199254740997", evidence_hash: "hash" }],
  };
  const address = {
    address1: "101 Main Street",
    zip: "55101-2345",
    countryCodeV2: "US",
  };
  const addresses = [
    { account_id: "company-a", shipping: address, billing: address },
    {
      account_id: "company-b",
      shipping: { ...address, address1: "101 Main St" },
      billing: null,
    },
    {
      account_id: "company-b",
      shipping: { address1: "Incomplete" },
      billing: null,
    },
  ];
  const calls: { sql: string; values?: unknown[] }[] = [];
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      return {
        rows: sql.includes("AS bindings")
          ? [structuredClone(stored)]
          : addresses,
      };
    },
  } as unknown as Pick<PoolClient, "query">;

  const state = await loadChannelState(client);
  assert.equal(calls.length, 2);
  const mappingRead = calls[0];
  assert.deepEqual(mappingRead.values, [SHOP_DOMAIN]);
  for (const table of [
    "revisions",
    "accounts",
    "customer_links",
    "order_overrides",
    "review_resolutions",
  ])
    assert.match(
      mappingRead.sql,
      new RegExp(`FROM app_shopify_channels\\.${table} WHERE shop_domain=\\$1`),
    );
  assert.ok(mappingRead.sql.includes("jsonb_agg(a ORDER BY a.name)"));
  assert.ok(mappingRead.sql.includes("customer_id::text"));
  assert.ok(mappingRead.sql.includes("order_id::text"));
  assert.equal(state.revision, 41);
  assert.deepEqual([...state.accounts.values()], stored.accounts);
  assert.deepEqual([...state.bindings.values()], stored.bindings);
  assert.deepEqual([...state.overrides.values()], stored.overrides);
  assert.deepEqual([...state.resolutions], [["9007199254740997", "hash"]]);
  assert.equal(
    state.bindings.get("gid://shopify/Customer/9007199254740993")?.channel,
    null,
  );
  assert.equal(state.bindings.get("gid://shopify/Customer/2")?.accountId, null);
  assert.deepEqual(
    [...state.addressAccounts.get(addressKey(address)!)!],
    ["company-a", "company-b"],
  );
  assert.equal(state.addressAccounts.size, 1);
  assert.deepEqual(calls[1].values, [SHOP_DOMAIN]);
  assert.match(
    calls[1].sql,
    /l\.shop_domain=i\.shop_domain AND l\.customer_id=i\.customer_id/,
  );

  // New revisions and decisions are read again on every call, including calls
  // on the same client; no state cache may weaken preview/save validation.
  calls.length = 0;
  stored = {
    ...stored,
    revision: 42,
    overrides: [
      { orderId: "9007199254740995", accountId: "company-b", channel: "cpg" },
    ],
  };
  const refreshed = await loadChannelState(client);
  assert.equal(refreshed.revision, 42);
  assert.equal(refreshed.overrides.get("9007199254740995")?.channel, "cpg");
  assert.equal(state.revision, 41);
  assert.equal(state.overrides.get("9007199254740995")?.channel, "ecomm");
  assert.equal(calls.length, 2);

  calls.length = 0;
  stored = {
    revision: null,
    accounts: [],
    bindings: [],
    overrides: [],
    resolutions: [],
  };
  const empty = await loadChannelState(client);
  assert.equal(calls.length, 1);
  assert.equal(empty.revision, 0);
  for (const collection of [
    empty.accounts,
    empty.bindings,
    empty.overrides,
    empty.resolutions,
    empty.addressAccounts,
  ])
    assert.equal(collection.size, 0);
});
