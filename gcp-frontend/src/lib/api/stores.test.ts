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

test("report transports propagate cancellation without adding signals to query parameters", async (t) => {
  const dunn = await import("./dunn");
  const rusty = await import("./rusty");
  const weekly = await import("../../features/weeklySales/api/weeklySalesApi");
  const hotCold = await import("../../features/dunnHotCold/api/dunnHotColdApi");
  const catering =
    await import("../../features/cateringDashboard/api/cateringApi");
  const controller = new AbortController();
  let requests = 0;
  t.mock.method(globalThis, "fetch", (input: string, init: RequestInit) => {
    requests++;
    assert.equal(init.signal, controller.signal);
    assert.ok(!String(input).includes("signal="));
    return new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener(
        "abort",
        () => reject(init.signal!.reason),
        { once: true },
      );
    });
  });
  const opts = { asOf: "2026-11-15", signal: controller.signal };
  const calls = [
    dunn.fetchDunnKpis(opts),
    dunn.fetchDunnDailyTrend(opts),
    dunn.fetchDunnTimeHorizons(opts),
    dunn.fetchDunnLeaderboard(opts),
    dunn.fetchDunnSalesChannels(opts),
    dunn.fetchDunnSegments(opts),
    dunn.fetchDunnDaypartSales(opts),
    rusty.fetchRustyKpis(opts),
    rusty.fetchRustyDailyTrend(opts),
    rusty.fetchRustyTimeHorizons(opts),
    rusty.fetchRustyLeaderboard(opts),
    rusty.fetchRustySalesChannels(opts),
    rusty.fetchRustySegments(opts),
    rusty.fetchRustyDaypartSales(opts),
    weekly.fetchWeeklyStores(
      "dunn_brothers",
      undefined,
      undefined,
      controller.signal,
    ),
    weekly.fetchWeeklySummary(
      "dunn_brothers",
      12,
      opts.asOf,
      [1],
      controller.signal,
    ),
    weekly.fetchWeeklyChannelMix(
      "dunn_brothers",
      12,
      opts.asOf,
      [1],
      controller.signal,
    ),
    hotCold.fetchHotColdAnalysis({ signal: controller.signal }),
    fetchStores("dunn_brothers", {
      accessModule: "daily-sales",
      signal: controller.signal,
    }),
    catering.fetchCateringFees(opts),
  ];
  const results = Promise.allSettled(calls);
  controller.abort();
  assert.equal(requests, 20);
  assert.ok(
    (await results).every(
      (result) =>
        result.status === "rejected" && result.reason.name === "AbortError",
    ),
  );
});
