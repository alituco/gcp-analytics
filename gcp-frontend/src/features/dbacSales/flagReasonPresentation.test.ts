import assert from "node:assert/strict";
import test from "node:test";
import {
  historicalFlagReasons,
  ongoingFlagReasons,
} from "./flagReasonPresentation";

test("shows every reason and the exact tag evidence without replacing it with a generic label", () => {
  assert.deepEqual(
    ongoingFlagReasons({
      rule: "category_review",
      reasons: ["business_tags", "address_match"],
      reasonDetails: [
        { code: "business_tags", label: "Customer tag: Franchisee" },
        { code: "business_tags", label: "Order tag: Wholesale" },
        { code: "address_match", label: "Address matches a company" },
        {
          code: "high_value_unmapped",
          label: "No customer mapping · products over $200",
        },
      ],
    }),
    [
      "Customer tag: Franchisee",
      "Order tag: Wholesale",
      "Address matches a company",
      "No customer mapping · products over $200",
    ],
  );
});

test("older API responses still explain category flags and the $200 threshold", () => {
  assert.deepEqual(
    ongoingFlagReasons({
      rule: "category_review",
      reasons: ["business_tags", "address_match", "missing_invoice_amount"],
    }),
    [
      "Order or customer has a business tag",
      "Address matches a company",
      "Invoice amount may be missing",
    ],
  );
  assert.deepEqual(ongoingFlagReasons({ rule: "high_value_unmapped" }), [
    "No customer mapping · products over $200",
  ]);
  assert.deepEqual(
    ongoingFlagReasons({
      rule: "high_value_unmapped",
      why: "No mapping · merchandise over $200",
      eligible: false,
    }),
    ["Order no longer meets this flag rule"],
  );
});

test("shows changes and incomplete amounts without repeating duplicate reasons or exposing internal codes", () => {
  assert.deepEqual(
    ongoingFlagReasons({
      rule: "category_review",
      reasons: ["address_match", "address_match", "internal_future_reason"],
      stale: true,
      financialComplete: false,
      reason: "financial_history_incomplete",
    }),
    [
      "Address matches a company",
      "Order changed since its last review",
      "Order amounts are incomplete",
    ],
  );
  assert.deepEqual(
    ongoingFlagReasons({ reasons: ["internal_future_reason"] }),
    ["Order needs review"],
  );
});

test("historical flags explain workbook absence, changed orders and saved decisions separately", () => {
  assert.deepEqual(
    historicalFlagReasons({ state: "pending", stale: false, review: null }),
    ["Missing from workbook"],
  );
  assert.deepEqual(
    historicalFlagReasons({ state: "pending", stale: true, review: null }),
    ["Missing from workbook", "Order changed since its last review"],
  );
  assert.deepEqual(
    historicalFlagReasons({
      state: "excluded",
      stale: false,
      review: {
        reason: "Shipping-label order",
        mode: "exclude",
        savedAt: "2026-10-20T00:00:00Z",
        actor: { id: "1", name: null, email: "reviewer@example.com" },
      },
    }),
    ["Shipping-label order"],
  );
});
