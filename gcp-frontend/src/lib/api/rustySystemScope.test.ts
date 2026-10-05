import assert from "node:assert/strict";
import test from "node:test";

import {
  fetchRustyDashboard,
  fetchRustyDailyTrend,
  fetchRustyKpis,
  fetchRustyTimeHorizons,
  type RustySystemScope,
} from "./rusty";
import { sendRustyPlumManualReport } from "../../features/rustyPlumDailySales/api/rustyPlumDailySalesApi";

test("Rusty dashboard requests preserve filter intent independently of checklist IDs", async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    return new Response("{}", { status: 200 });
  });

  for (const systemScope of ["authorized", "selected"] as RustySystemScope[]) {
    const opts = { asOf: "2026-10-01", storeIds: [536, 3848], systemScope };
    await fetchRustyDashboard(opts);
    await fetchRustyKpis(opts);
    await fetchRustyDailyTrend(opts);
    await fetchRustyTimeHorizons(opts);

    for (const url of urls.splice(0)) {
      const params = new URL(url, "https://example.test").searchParams;
      assert.equal(params.get("storeIds"), "536,3848");
      assert.equal(params.get("systemScope"), systemScope);
    }
  }
});

test("manual report request keeps draft checklist separate from authorized System scope", async (t) => {
  let requestBody: unknown;
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      requestBody = JSON.parse(String(init.body));
      return new Response("{}", { status: 200 });
    },
  );

  await sendRustyPlumManualReport({
    asOf: "2026-10-01",
    storeIds: [536],
    systemScope: "authorized",
  });

  assert.deepEqual(requestBody, {
    asOf: "2026-10-01",
    storeIds: [536],
    systemScope: "authorized",
  });
});
