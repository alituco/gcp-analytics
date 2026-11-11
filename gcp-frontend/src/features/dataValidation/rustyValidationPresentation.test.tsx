import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type {
  DataValidationStoreComparison,
  DataValidationStoreMetric,
  ValidationMetric,
} from "./api/types";
import {
  RustyValidationFreshness,
  RustyValidationSalesValue,
} from "./components/RustyValidationValues";
import {
  validationComparisonReason,
  validationComparisonText,
  validationHistoricalRows,
  validationSalesPresentation,
  validationStoreBreakdown,
} from "./rustyValidationPresentation";

function metric(values: Partial<ValidationMetric> = {}): ValidationMetric {
  return {
    availability: "complete",
    expectedStoreDays: 2,
    missingStoreDays: 0,
    historicalStoreDays: 2,
    historicalRows: 20,
    historicalOriginalSalesCents: 12500,
    historicalAdjustedSalesCents: 12000,
    comparableStoreDays: 2,
    coveredPositiveStoreDays: 2,
    coveragePct: 100,
    exactSalesStoreDays: 2,
    exactSalesStoreDayPct: 100,
    withinOnePctSalesStoreDays: 2,
    withinOnePctSalesStoreDayPct: 100,
    originalSalesCents: 12500,
    adjustedSalesCents: 12000,
    differenceCents: 0,
    differencePct: 0,
    accuracyPct: 100,
    ...values,
  };
}

function store(
  id: string,
  values: Partial<DataValidationStoreMetric> = {},
): DataValidationStoreComparison {
  const data: DataValidationStoreMetric = {
    sourcePresent: true,
    covered: true,
    adjustedSalesCents: 5000,
    differenceCents: -1000,
    historicalRows: 8,
    rowDifference: -2,
    ...values,
  };
  return {
    storeId: id,
    storeName: `Store ${id}`,
    referenceSalesCents: 6000,
    referenceTransactions: 10,
    checks: data,
    items: data,
  };
}

test("missing source renders Unavailable without inventing zero sales or a 100% shortfall", () => {
  const missing = metric({
    availability: "unavailable",
    expectedStoreDays: 21,
    missingStoreDays: 21,
    historicalStoreDays: 0,
    historicalRows: 0,
    comparableStoreDays: 0,
    coveredPositiveStoreDays: 0,
    originalSalesCents: null,
    adjustedSalesCents: null,
    differenceCents: null,
    accuracyPct: null,
  });
  const html = renderToStaticMarkup(
    <RustyValidationSalesValue metric={missing} />,
  );
  assert.match(html, /Unavailable/);
  assert.match(html, /0 \/ 21 active store-days matched/);
  assert.doesNotMatch(html, /\$0\.00/);
  assert.equal(validationHistoricalRows(missing), "Unavailable");
  // Availability remains authoritative even if an obsolete calculation is supplied.
  assert.equal(
    validationComparisonText(missing, -6000, "money"),
    "Unavailable",
  );
  assert.equal(
    validationComparisonText(missing, -100, "percent"),
    "Unavailable",
  );
  assert.equal(validationComparisonText(missing, 0, "percent"), "Unavailable");
});

test("partial daily, monthly and summary totals identify their matched scope and suppress comparison rates", () => {
  for (const expectedStoreDays of [21, 630, 6300]) {
    const partial = metric({
      availability: "partial",
      expectedStoreDays,
      missingStoreDays: expectedStoreDays - 1,
      comparableStoreDays: 1,
      coveredPositiveStoreDays: 1,
      adjustedSalesCents: 12345,
      originalSalesCents: 12500,
    });
    const display = validationSalesPresentation(partial);
    const html = renderToStaticMarkup(
      <RustyValidationSalesValue metric={partial} />,
    );
    assert.equal(display.value, "$123.45");
    assert.equal(display.originalValue, "$125.00");
    assert.match(html, /Partial total/);
    assert.match(display.caption, /1 \/ .* active store-days matched/);
    assert.equal(
      validationComparisonText(partial, -98765, "money"),
      "Unavailable",
    );
    assert.equal(
      validationComparisonText(partial, 13.4, "percent"),
      "Unavailable",
    );
  }
});

test("observed zero and complete comparisons retain their numeric values", () => {
  const zero = metric({ adjustedSalesCents: 0, originalSalesCents: 0 });
  const html = renderToStaticMarkup(
    <RustyValidationSalesValue metric={zero} />,
  );
  assert.match(html, /\$0\.00/);
  assert.doesNotMatch(html, /Unavailable|Partial/);
  assert.equal(validationComparisonText(zero, 0, "money"), "$0.00");
  assert.equal(validationComparisonText(zero, 100, "percent"), "100.000%");
  assert.equal(validationHistoricalRows(zero), "20");
});

test("coverage uses required active days even when other observed store-days exist", () => {
  const complete = metric({
    expectedStoreDays: 815,
    missingStoreDays: 0,
    comparableStoreDays: 818,
    coveredPositiveStoreDays: 815,
  });
  const display = validationSalesPresentation(complete);
  assert.equal(display.caption, "815 / 815 active store-days matched");
  assert.equal(display.value, "$120.00");
  assert.equal(validationComparisonText(complete, 100, "percent"), "100.000%");
});

test("inactive days do not become coverage gaps or observed zero sales", () => {
  const inactive = metric({
    availability: "unavailable",
    expectedStoreDays: 0,
    missingStoreDays: 0,
    comparableStoreDays: 0,
    coveredPositiveStoreDays: 0,
    historicalStoreDays: 0,
    historicalRows: 0,
    originalSalesCents: null,
    adjustedSalesCents: null,
  });
  assert.deepEqual(validationSalesPresentation(inactive), {
    value: "Unavailable",
    originalValue: "Unavailable",
    caption: "No activity expected",
  });
  assert.equal(validationComparisonReason(inactive), "No activity expected");
  const observedZero = metric({
    expectedStoreDays: 0,
    missingStoreDays: 0,
    coveredPositiveStoreDays: 0,
    originalSalesCents: 0,
    adjustedSalesCents: 0,
  });
  assert.equal(validationSalesPresentation(observedZero).value, "$0.00");
  assert.equal(
    validationSalesPresentation(observedZero).caption,
    "No activity expected",
  );
});

test("periods without an independent reference retain observed history without comparison metrics", () => {
  const history = metric({
    availability: "no_reference",
    expectedStoreDays: 0,
    missingStoreDays: 0,
    comparableStoreDays: 0,
    adjustedSalesCents: null,
    originalSalesCents: null,
  });
  const display = validationSalesPresentation(history);
  assert.equal(display.value, "$120.00");
  assert.equal(display.originalValue, "$125.00");
  assert.equal(display.caption, "Historical only · 2 source store-days");
  assert.equal(validationComparisonText(history, null, "money"), "—");
  assert.equal(validationComparisonText(history, null, "percent"), "—");
  assert.equal(
    validationSalesPresentation({ ...history, historicalStoreDays: 0 }).value,
    "Unavailable",
  );
});

test("store breakdown separates absent sources from measured sales and row shortfalls", () => {
  const absent = store("0001", {
    sourcePresent: false,
    covered: false,
    adjustedSalesCents: null,
    differenceCents: null,
    historicalRows: null,
    rowDifference: null,
  });
  const shortfall = store("0002");
  const overage = store("0003", { differenceCents: 300, rowDifference: 1 });
  const zero = store("0004", {
    adjustedSalesCents: 0,
    differenceCents: 0,
    rowDifference: 0,
  });
  const inactive = {
    ...absent,
    storeId: "0005",
    referenceSalesCents: 0,
    referenceTransactions: 0,
  };
  const unexpectedActivity = {
    ...store("0006", {
      adjustedSalesCents: 300,
      differenceCents: 300,
      historicalRows: 1,
      rowDifference: 1,
    }),
    referenceSalesCents: 0,
    referenceTransactions: 0,
  };
  for (const dataset of ["checks", "items"] as const) {
    const result = validationStoreBreakdown(
      [absent, shortfall, overage, zero, inactive, unexpectedActivity],
      dataset,
    );
    assert.deepEqual(
      result.unavailable.map((s) => s.storeId),
      ["0001"],
    );
    assert.deepEqual(
      result.observed.map((s) => s.storeId),
      ["0002"],
    );
    assert.equal(result.salesShortfallCents, 1000);
    assert.equal(result.rowShortfall, 2);
    assert.equal(result.salesOverageCents, 600);
  }
});

test("stale publication is visible with the target date and recent missing-coverage scope", () => {
  const html = renderToStaticMarkup(
    <RustyValidationFreshness
      report={{
        materializedAtUtc: "2026-11-03T14:09:45.753Z",
        freshness: {
          targetThroughDate: "2026-11-10",
          materializedThroughDate: "2026-11-02",
          stale: true,
          missingStoreDays: 104,
        },
      }}
    />,
  );
  assert.match(html, /Validation data is stale or incomplete/);
  assert.match(html, /Latest fully covered date: 2026-11-02/);
  assert.match(html, /Target: 2026-11-10/);
  assert.match(html, /Published:/);
  assert.match(html, /104 active store-day comparisons/);
  assert.match(html, /latest five reported dates/);
  assert.match(html, /Unavailable values are not zero sales/);
});

test("recovered publication removes the stale warning while retaining freshness details", () => {
  const html = renderToStaticMarkup(
    <RustyValidationFreshness
      report={{
        materializedAtUtc: "2026-11-11T14:09:45.753Z",
        freshness: {
          targetThroughDate: "2026-11-10",
          materializedThroughDate: "2026-11-10",
          stale: false,
          missingStoreDays: 0,
        },
      }}
    />,
  );
  assert.match(html, /Validation publication/);
  assert.match(html, /Latest fully covered date: 2026-11-10/);
  assert.doesNotMatch(html, /stale or incomplete|are missing checks/);
});
