import type { SesSmtpAttachment } from "../email/sesSmtp.service";

export type InvoiceSummaryAccountingCsv = {
  csv: string;
  filename: string;
  rowCount: number;
};

export type InvoiceSummaryAccountingDelivery = {
  status: "attached" | "empty" | "failed";
  attachment: SesSmtpAttachment | null;
  note: string;
  error?: string;
};

function buildAttachment(
  input: InvoiceSummaryAccountingCsv,
): SesSmtpAttachment {
  const filename = String(input.filename ?? "").trim();
  if (!filename) {
    throw new Error("accounting export filename is required");
  }
  return {
    filename,
    content: Buffer.from(String(input.csv ?? ""), "utf8"),
    contentType: "text/csv; charset=utf-8",
  };
}

export function prepareInvoiceSummaryAccountingDelivery(
  input: InvoiceSummaryAccountingCsv | null,
  error?: string,
  label = "Accounting",
): InvoiceSummaryAccountingDelivery {
  const csvLabel = `${String(label).trim() || "Accounting"} CSV`;
  if (!input) {
    const detail = String(error ?? "accounting export failed").trim();
    return {
      status: "failed",
      attachment: null,
      note: `${csvLabel} was unavailable; the invoice summary was sent without it.`,
      error: detail || "accounting export failed",
    };
  }
  if (!Number.isInteger(input.rowCount) || input.rowCount < 0) {
    throw new Error(
      "accounting export rowCount must be a non-negative integer",
    );
  }
  if (input.rowCount === 0) {
    return {
      status: "empty",
      attachment: null,
      note: `No ${csvLabel} was attached because the export contained no rows.`,
    };
  }
  return {
    status: "attached",
    attachment: buildAttachment(input),
    note: `Attached ${csvLabel}: ${input.filename} (${input.rowCount} rows).`,
  };
}
