import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../../config/db";
import {
  nativeMooyahHourlyDays,
  saveMooyahNativeHours,
} from "./mooyahHourlySales.service";
import type { PlumSessionPayload } from "./rustyPlumProxy.service";
const date = "2026-12-08",
  keys = ["204"];
const source = {
  storeKey: "204",
  siteId: 442,
  businessDate: date,
  hours: [
    { hour: 3, netCents: -123, checks: 1 },
    { hour: 4, netCents: 0, checks: 0 },
    { hour: 28, netCents: 0, checks: 0 },
  ],
};
const payload: PlumSessionPayload = {
  reportType: "mooyah_daily_sales",
  generatedAt: "2026-12-09T08:00:00Z",
  busiDate: "12/08/2026",
  stores: [],
  discoveredStores: [
    { storeKey: "204", storeName: "Alliance", siteIds: ["442"] },
  ],
  hourlyReports: [source],
};

test("returns signed native cash and counts without fabricating missing hours or requiring any daily total", () => {
  const [r] = nativeMooyahHourlyDays(payload, [date], keys);
  assert.deepEqual(r.hours, source.hours);
  assert.equal(r.hours.length, 3);
  assert.equal(r.businessDate, date);
  assert.equal(r.storeKey, "204");
});
test("withholds malformed, unknown-site, wrong-date, unapproved and duplicate store-day responses", () => {
  for (const candidate of [
    { ...source, siteId: 999 },
    { ...source, businessDate: "2026-12-07" },
    { ...source, storeKey: "351" },
    { ...source, hours: [{ hour: 0, netCents: 1.5, checks: 0 }] },
    { ...source, hours: [source.hours[0], source.hours[0]] },
    { ...source, hours: [] },
    { ...source, hours: [{ hour: 1, netCents: 15 }] },
  ])
    assert.deepEqual(
      nativeMooyahHourlyDays(
        { ...payload, hourlyReports: [candidate] },
        [date],
        keys,
      ),
      [],
    );
  assert.deepEqual(
    nativeMooyahHourlyDays(
      { ...payload, hourlyReports: [source, source] },
      [date],
      keys,
    ),
    [],
  );
  assert.throws(() =>
    nativeMooyahHourlyDays({ ...payload, reportType: "other" }, [date], keys),
  );
});
test("persists only exact source observations behind the canonical MOOYAH roster and live run guards", async (t) => {
  let writes = 0;
  t.mock.method(
    pool,
    "query",
    async (sql: string, [id, generated, json]: [number, string, string]) => {
      assert.match(sql, /public\.mooyah_sales_reporting_stores/);
      assert.match(sql, /FOR SHARE/);
      assert.match(sql, /EXCLUDED\.scraped_at/);
      assert.equal(id, 3);
      assert.equal(generated, payload.generatedAt);
      assert.deepEqual(JSON.parse(json)[0].hours, source.hours);
      writes++;
      return { rowCount: 1 };
    },
  );
  assert.equal(await saveMooyahNativeHours(3, payload, [date], keys), 1);
  assert.equal(
    await saveMooyahNativeHours(
      3,
      { ...payload, hourlyReports: [] },
      [date],
      keys,
    ),
    0,
  );
  assert.equal(writes, 1);
});
