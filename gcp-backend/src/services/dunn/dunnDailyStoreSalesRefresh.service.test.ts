import assert from "node:assert/strict";
import test from "node:test";

import { dunnDailyStoreSalesRefreshTestUtils } from "./dunnDailyStoreSalesRefresh.service";

test("uses direct Plum after a store transition despite a lingering legacy row", () => {
  assert.equal(
    dunnDailyStoreSalesRefreshTestUtils.selectSource({
      businessDate: "2025-05-24",
      plumStartDate: "2025-05-21",
      hasScrapedRow: true,
      scrapedNoData: false,
      scrapedSource: "plum_pos",
      checkSourceSystem: "legacy",
      hasCheckRow: true,
    }),
    "plum_daily_scrape",
  );
});

test("keeps legacy checks authoritative before a store transition", () => {
  assert.equal(
    dunnDailyStoreSalesRefreshTestUtils.selectSource({
      businessDate: "2025-05-20",
      plumStartDate: "2025-05-21",
      hasScrapedRow: true,
      scrapedNoData: false,
      scrapedSource: "plum_pos",
      checkSourceSystem: "legacy",
      hasCheckRow: true,
    }),
    "legacy_checks",
  );
});

test("uses Plum checks after transition when the direct scrape has no data", () => {
  assert.equal(
    dunnDailyStoreSalesRefreshTestUtils.selectSource({
      businessDate: "2025-05-24",
      plumStartDate: "2025-05-21",
      hasScrapedRow: true,
      scrapedNoData: true,
      scrapedSource: "plum_pos",
      checkSourceSystem: "plum",
      hasCheckRow: true,
    }),
    "plum_checks",
  );
});
