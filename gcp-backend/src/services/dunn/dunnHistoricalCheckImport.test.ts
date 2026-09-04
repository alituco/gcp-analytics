import assert from "node:assert/strict";
import test from "node:test";

import {
  DUNN_RECEIPT_TEXT_SANITIZER_VERSION,
  DunnHistoricalSourceError,
  exactMoneyCents,
  parseDunnHistoricalCheck,
  parseDunnHistoricalReceipt,
  parseDunnHistoricalSourceDate,
  reconcileDunnHistoricalParent,
} from "./dunnHistoricalCheckImport";

function checkRow(overrides: Record<string, unknown> = {}) {
  return {
    checkAmountDue: "10.82",
    checkAmountPaid: "12.82",
    referenceNumber: "REF-10",
    checkState: "Closed",
    itemsSoldCount: "2",
    terminalName: "Front Counter",
    tips: "2.00",
    checkNumber: "1010",
    checkNumberSubreport: { checkId: "source-check-10" },
    orderTypeName: "Take Out",
    orderChannelName: "In Store",
    grossSales: "10.00",
    netSales: "9.75",
    discounts: "0.25",
    serviceCharges: "0.25",
    taxes: "0.82",
    date: "12/17/2025 11:05 PM",
    location: "006 Freight House",
    employee: "Not persisted",
    _month: "2025-12",
    ...overrides,
  };
}

function receiptRow(overrides: Record<string, unknown> = {}) {
  const receipt = [
    "CUSTOMER: should not be retained",
    "{B} ITEM                         PRICE",
    "Latte                            5.00",
    "Customer: Jane Doe",
    "Email test@example.com",
    "Phone 612-555-1212",
    "TOTAL                            5.00",
    "CARD: should not be retained",
  ].join("\r\n");
  return {
    _type: "check_ticket_raw",
    _month: "2025-12",
    _checkId: "source-check-10",
    _parent_checkNumber: "1010",
    _parent_referenceNumber: "REF-10",
    _parent_location: "006 Freight House",
    _parent_date: "12/17/2025 11:05 PM",
    fetchedAt: "2026-01-01T00:00:00.000Z",
    raw: {
      data: encodeURIComponent(receipt).replace(/%20/g, "+"),
      refundButtonEnabled: false,
      checkTotal: 10.82,
    },
    ...overrides,
  };
}

test("parses source-local QU timestamps without inventing a timezone", () => {
  assert.deepEqual(parseDunnHistoricalSourceDate("01/02/2025 12:03 AM"), {
    businessDate: "2025-01-02",
    checkTimestamp: "2025-01-02T00:03:00",
  });
  assert.deepEqual(parseDunnHistoricalSourceDate("01/02/2025 12:03 PM"), {
    businessDate: "2025-01-02",
    checkTimestamp: "2025-01-02T12:03:00",
  });
});

test("converts signed source money to integer cents exactly", () => {
  assert.equal(exactMoneyCents("12.34", "amount"), "1234");
  assert.equal(exactMoneyCents("-12.34", "amount"), "-1234");
  assert.equal(exactMoneyCents("1,930.00", "amount"), "193000");
  assert.equal(exactMoneyCents("-0.00", "amount"), "0");
  assert.throws(
    () => exactMoneyCents("12.345", "amount"),
    (error: unknown) =>
      error instanceof DunnHistoricalSourceError &&
      error.code === "invalid_money",
  );
  assert.throws(
    () => exactMoneyCents("19,30.00", "amount"),
    (error: unknown) =>
      error instanceof DunnHistoricalSourceError &&
      error.code === "invalid_money",
  );
});

test("keeps CheckId, reference number, and check number distinct", () => {
  const parsed = parseDunnHistoricalCheck(checkRow());

  assert.equal(parsed.sourceCheckId, "source-check-10");
  assert.equal(parsed.referenceNumber, "REF-10");
  assert.equal(parsed.checkNumber, "1010");
  assert.equal(parsed.sourceStoreId, "6");
  assert.equal(parsed.businessDate, "2025-12-17");
  assert.equal(parsed.checkTimestamp, "2025-12-17T23:05:00");
  assert.equal(parsed.grossSalesCents, "1000");
  assert.equal(parsed.netSalesCents, "975");
  assert.equal(parsed.discountsCents, "25");
  assert.equal(parsed.itemsSoldCount, 2);
  assert.equal(parsed.qa.grossEqualsNetPlusDiscounts, true);
  assert.equal(parsed.qa.paidEqualsDuePlusTips, true);
  assert.match(parsed.sourceRecordSha256, /^[0-9a-f]{64}$/);
  assert.equal("employee" in parsed, false);
});

test("preserves legitimate refund signs", () => {
  const parsed = parseDunnHistoricalCheck(
    checkRow({
      itemsSoldCount: "-2",
      grossSales: "-10.00",
      netSales: "-10.00",
      discounts: "0.00",
      taxes: "-0.80",
      serviceCharges: "0.00",
      tips: "0.00",
      checkAmountDue: "-10.80",
      checkAmountPaid: "-10.80",
    }),
  );

  assert.equal(parsed.itemsSoldCount, -2);
  assert.equal(parsed.netSalesCents, "-1000");
  assert.equal(parsed.amountPaidCents, "-1080");
});

test("classifies known non-numbered lab rows for quarantine", () => {
  const parsed = parseDunnHistoricalCheck(
    checkRow({ location: "Headquarters Lab" }),
  );

  assert.equal(parsed.excludedAsLab, true);
  assert.equal(parsed.sourceStoreId, "lab:headquarters-lab");
});

test("decodes only the item section into safe plain receipt text", () => {
  const receipt = parseDunnHistoricalReceipt(receiptRow());

  assert.equal(receipt.sourceStoreId, "6");
  assert.equal(receipt.receiptCheckTotalCents, "1082");
  assert.equal(
    receipt.textSanitizerVersion,
    DUNN_RECEIPT_TEXT_SANITIZER_VERSION,
  );
  assert.match(receipt.receiptText, /Latte\s+5\.00/);
  assert.match(receipt.receiptText, /\[REDACTED\]/);
  assert.doesNotMatch(receipt.receiptText, /Jane Doe|example\.com|555-1212/);
  assert.doesNotMatch(receipt.receiptText, /should not be retained/);
  assert.doesNotMatch(receipt.receiptText, /\{B\}/);
  assert.deepEqual(receipt.receiptPayload, {});
});

test("preserves long structured QU check numbers in receipt headers", () => {
  const receipt = parseDunnHistoricalReceipt(
    receiptRow({ _parent_checkNumber: "251217141218013" }),
  );

  assert.match(receipt.receiptText, /^Check 251217141218013$/m);
});

test("accepts legacy receipts that do not expose a separate check total", () => {
  const source = receiptRow();
  const raw = source.raw as { data: string };
  const receipt = parseDunnHistoricalReceipt(
    receiptRow({
      raw: {
        data: raw.data,
        refundButtonEnabled: false,
      },
    }),
  );

  assert.equal(receipt.receiptCheckTotalCents, null);
  const result = reconcileDunnHistoricalParent(
    parseDunnHistoricalCheck(checkRow()),
    receipt,
  );
  assert.equal(result.receiptTotalEqualsAmountDue, null);
  assert.equal(result.receiptTotalEqualsAmountPaid, null);
  assert.equal(result.receiptTotalDeltaFromAmountDueCents, null);
});

test("reconciles receipt parent fields against the canonical check", () => {
  const check = parseDunnHistoricalCheck(checkRow());
  const receipt = parseDunnHistoricalReceipt(receiptRow());
  const result = reconcileDunnHistoricalParent(check, receipt);

  assert.deepEqual(result, {
    identityMatches: true,
    locationMatches: true,
    dateMatches: true,
    checkNumberMatches: true,
    referenceNumberMatches: true,
    receiptTotalEqualsAmountDue: true,
    receiptTotalEqualsAmountPaid: false,
    receiptTotalDeltaFromAmountDueCents: "0",
  });
});
