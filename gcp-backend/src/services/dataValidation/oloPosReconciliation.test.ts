import assert from "node:assert/strict";
import test from "node:test";

import {
  buildOloPosReconciliationResponse,
  normalizeOloPosWindowDays,
  oloPosReconciliationDateRange,
} from "./oloPosReconciliation.service";
import { buildOloPosReconciliationQuery } from "./oloPosReconciliation.query";

const NOW = new Date("2026-08-13T20:00:00Z");

function row(
  overrides: Partial<
    Parameters<typeof buildOloPosReconciliationResponse>[0][number]
  > = {},
) {
  return {
    businessDate: "2026-08-10",
    storeId: "3858",
    channel: "doordash",
    oloOrders: 10,
    posChecks: 10,
    exactMatches: 10,
    inferredMatches: 0,
    dateShiftedMatches: 0,
    ambiguousOrders: 0,
    oloOnly: 0,
    posOnly: 0,
    oloSalesCents: 25_000,
    posSalesCents: 25_000,
    differenceCents: 0,
    matchRatePct: null,
    ...overrides,
  };
}

function rangeFor(
  startDate: string,
  endDate = startDate,
  completedThroughDate = endDate,
) {
  return { startDate, endDate, completedThroughDate };
}

test("treats T-2 as the latest completed business date", () => {
  assert.deepEqual(
    oloPosReconciliationDateRange(new Date("2026-08-13T20:00:00Z"), 35),
    {
      startDate: "2026-07-10",
      endDate: "2026-08-13",
      completedThroughDate: "2026-08-11",
    },
  );
});

test("uses the Los Angeles business date at UTC boundaries", () => {
  assert.deepEqual(
    oloPosReconciliationDateRange(new Date("2026-08-14T01:00:00Z"), 7),
    {
      startDate: "2026-08-07",
      endDate: "2026-08-13",
      completedThroughDate: "2026-08-11",
    },
  );
});

test("bounds live reconciliation windows to 35 days", () => {
  assert.equal(normalizeOloPosWindowDays(undefined), 7);
  assert.equal(normalizeOloPosWindowDays(7), 7);
  assert.equal(normalizeOloPosWindowDays(35), 35);
  assert.equal(normalizeOloPosWindowDays(90), 35);
});

test("builds a Bronze-only bounded reconciliation query", () => {
  const sql = buildOloPosReconciliationQuery({
    startDate: "2026-08-07",
    endDate: "2026-08-13",
  });

  assert.match(sql, /gcp_bronze\.olo_orders_clean/);
  assert.match(sql, /gcp_bronze\.rusty_checks_plum_current_source_v2/);
  assert.match(sql, /p\.online_id = o\.pos_ref/);
  assert.match(sql, /p\.online_id = o\.order_id/);
  assert.match(
    sql,
    /PARTITION BY store_id, logical_order_key\s+ORDER BY ingested_at DESC/,
  );
  assert.match(
    sql,
    /channel NOT IN \('ezcater_delivery', 'ezcater_pickup'\)\s+OR lifecycle_rank = 1/,
  );
  assert.ok(
    sql.indexOf("FROM olo_source") <
      sql.indexOf("AND fulfillment_date\n      BETWEEN"),
    "ezCater lifecycle selection must happen before fulfillment filtering",
  );
  assert.doesNotMatch(sql, /gcp_silver/i);
});

test("reports exact completed reconciliation as healthy", () => {
  const range = rangeFor("2026-08-10");
  const report = buildOloPosReconciliationResponse([row()], range, 35, NOW);

  assert.equal(report.status, "healthy");
  assert.equal(report.days[0]?.status, "healthy");
  assert.equal(report.summary.matchRatePct, 100);
  assert.equal(report.summary.completedIssueDates, 0);
});

test("keeps a recent mismatch pending", () => {
  const range = rangeFor("2026-08-12", "2026-08-12", "2026-08-11");
  const report = buildOloPosReconciliationResponse(
    [
      row({
        businessDate: "2026-08-12",
        exactMatches: 9,
        oloOnly: 1,
        posChecks: 9,
        posSalesCents: 23_000,
        differenceCents: -2_000,
      }),
    ],
    range,
    35,
    NOW,
  );

  assert.equal(report.status, "pending");
  assert.equal(report.days[0]?.status, "pending");
  assert.equal(report.summary.pendingDates, 1);
});

test("flags an unresolved completed mismatch for review", () => {
  const range = rangeFor("2026-08-10");
  const report = buildOloPosReconciliationResponse(
    [
      row({
        exactMatches: 9,
        oloOnly: 1,
        posChecks: 9,
        posSalesCents: 23_000,
        differenceCents: -2_000,
      }),
    ],
    range,
    35,
    NOW,
  );

  assert.equal(report.status, "review");
  assert.equal(report.days[0]?.status, "review");
  assert.equal(report.summary.completedIssueDates, 1);
});

test("flags a completed calendar date missing from both live sources", () => {
  const report = buildOloPosReconciliationResponse(
    [row()],
    rangeFor("2026-08-09", "2026-08-10"),
    2,
    NOW,
  );

  assert.equal(report.status, "review");
  assert.equal(
    report.days.find((day) => day.businessDate === "2026-08-09")?.status,
    "review",
  );
});
