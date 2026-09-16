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

test("keeps the existing metric source when there is no workbook reference", () => {
  assert.equal(
    dunnDailyStoreSalesRefreshTestUtils.selectWorkbookMetricSource({
      referenceValue: null,
      scrapedValue: 110,
      scrapedNoData: false,
      scrapedSource: "plum_pos",
      overrideValue: null,
      checkValue: 100,
      checkSourceSystem: "legacy",
      baseSource: "legacy_checks",
    }),
    "legacy_checks",
  );
});

test("prefers an exact valid direct scrape match over other matching sources", () => {
  assert.equal(
    dunnDailyStoreSalesRefreshTestUtils.selectWorkbookMetricSource({
      referenceValue: 125.5,
      scrapedValue: 125.5,
      scrapedNoData: false,
      scrapedSource: "altametrics",
      overrideValue: 125.5,
      checkValue: 125.5,
      checkSourceSystem: "legacy",
      baseSource: "historical_override",
    }),
    "altametrics_daily_scrape",
  );
});

test("does not accept a no-data scrape as an exact workbook match", () => {
  assert.equal(
    dunnDailyStoreSalesRefreshTestUtils.selectWorkbookMetricSource({
      referenceValue: 234,
      scrapedValue: 234,
      scrapedNoData: true,
      scrapedSource: "plum_pos",
      overrideValue: null,
      checkValue: 234,
      checkSourceSystem: "legacy",
      baseSource: "plum_daily_scrape",
    }),
    "legacy_checks",
  );
});

test("uses an exact override before an exact check match", () => {
  assert.equal(
    dunnDailyStoreSalesRefreshTestUtils.selectWorkbookMetricSource({
      referenceValue: 3308.62,
      scrapedValue: 2218.72,
      scrapedNoData: false,
      scrapedSource: "plum_pos",
      overrideValue: 3308.62,
      checkValue: 3308.62,
      checkSourceSystem: "plum",
      baseSource: "historical_override",
    }),
    "historical_override",
  );
});

test("labels exact check matches with their source system", () => {
  const input = {
    referenceValue: 42,
    scrapedValue: 41,
    scrapedNoData: false,
    scrapedSource: "plum_pos",
    overrideValue: null,
    checkValue: 42,
    baseSource: "plum_daily_scrape" as const,
  };

  assert.equal(
    dunnDailyStoreSalesRefreshTestUtils.selectWorkbookMetricSource({
      ...input,
      checkSourceSystem: "legacy",
    }),
    "legacy_checks",
  );
  assert.equal(
    dunnDailyStoreSalesRefreshTestUtils.selectWorkbookMetricSource({
      ...input,
      checkSourceSystem: "plum",
    }),
    "plum_checks",
  );
});

test("falls back to the workbook when no available source matches it", () => {
  assert.equal(
    dunnDailyStoreSalesRefreshTestUtils.selectWorkbookMetricSource({
      referenceValue: 3308.62,
      scrapedValue: 2218.72,
      scrapedNoData: false,
      scrapedSource: "plum_pos",
      overrideValue: null,
      checkValue: 2218.72,
      checkSourceSystem: "legacy",
      baseSource: "legacy_checks",
    }),
    "workbook_reference",
  );
});

test("selects workbook sources independently for sales and transactions", () => {
  const common = {
    scrapedNoData: false,
    scrapedSource: "plum_pos",
    overrideValue: null,
    checkSourceSystem: "legacy",
    baseSource: "legacy_checks" as const,
  };

  const netSalesSource =
    dunnDailyStoreSalesRefreshTestUtils.selectWorkbookMetricSource({
      ...common,
      referenceValue: 1500.25,
      scrapedValue: 1500.25,
      checkValue: 1499.25,
    });
  const transactionSource =
    dunnDailyStoreSalesRefreshTestUtils.selectWorkbookMetricSource({
      ...common,
      referenceValue: 125,
      scrapedValue: 124,
      checkValue: 124,
    });

  assert.equal(netSalesSource, "plum_daily_scrape");
  assert.equal(transactionSource, "workbook_reference");
});

test("resolved SQL applies workbook reconciliation per metric and preserves other metrics", () => {
  const sql = dunnDailyStoreSalesRefreshTestUtils
    .resolvedCte()
    .replace(/\s+/g, " ")
    .trim();

  assert.match(
    sql,
    /LEFT JOIN public\.dunn_daily_report_workbook_effective reference ON reference\.brand_key = keys\.brand_key AND reference\.store_id = keys\.store_id AND reference\.business_date = keys\.business_date/,
  );
  assert.match(
    sql,
    /WHEN reference_batch_id IS NULL THEN base_trans_count WHEN scraped_no_data = false AND scraped_trans_count = reference_trans_count THEN scraped_trans_count WHEN override_trans_count = reference_trans_count THEN override_trans_count WHEN check_count = reference_trans_count THEN check_count ELSE reference_trans_count END::integer AS trans_count/,
  );
  assert.match(
    sql,
    /WHEN reference_batch_id IS NULL THEN base_net_sales WHEN scraped_no_data = false AND scraped_net_sales = reference_net_sales THEN scraped_net_sales WHEN override_net_sales = reference_net_sales THEN override_net_sales WHEN check_net_sales = reference_net_sales THEN check_net_sales ELSE reference_net_sales END::numeric\(18, 2\) AS net_sales/,
  );
  assert.match(sql, /ELSE 'workbook_reference' END AS net_sales_source/);
  assert.match(sql, /ELSE 'workbook_reference' END AS trans_count_source/);
  assert.match(sql, /selected_source AS gross_sales_source/);
  assert.match(sql, /selected_source AS tax_source/);
  assert.match(
    sql,
    /COALESCE\(reference_updated_at, '-infinity'::timestamptz\)/,
  );
});

test("September 15 St Michael reconciliation reproduces workbook daily headlines", () => {
  const stMichaelWorkbookSales = 3308.62;
  const stMichaelLegacySales = 2218.72;
  const selected =
    dunnDailyStoreSalesRefreshTestUtils.selectWorkbookMetricSource({
      referenceValue: stMichaelWorkbookSales,
      scrapedValue: stMichaelWorkbookSales,
      scrapedNoData: false,
      scrapedSource: "plum_pos",
      overrideValue: null,
      checkValue: stMichaelLegacySales,
      checkSourceSystem: "legacy",
      baseSource: "legacy_checks",
    });
  assert.equal(selected, "plum_daily_scrape");

  const currentSales = 57346.45;
  const legacySystemPrior = 60142.07;
  const legacyCompPrior = 56611.74;
  const reconciledSystemPrior =
    legacySystemPrior - stMichaelLegacySales + stMichaelWorkbookSales;
  const reconciledCompPrior =
    legacyCompPrior - stMichaelLegacySales + stMichaelWorkbookSales;
  const roundedChange = (prior: number) =>
    Math.round(((currentSales - prior) / prior) * 1000) / 10;

  assert.equal(reconciledSystemPrior, 61231.97);
  assert.equal(reconciledCompPrior, 57701.64);
  assert.equal(roundedChange(reconciledSystemPrior), -6.3);
  assert.equal(roundedChange(reconciledCompPrior), -0.6);
});
