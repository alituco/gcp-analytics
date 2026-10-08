import test from "node:test";
import assert from "node:assert/strict";
import {
  workbookExclusion,
  historicalSalesExclusion,
  REVIEWED_WORKBOOK_COVERAGE,
  type WorkbookExclusion,
} from "./workbookExclusions";
import type { OrderRow } from "./summary";
import { parseFilters } from "./filters";

const record: WorkbookExclusion = {
  version: 1,
  orderId: "123",
  customerId: "gid://shopify/Customer/456",
  channel: "cpg",
  scope: "invoice_values",
  reason: "absent_from_reviewed_workbook",
  coverageStart: "2025-01-01",
  cutoff: "2026-10-02",
  reportingDate: "2026-07-24",
  source: `workbook:${"a".repeat(64)}`,
};
const order = {
  id: "123",
  date: "2026-07-24",
  invoice_reporting: { workbookExclusion: record },
} as OrderRow;
const classification = {
  channel: "cpg",
  customerId: record.customerId,
  requireReview: false,
};

test("workbook exclusions require matching order, customer, channel and historical coverage", () => {
  assert.deepEqual(workbookExclusion(order, classification), record);
  for (const change of [
    { id: "124" },
    { date: "2026-10-03" },
    { invoice_reporting: null },
  ])
    assert.equal(
      workbookExclusion({ ...order, ...change }, classification),
      null,
    );
  for (const change of [
    { customerId: "gid://shopify/Customer/457" },
    { channel: "wholesale" },
    { requireReview: true },
  ])
    assert.equal(
      workbookExclusion(order, { ...classification, ...change }),
      null,
    );
  assert.equal(workbookExclusion(order, undefined), null);
  for (const change of [
    { scope: "all_sales" },
    { cutoff: "2026-07-23" },
    { coverageStart: "2026-07-25" },
    { source: "unverified" },
    { cutoff: "2026-02-30" },
  ])
    assert.equal(
      workbookExclusion(
        {
          ...order,
          invoice_reporting: { workbookExclusion: { ...record, ...change } },
        },
        classification,
      ),
      null,
    );
  const movedInvoice = {
    ...order,
    invoice_reporting: {
      ...(order.invoice_reporting as object),
      dateEvidence: {
        version: 1,
        orderId: order.id,
        date: "2026-10-03",
        basis: "invoice",
        source: "workbook:test",
        sourceRow: 2,
      },
    },
  };
  assert.equal(workbookExclusion(movedInvoice, classification), null);
});

test("invoice value filtering is opt-in and validates the query string", () => {
  const range = { start: "2026-07-01", end: "2026-07-31" };
  assert.equal(parseFilters(range).invoiceValues, undefined);
  assert.equal(
    parseFilters({ ...range, invoiceValues: "false" }).invoiceValues,
    undefined,
  );
  assert.equal(
    parseFilters({ ...range, invoiceValues: "true" }).invoiceValues,
    true,
  );
  for (const value of [true, "yes", "", ["true"]])
    assert.throws(() => parseFilters({ ...range, invoiceValues: value }));
});

test("sales history policy stops at FY2026 P10 and never guesses workbook absence", () => {
  assert.equal(historicalSalesExclusion(order, classification)?.orderId, "123");
  assert.equal(
    historicalSalesExclusion(
      { ...order, invoice_reporting: null },
      classification,
    ),
    null,
  );
  assert.equal(
    historicalSalesExclusion(order, {
      ...classification,
      customerId: "gid://shopify/Customer/999",
    }),
    null,
  );
  const future = {
    ...order,
    date: "2026-10-05",
    invoice_reporting: {
      workbookExclusion: {
        ...record,
        reportingDate: "2026-10-05",
        cutoff: "2026-12-31",
      },
    },
  };
  assert.ok(workbookExclusion(future, classification));
  assert.equal(historicalSalesExclusion(future, classification), null);
  assert.equal(
    historicalSalesExclusion({ ...future, date: "2027-01-01" }, classification),
    null,
  );
  const range = { start: "2026-07-01", end: "2026-07-31" };
  assert.equal(
    parseFilters({ ...range, workbookHistory: "true" }).workbookHistory,
    true,
  );
  assert.equal(parseFilters(range).workbookHistory, undefined);
  assert.throws(() => parseFilters({ ...range, workbookHistory: "yes" }));
});

test("sales history only excludes order and invoice dates within reviewed workbook coverage", () => {
  const withDates = (date: string, invoiceDate = date, decision = {}) => ({
    ...order,
    date,
    invoice_reporting: {
      dateEvidence: {
        version: 1,
        orderId: order.id,
        date: invoiceDate,
        basis: "invoice",
        source: "workbook:test",
        sourceRow: 2,
      },
      workbookExclusion: {
        ...record,
        coverageStart: REVIEWED_WORKBOOK_COVERAGE.start,
        reportingDate: invoiceDate,
        ...decision,
      },
    },
  });
  for (const date of [
    REVIEWED_WORKBOOK_COVERAGE.start,
    REVIEWED_WORKBOOK_COVERAGE.end,
  ])
    assert.ok(historicalSalesExclusion(withDates(date), classification));

  for (const candidate of [
    // A covered invoice date must not exclude sales placed before coverage.
    withDates("2024-12-28", "2025-01-01"),
    withDates("2026-10-03", "2026-10-02"),
    // The decision's own bounds also apply to Shopify order dates.
    withDates("2025-01-01", "2025-01-03", { coverageStart: "2025-01-02" }),
    withDates("2026-09-30", "2026-09-01", { cutoff: "2026-09-15" }),
    // A broader saved decision cannot extend the reviewed workbook range.
    withDates("2024-12-28", "2024-12-28", { coverageStart: "2024-01-01" }),
    withDates("2026-10-03", "2026-10-03", { cutoff: "2026-12-31" }),
    withDates("2025-01-01", "2024-12-28", { coverageStart: "2024-01-01" }),
    withDates("2026-10-01", "2026-12-30", { cutoff: "2026-12-31" }),
  ]) {
    assert.ok(workbookExclusion(candidate, classification));
    assert.equal(historicalSalesExclusion(candidate, classification), null);
  }
});
