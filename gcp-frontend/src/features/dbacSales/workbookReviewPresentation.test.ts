import assert from "node:assert/strict";
import test from "node:test";
import {
  reviewImpact,
  reviewReason,
  reviewSignals,
} from "./workbookReviewPresentation";
import type { WorkbookOrderReviewData } from "./workbookReviewApi";

const impact = {
  current: 0,
  include: 29.05,
  orders: 1,
} as WorkbookOrderReviewData["impacts"][number];
test("including a zero-sale order still changes the order count", () => {
  assert.deepEqual(
    reviewImpact({ ...impact, include: 0 }, "pending", "include"),
    { sales: 0, difference: 0, orderDifference: 1 },
  );
  assert.deepEqual(
    reviewImpact({ ...impact, current: 0, include: 0 }, "included", "reopen"),
    { sales: 0, difference: 0, orderDifference: -1 },
  );
});
test("exclude and reopen remove included contribution but do not invent unavailable amounts", () => {
  assert.deepEqual(
    reviewImpact({ ...impact, current: 29.05 }, "included", "exclude"),
    { sales: 0, difference: -29.05, orderDifference: -1 },
  );
  assert.deepEqual(
    reviewImpact({ ...impact, include: null }, "pending", "include"),
    { sales: null, difference: null, orderDifference: 1 },
  );
  assert.equal(
    reviewImpact(
      { ...impact, current: 0.1, include: 0.3 },
      "included",
      "include",
    ).difference,
    0.2,
  );
});
test("shipping charges alone never label an order as a shipping-label product", () => {
  const order = {
    cancelledAt: null,
    shipping: 29.05,
    items: [{ title: "Coffee" }],
  } as WorkbookOrderReviewData["order"];
  assert.deepEqual(reviewSignals(order), []);
  assert.deepEqual(
    reviewSignals({ ...order, items: [{ title: "Shipping Label" } as never] }),
    ["Contains a “Shipping Label” product"],
  );
  assert.deepEqual(reviewSignals({ ...order, cancelledAt: "2026-10-01" }), [
    "Cancelled in Shopify",
  ]);
});
test("structured reasons retain an optional reference and other requires actual text", () => {
  assert.equal(
    reviewReason("shipping_label", " Checked Shopify "),
    "Shipping-label order — Checked Shopify",
  );
  assert.equal(
    reviewReason("valid_sale", ""),
    "Valid sale missing from workbook",
  );
  assert.equal(reviewReason("other", ""), "");
  assert.equal(
    reviewReason("other", " Confirmed by account owner "),
    "Confirmed by account owner",
  );
});
