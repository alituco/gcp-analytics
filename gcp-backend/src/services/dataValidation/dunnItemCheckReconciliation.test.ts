import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

import { buildDunnItemCheckReconciliationQuery } from "./dunnItemCheckReconciliation.query";
import {
  buildDunnItemCheckReconciliationResponse,
  dunnItemCheckReconciliationTestUtils,
  type DunnItemCheckStoreDay,
} from "./dunnItemCheckReconciliation.service";

const testRequire = createRequire(__filename);

function row(
  overrides: Partial<DunnItemCheckStoreDay> = {},
): DunnItemCheckStoreDay {
  return {
    storeId: "006",
    businessDate: "2026-08-23",
    totalChecks: 1,
    representedChecks: 1,
    checksWithoutItems: 0,
    zeroSalesChecksWithoutItems: 0,
    nonzeroChecks: 1,
    representedNonzeroChecks: 1,
    nonzeroChecksWithoutItems: 0,
    itemRows: 1,
    exactChecks: 1,
    withinOnePctChecks: 1,
    checkNetSalesCents: 1_000,
    representedCheckNetSalesCents: 1_000,
    itemAmountCents: 1_000,
    ticketDiscountCents: 0,
    itemDiscountCents: 0,
    adjustedItemSalesCents: 1_000,
    differenceCents: 0,
    absoluteDifferenceCents: 0,
    invalidDiscountRows: 0,
    ...overrides,
  };
}

function readiness(
  overrides: Partial<{
    evaluatedDate: string;
    isComplete: boolean;
    latestCompleteDate: string | null;
    evaluatedAt: string;
  }> = {},
) {
  return {
    evaluatedDate: "2026-08-24",
    isComplete: false,
    latestCompleteDate: "2026-08-23",
    evaluatedAt: "2026-08-24T16:00:00.000Z",
    ...overrides,
  };
}

test("Dunn item query uses the export item source and exact winning-check identity", () => {
  const sql = buildDunnItemCheckReconciliationQuery({
    startDate: "2026-01-01",
    endDate: "2026-08-23",
  });

  assert.match(sql, /gcp_bronze\.plum_checks_latest/);
  assert.match(sql, /gcp_bronze\.plum_items_latest/);
  assert.equal((sql.match(/check_status = 'Closed'/g) ?? []).length, 2);
  assert.equal((sql.match(/restaurant = 'dunn_brothers'/g) ?? []).length, 2);
  assert.match(sql, /items\.source_key = checks\.source_key/);
  assert.match(sql, /items\.site_id = checks\.site_id/);
  assert.match(sql, /items\.busi_date = checks\.busi_date/);
  assert.match(sql, /items\.check_num IS NOT DISTINCT FROM checks\.check_num/);
  assert.match(sql, /items\.order_num IS NOT DISTINCT FROM checks\.order_num/);
  assert.match(sql, /\$\.ticketDiscount/);
  assert.match(sql, /\$\.itemDiscount/);
  assert.match(sql, /adjusted_item_sales_cents - check_net_sales_cents/);
  assert.match(sql, /SUM\([\s\S]*ABS\(adjusted_item_sales_cents/);
  assert.match(sql, /check_net_sales_cents <> 0/);
  assert.match(sql, /zero_sales_checks_without_items/);
  assert.match(sql, /TRIM\(raw_store_id\) = '1601'/);
  assert.doesNotMatch(sql, /qty\s*>\s*0/i);
  assert.doesNotMatch(sql, /LIKE\s+.*check_num/i);
});

test("Dunn item query rejects invalid or reversed dates", () => {
  assert.throws(() =>
    buildDunnItemCheckReconciliationQuery({
      startDate: "2026-01-01' OR true",
      endDate: "2026-08-23",
    }),
  );
  assert.throws(() =>
    buildDunnItemCheckReconciliationQuery({
      startDate: "2026-08-24",
      endDate: "2026-08-23",
    }),
  );
});

test("Dunn item endpoint authenticates and brand-scopes before reading refresh", () => {
  const controllerSource = readFileSync(
    testRequire.resolve("../../controllers/dataValidation.controller"),
    "utf8",
  );
  const handlerStart = controllerSource.indexOf(
    "export async function getDunnItemCheckReconciliationReport",
  );
  const handlerEnd = controllerSource.indexOf(
    "export async function getOloPipelineValidationReport",
    handlerStart,
  );
  const handler = controllerSource.slice(handlerStart, handlerEnd);

  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  const authAt = handler.indexOf("requireRequestAuthContext");
  const capabilityAt = handler.indexOf("requireCapability");
  const brandAt = handler.indexOf('hasBrandAccess("dunn_brothers")');
  const queryAt = handler.indexOf("req.query.refresh");
  const serviceAt = handler.lastIndexOf("getDunnItemCheckReconciliation");
  assert.ok(authAt >= 0);
  assert.ok(capabilityAt > authAt);
  assert.ok(brandAt > capabilityAt);
  assert.ok(queryAt > brandAt);
  assert.ok(serviceAt > queryAt);
  assert.match(handler, /status\(503\)/);
  assert.doesNotMatch(
    handler,
    /detail:\s*(?:error|error\.message|String\(error\))/,
  );

  const routeSource = readFileSync(
    testRequire.resolve("../../routes/dataValidation.routes"),
    "utf8",
  );
  assert.match(
    routeSource,
    /"\/admin\/data-validation\/dunn\/items",\s*requireAuth,\s*getDunnItemCheckReconciliationReport/,
  );
});

test("zero-sales missing items remain visible without failing financial health", () => {
  const report = buildDunnItemCheckReconciliationResponse({
    rows: [
      row({
        totalChecks: 2,
        representedChecks: 1,
        checksWithoutItems: 1,
        zeroSalesChecksWithoutItems: 1,
        checkNetSalesCents: -500,
        representedCheckNetSalesCents: -500,
        itemAmountCents: -500,
        adjustedItemSalesCents: -500,
      }),
    ],
    readiness: readiness(),
    now: new Date("2026-08-24T17:00:00.000Z"),
  });

  assert.equal(report.range.startDate, "2026-01-01");
  assert.equal(report.range.endDate, "2026-08-23");
  assert.equal(report.summary.coveragePct, 50);
  assert.equal(report.summary.nonzeroCoveragePct, 100);
  assert.equal(report.summary.representedCheckSalesPct, 100);
  assert.equal(report.summary.zeroSalesChecksWithoutItems, 1);
  assert.equal(report.status, "healthy");
  assert.match(report.statusDetail, /zero-sales checks/);
  assert.equal(report.freshness.isEvaluatedDateComplete, false);
});

test("absolute per-check mismatch prevents offsetting errors from appearing healthy", () => {
  const report = buildDunnItemCheckReconciliationResponse({
    rows: [
      row({
        storeId: "006",
        exactChecks: 0,
        withinOnePctChecks: 0,
        itemAmountCents: 1_100,
        adjustedItemSalesCents: 1_100,
        differenceCents: 100,
        absoluteDifferenceCents: 100,
      }),
      row({
        storeId: "007",
        exactChecks: 0,
        withinOnePctChecks: 0,
        itemAmountCents: 900,
        adjustedItemSalesCents: 900,
        differenceCents: -100,
        absoluteDifferenceCents: 100,
      }),
    ],
    readiness: readiness(),
  });

  assert.equal(report.summary.differenceCents, 0);
  assert.equal(report.summary.absoluteDifferenceCents, 200);
  assert.equal(report.summary.accuracyPct, 90);
  assert.equal(report.summary.exactChecks, 0);
  assert.equal(report.status, "review");
  assert.match(report.statusDetail, /2 represented checks/);
});

test("returns the latest seven source dates and monthly history", () => {
  const rows = Array.from({ length: 8 }, (_, index) =>
    row({
      storeId: String(index + 1).padStart(3, "0"),
      businessDate: `2026-08-${String(16 + index).padStart(2, "0")}`,
    }),
  );
  rows.push(
    row({
      storeId: "006",
      businessDate: "2026-01-19",
    }),
  );
  const report = buildDunnItemCheckReconciliationResponse({
    rows,
    readiness: readiness(),
  });

  assert.equal(report.days.length, 7);
  assert.equal(report.days[0].businessDate, "2026-08-23");
  assert.equal(report.days.at(-1)?.businessDate, "2026-08-17");
  assert.deepEqual(
    report.months.map((month) => month.month),
    ["2026-01", "2026-08"],
  );
  assert.equal(report.range.checkFirstDate, "2026-01-19");
  assert.equal(report.range.itemFirstDate, "2026-01-19");
});

test("returns no-data metadata when readiness has no complete date", () => {
  const report = buildDunnItemCheckReconciliationResponse({
    rows: [],
    readiness: readiness({ latestCompleteDate: null }),
  });

  assert.equal(report.status, "no_data");
  assert.equal(report.range.endDate, null);
  assert.equal(report.summary.totalChecks, 0);
  assert.deepEqual(report.days, []);
  assert.deepEqual(report.months, []);
});

test("Athena row parsing fails closed on missing fields and broken invariants", () => {
  const valid = {
    store_id: "006",
    business_date: "2026-08-23",
    total_checks: "1",
    represented_checks: "1",
    checks_without_items: "0",
    zero_sales_checks_without_items: "0",
    nonzero_checks: "1",
    represented_nonzero_checks: "1",
    nonzero_checks_without_items: "0",
    item_rows: "1",
    exact_checks: "1",
    within_one_pct_checks: "1",
    check_net_sales_cents: "1000",
    represented_check_net_sales_cents: "1000",
    item_amount_cents: "1200",
    ticket_discount_cents: "100",
    item_discount_cents: "100",
    adjusted_item_sales_cents: "1000",
    difference_cents: "0",
    absolute_difference_cents: "0",
    invalid_discount_rows: "0",
  };

  assert.equal(
    dunnItemCheckReconciliationTestUtils.parseStoreDay(valid).storeId,
    "006",
  );
  assert.throws(() =>
    dunnItemCheckReconciliationTestUtils.parseStoreDay({
      ...valid,
      represented_nonzero_checks: null,
    }),
  );
  assert.throws(() =>
    dunnItemCheckReconciliationTestUtils.parseStoreDay({
      ...valid,
      difference_cents: "1",
    }),
  );
});
