import assert from "node:assert/strict";
import test from "node:test";
import { fetchStores } from "./stores";
import { fetchRustyStores } from "./rusty";
import { fetchStores as fetchHourlyStores } from "../../features/hourlySales/api/hourlySalesApi";
import { fetchStoreOptions } from "../../features/cogsModel/api/cogsModelApi";

test("store pickers request separate module scopes for the same brand", async (t) => {
  const requests: URL[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string, init: RequestInit) => {
      const url = new URL(input, "https://example.test");
      requests.push(url);
      assert.equal(init.credentials, "include");
      const requestedModule = url.searchParams.get("accessModule");
      const stores =
        requestedModule === "daily-sales" ? [{ id: 11 }] : [{ id: 22 }];
      return Response.json({ stores });
    },
  );

  const [daily, weekly] = await Promise.all([
    fetchStores("rusty_taco", {
      accessModule: "daily-sales",
      rustyPlumChecklistOnly: true,
    }),
    fetchStores("rusty_taco", { accessModule: "weekly-sales" }),
  ]);
  assert.deepEqual(
    daily.map((store) => store.id),
    [11],
  );
  assert.deepEqual(
    weekly.map((store) => store.id),
    [22],
  );
  assert.deepEqual(
    requests.map((url) => url.searchParams.get("accessModule")),
    ["daily-sales", "weekly-sales"],
  );
  assert.ok(
    requests.every((url) => url.searchParams.get("brand") === "rusty_taco"),
  );
  assert.equal(requests[0].searchParams.get("rustyPlumChecklistOnly"), "true");
});

test("Hourly and COGS Item Pricing use their own store permissions", async (t) => {
  const requests: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    requests.push(new URL(input, "https://example.test"));
    return Response.json({
      stores: [{ store_key: "101", display_name: "Test store" }],
    });
  });
  assert.deepEqual(await fetchHourlyStores("dunn_brothers"), [
    { id: "ALL", name: "All Stores" },
    { id: "101", name: "Test store (#101)" },
  ]);
  assert.deepEqual(await fetchStoreOptions("rusty_taco", "cogs-items"), [
    { storeIdNum: 101, label: "Test store (#101)" },
  ]);
  assert.deepEqual(
    requests.map((url) => [
      url.searchParams.get("brand"),
      url.searchParams.get("accessModule"),
    ]),
    [
      ["dunn_brothers", "hourly-sales"],
      ["rusty_taco", "cogs-items"],
    ],
  );
});

test("Rusty Daily Sales store endpoint retains date and exact report scope", async (t) => {
  let request: URL | undefined;
  t.mock.method(globalThis, "fetch", async (input: string) => {
    request = new URL(input, "https://example.test");
    return Response.json({ stores: [] });
  });
  assert.deepEqual(await fetchRustyStores({ asOf: "2026-11-14" }), []);
  assert.equal(request?.pathname, "/api/rusty/stores");
  assert.equal(request?.searchParams.get("asOf"), "2026-11-14");
  assert.equal(request?.searchParams.get("accessModule"), "daily-sales");
});
