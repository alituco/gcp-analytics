import test from "node:test";
import assert from "node:assert/strict";
import { reportingEvidence } from "./reportingEvidence";

test("awareness reviews are omitted without mutating financial and inclusion decisions", () => {
  const reporting = {
    ongoingReview: { mode: "keep_ecommerce", actor: "72" },
    salesInclusion: { mode: "include" },
    workbookReview: { mode: "include" },
    pricingDecision: { mode: "restore_discount" },
    merchandiseResolution: { amount: "100.00" },
    freight: "10.00",
    dateEvidence: { date: "2026-10-03" },
  };
  const original = structuredClone(reporting);
  const expected = structuredClone(reporting) as Record<string, unknown>;
  delete expected.ongoingReview;
  assert.deepEqual(
    reportingEvidence({ invoice_reporting: reporting }),
    expected,
  );
  assert.deepEqual(reporting, original);
  for (const key of Object.keys(expected)) {
    assert.notDeepEqual(
      reportingEvidence({
        invoice_reporting: { ...reporting, [key]: { changed: true } },
      }),
      expected,
      `${key} remains bound to the saved review token`,
    );
  }
});

test("an awareness-only record has the same evidence as no reporting metadata", () => {
  assert.equal(reportingEvidence({ invoice_reporting: null }), null);
  assert.equal(reportingEvidence({}), null);
  assert.equal(reportingEvidence({ invoice_reporting: {} }), null);
  assert.equal(
    reportingEvidence({
      invoice_reporting: { ongoingReview: { mode: "dismiss" } },
    }),
    null,
  );
});
