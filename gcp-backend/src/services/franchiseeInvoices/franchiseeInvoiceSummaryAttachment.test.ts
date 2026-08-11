import assert from "node:assert/strict";
import test from "node:test";

import { prepareInvoiceSummaryAccountingDelivery } from "./franchiseeInvoiceSummaryAttachment";

test("builds an exact UTF-8 accounting CSV attachment", () => {
  const csv = 'customer,memo\r\n"Ormi Ploutou, LLC",Royalty – café\r\n';
  const delivery = prepareInvoiceSummaryAccountingDelivery(
    {
      csv,
      filename: "RT_Royalty_Fund_FW32_2026-08-02.csv",
      rowCount: 2,
    },
    undefined,
    "Royalty",
  );
  const attachment = delivery.attachment;

  assert.equal(delivery.status, "attached");
  assert.ok(attachment);
  assert.equal(attachment.filename, "RT_Royalty_Fund_FW32_2026-08-02.csv");
  assert.equal(attachment.contentType, "text/csv; charset=utf-8");
  assert.equal(attachment.content.toString("utf8"), csv);
  assert.match(delivery.note, /Attached Royalty CSV/);
});

test("rejects an attachment without a filename", () => {
  assert.throws(
    () =>
      prepareInvoiceSummaryAccountingDelivery({
        csv: "a,b\r\n",
        filename: " ",
        rowCount: 1,
      }),
    /filename is required/,
  );
});

test("does not attach a header-only zero-row export", () => {
  const delivery = prepareInvoiceSummaryAccountingDelivery({
    csv: "customer,memo\r\n",
    filename: "RT_Royalty_and_Advertising_Fund_FW32_2026-08-02.csv",
    rowCount: 0,
  });

  assert.equal(delivery.status, "empty");
  assert.equal(delivery.attachment, null);
  assert.match(delivery.note, /contained no rows/);
});

test("allows the summary to continue when CSV generation fails", () => {
  const delivery = prepareInvoiceSummaryAccountingDelivery(
    null,
    "no fiscal period configured",
  );

  assert.equal(delivery.status, "failed");
  assert.equal(delivery.attachment, null);
  assert.equal(delivery.error, "no fiscal period configured");
  assert.match(delivery.note, /sent without it/);
});
