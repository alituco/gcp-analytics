import type { AccountingInvoicePreviewDraft } from "./franchiseeInvoiceAccountingExport.service";

export type InvoiceRunSummaryTotals = {
  invoiceCount: number;
  storeCount: number;
  currentNetSales: number;
  currentRoyaltyAmount: number;
  currentAdFundAmount: number;
  currentChargesAmount: number;
  priorRoyaltyAdditionalAmount: number;
  priorAdFundAdditionalAmount: number;
  priorRoyaltyCreditAmount: number;
  priorAdFundCreditAmount: number;
  priorAdditionalAmount: number;
  priorCreditAmount: number;
  netPriorAdjustmentAmount: number;
  totalBilledAmount: number;
};

export type InvoiceRunSummaryStore = {
  storeKey: string;
  displayName: string;
};

type PreviewAdjustment = {
  feeType: "royalty" | "ad_fund";
  adjustmentAmount: number;
};

export type InvoiceEmailPreview = {
  invoiceNumber: string;
  issueDate: string;
  store: {
    storeId: number;
    storeKey: string;
    displayName: string;
  };
  netSalesBasis: number;
  royaltyAmount: number;
  adFundAmount: number;
  totalAmount: number;
  adjustmentRows: PreviewAdjustment[];
  recipients: Array<{
    email: string;
    recipientType: "to" | "cc";
  }>;
  subject: string;
  html: string;
  text: string;
};

export type BlockedInvoicePreviewStore = {
  storeKey: string;
  displayName: string;
  reason: "missing_data" | "missing_email" | "failed";
  detail: string;
};

type TestSummaryContext = {
  recipientEmail: string;
  invoiceEmailsPrepared: number;
  invoiceEmailsSent: number;
  blockedStores: BlockedInvoicePreviewStore[];
};

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function moneyDisplay(value: number): string {
  const rounded = roundMoney(value);
  const prefix = rounded < 0 ? "-$" : "$";
  const amount = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(rounded));
  return `${prefix}${amount}`;
}

function displayUsDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? "").trim());
  if (!match) return value;
  return `${Number(match[2])}/${Number(match[3])}/${match[1]}`;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function invoiceStoreLabel(store: InvoiceRunSummaryStore): string {
  return `#${store.storeKey} ${store.displayName}`;
}

function storeSortValue(storeKey: string): number {
  if (!/^\d+$/.test(storeKey)) return Number.MAX_SAFE_INTEGER;
  const parsed = Number.parseInt(storeKey, 10);
  return Number.isSafeInteger(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}

function renderSummaryRows(rows: Array<[string, number]>): string {
  return rows
    .map(
      ([label, amount]) => `<tr>
        <td style="padding:10px;border:1px solid #d8dee9;color:#475569;">${escapeHtml(label)}</td>
        <td style="padding:10px;border:1px solid #d8dee9;text-align:right;font-weight:700;">${moneyDisplay(amount)}</td>
      </tr>`,
    )
    .join("");
}

export function summarizeInvoicePreviews(invoices: InvoiceEmailPreview[]): {
  totals: InvoiceRunSummaryTotals;
  stores: InvoiceRunSummaryStore[];
} {
  let currentNetSales = 0;
  let currentRoyaltyAmount = 0;
  let currentAdFundAmount = 0;
  let priorRoyaltyAdditionalAmount = 0;
  let priorAdFundAdditionalAmount = 0;
  let priorRoyaltyCreditAmount = 0;
  let priorAdFundCreditAmount = 0;
  let netPriorAdjustmentAmount = 0;
  let totalBilledAmount = 0;

  const storesById = new Map<number, InvoiceRunSummaryStore>();
  for (const invoice of invoices) {
    storesById.set(invoice.store.storeId, {
      storeKey: invoice.store.storeKey,
      displayName: invoice.store.displayName,
    });
    currentNetSales += invoice.netSalesBasis;
    currentRoyaltyAmount += invoice.royaltyAmount;
    currentAdFundAmount += invoice.adFundAmount;
    totalBilledAmount += invoice.totalAmount;

    for (const adjustment of invoice.adjustmentRows) {
      const amount = adjustment.adjustmentAmount;
      netPriorAdjustmentAmount += amount;
      if (adjustment.feeType === "royalty") {
        if (amount >= 0) priorRoyaltyAdditionalAmount += amount;
        else priorRoyaltyCreditAmount += Math.abs(amount);
      } else if (amount >= 0) {
        priorAdFundAdditionalAmount += amount;
      } else {
        priorAdFundCreditAmount += Math.abs(amount);
      }
    }
  }

  const currentChargesAmount = currentRoyaltyAmount + currentAdFundAmount;
  const priorAdditionalAmount =
    priorRoyaltyAdditionalAmount + priorAdFundAdditionalAmount;
  const priorCreditAmount = priorRoyaltyCreditAmount + priorAdFundCreditAmount;
  const stores = [...storesById.values()].sort((left, right) => {
    const numeric =
      storeSortValue(left.storeKey) - storeSortValue(right.storeKey);
    return numeric || left.displayName.localeCompare(right.displayName);
  });

  return {
    totals: {
      invoiceCount: invoices.length,
      storeCount: stores.length,
      currentNetSales: roundMoney(currentNetSales),
      currentRoyaltyAmount: roundMoney(currentRoyaltyAmount),
      currentAdFundAmount: roundMoney(currentAdFundAmount),
      currentChargesAmount: roundMoney(currentChargesAmount),
      priorRoyaltyAdditionalAmount: roundMoney(priorRoyaltyAdditionalAmount),
      priorAdFundAdditionalAmount: roundMoney(priorAdFundAdditionalAmount),
      priorRoyaltyCreditAmount: roundMoney(priorRoyaltyCreditAmount),
      priorAdFundCreditAmount: roundMoney(priorAdFundCreditAmount),
      priorAdditionalAmount: roundMoney(priorAdditionalAmount),
      priorCreditAmount: roundMoney(priorCreditAmount),
      netPriorAdjustmentAmount: roundMoney(netPriorAdjustmentAmount),
      totalBilledAmount: roundMoney(totalBilledAmount),
    },
    stores,
  };
}

export function buildAccountingInvoicePreviewDrafts(
  invoices: InvoiceEmailPreview[],
): AccountingInvoicePreviewDraft[] {
  return invoices.map((invoice) => {
    let royaltyAmount = invoice.royaltyAmount;
    let adFundAmount = invoice.adFundAmount;
    for (const adjustment of invoice.adjustmentRows) {
      if (adjustment.feeType === "royalty") {
        royaltyAmount += adjustment.adjustmentAmount;
      } else {
        adFundAmount += adjustment.adjustmentAmount;
      }
    }
    return {
      invoiceNumber: invoice.invoiceNumber,
      issueDate: invoice.issueDate,
      storeId: invoice.store.storeId,
      storeKey: invoice.store.storeKey,
      storeName: invoice.store.displayName,
      royaltyAmount: roundMoney(royaltyAmount),
      adFundAmount: roundMoney(adFundAmount),
    };
  });
}

export function buildTestInvoiceEmail(input: {
  invoice: InvoiceEmailPreview;
  recipientEmail: string;
}): {
  recipients: [string];
  subject: string;
  html: string;
  text: string;
} {
  const intendedRecipients = input.invoice.recipients
    .map(
      (recipient) =>
        `${recipient.recipientType.toUpperCase()}: ${recipient.email}`,
    )
    .join(" · ");
  const intendedText = intendedRecipients || "No production recipient";
  const subject = `[TEST — DO NOT PAY] ${input.invoice.subject}`.slice(0, 200);
  const banner = `<div style="margin:16px;padding:16px;border:3px solid #b91c1c;background:#fee2e2;color:#7f1d1d;font-family:Arial,Helvetica,sans-serif;line-height:1.5;">
    <div style="font-size:18px;font-weight:800;">TEST PREVIEW — DO NOT PAY</div>
    <div>This QA snapshot was delivered only to ${escapeHtml(input.recipientEmail)}. Production recipient lists were not used.</div>
    <div style="margin-top:6px;font-size:12px;"><strong>Production recipient configuration:</strong> ${escapeHtml(intendedText)}</div>
  </div>`;
  const html = /<body\b[^>]*>/i.test(input.invoice.html)
    ? input.invoice.html.replace(
        /(<body\b[^>]*>)/i,
        (bodyTag) => `${bodyTag}${banner}`,
      )
    : `${banner}${input.invoice.html}`;
  const text = `TEST PREVIEW — DO NOT PAY
Delivered only to: ${input.recipientEmail}
Production recipient configuration: ${intendedText}
Production recipient lists were not used. This is a snapshot and does not approve or freeze the production run.

${input.invoice.text}`;

  return {
    recipients: [input.recipientEmail],
    subject,
    html,
    text,
  };
}

export function buildInvoiceRunSummaryEmail(input: {
  brandName: string;
  subjectLabel: string;
  periodStart: string;
  periodEnd: string;
  runCreatedAtDisplay: string;
  totals: InvoiceRunSummaryTotals;
  stores: InvoiceRunSummaryStore[];
  accountingNote: string;
  test?: TestSummaryContext;
}): { subject: string; html: string; text: string } {
  const blockedDetail = (store: BlockedInvoicePreviewStore): string => {
    if (store.reason === "missing_data") {
      return "Sales data did not meet the production readiness threshold.";
    }
    if (store.reason === "missing_email") {
      return "Production recipient configuration is incomplete.";
    }
    return "Preview preparation or test delivery failed; see the admin result for details.";
  };
  const storeListText = input.stores.map(invoiceStoreLabel).join(" · ");
  const storeListHtml =
    input.stores.length === 0
      ? ""
      : `<div style="margin-top:20px;padding-top:14px;border-top:1px solid #e2e8f0;color:#94a3b8;font-size:11px;line-height:1.5;word-break:break-word;">
          <div style="font-weight:700;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:4px;">Stores included</div>
          ${escapeHtml(storeListText)}
        </div>`;
  const label = input.subjectLabel.trim();
  const prefix = input.test
    ? "[TEST — DO NOT PAY] "
    : label
      ? `[${label}] `
      : "";
  const subject =
    `${prefix}${input.brandName} Weekly Invoice Summary - ${displayUsDate(input.periodStart)} to ${displayUsDate(input.periodEnd)}`.slice(
      0,
      200,
    );
  const blockedListHtml = input.test?.blockedStores.length
    ? `<div style="margin-top:8px;font-size:12px;"><strong>Would not send in production:</strong><ul style="margin:6px 0 0;padding-left:20px;">${input.test.blockedStores
        .map(
          (store) =>
            `<li>${escapeHtml(invoiceStoreLabel(store))}: ${escapeHtml(blockedDetail(store))}</li>`,
        )
        .join("")}</ul></div>`
    : "";
  const testBanner = input.test
    ? `<div style="margin-bottom:18px;padding:16px;border:3px solid #b91c1c;background:#fee2e2;color:#7f1d1d;line-height:1.5;">
          <div style="font-size:18px;font-weight:800;">TEST PREVIEW — DO NOT PAY</div>
          <div>This QA snapshot was delivered only to ${escapeHtml(input.test.recipientEmail)}. Configured invoice and summary recipient lists were not used.</div>
          <div style="margin-top:6px;font-size:12px;">${input.test.invoiceEmailsSent} of ${input.test.invoiceEmailsPrepared} prepared invoice emails were delivered before this summary. This snapshot does not approve, pause, or freeze the production run.</div>
          ${blockedListHtml}
        </div>`
    : "";

  const html = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>${escapeHtml(subject)}</title></head>
  <body style="margin:0;background:#f8fafc;color:#0f172a;font-family:Arial,Helvetica,sans-serif;">
    <div style="max-width:720px;margin:0 auto;padding:28px;">
      ${testBanner}
      <div style="background:#ffffff;border:1px solid #d8dee9;border-radius:8px;padding:24px;">
        <div style="border-bottom:2px solid #0f172a;padding-bottom:16px;">
          ${label ? `<div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;margin-bottom:6px;">${escapeHtml(label)}</div>` : ""}
          <h1 style="margin:0;font-size:24px;line-height:1.2;">${input.brandName} Weekly Invoice Summary</h1>
          <div style="margin-top:8px;color:#475569;">${escapeHtml(displayUsDate(input.periodStart))} to ${escapeHtml(displayUsDate(input.periodEnd))}</div>
          <div style="margin-top:4px;color:#475569;">Run created ${escapeHtml(input.runCreatedAtDisplay)} · ${escapeHtml(input.totals.invoiceCount)} invoices ${input.test ? "prepared for production" : "sent"} · ${escapeHtml(input.totals.storeCount)} stores</div>
        </div>

        <div style="margin:22px 0 18px;padding:18px;border:1px solid #d8dee9;background:#f8fafc;border-radius:8px;">
          <div style="font-size:13px;color:#64748b;">Total billed</div>
          <div style="font-size:34px;font-weight:700;line-height:1.1;margin-top:4px;">${moneyDisplay(input.totals.totalBilledAmount)}</div>
        </div>

        <table style="width:100%;border-collapse:collapse;background:#ffffff;">
          <tbody>
            ${renderSummaryRows([
              ["Last week net sales", input.totals.currentNetSales],
              ["Last week royalty", input.totals.currentRoyaltyAmount],
              ["Last week ad fund", input.totals.currentAdFundAmount],
              [
                "Last week royalty + ad fund",
                input.totals.currentChargesAmount,
              ],
              [
                "Prior-period additional charges",
                input.totals.priorAdditionalAmount,
              ],
              ["Prior-period credits", input.totals.priorCreditAmount],
              [
                "Net prior-period adjustment",
                input.totals.netPriorAdjustmentAmount,
              ],
              ["Total billed", input.totals.totalBilledAmount],
            ])}
          </tbody>
        </table>

        <div style="margin-top:16px;color:#64748b;font-size:12px;line-height:1.5;">
          Amounts are billed invoice totals, not payment receipts. Prior-period credits are shown as positive credit amounts and are already netted into total billed.
        </div>
        <div style="margin-top:8px;color:#64748b;font-size:12px;line-height:1.5;">
          ${escapeHtml(input.accountingNote)}
        </div>
        ${storeListHtml}
      </div>
    </div>
  </body>
</html>`;

  const blockedText = input.test?.blockedStores.length
    ? `\n\nWould not send in production:\n${input.test.blockedStores
        .map(
          (store) => `- ${invoiceStoreLabel(store)}: ${blockedDetail(store)}`,
        )
        .join("\n")}`
    : "";
  const testText = input.test
    ? `TEST PREVIEW — DO NOT PAY
Delivered only to: ${input.test.recipientEmail}
Configured invoice and summary recipient lists were not used.
Invoice test emails delivered: ${input.test.invoiceEmailsSent} of ${input.test.invoiceEmailsPrepared}
This snapshot does not approve, pause, or freeze the production run.${blockedText}

`
    : "";
  const text = `${testText}${input.brandName} weekly invoice summary
Period: ${displayUsDate(input.periodStart)} to ${displayUsDate(input.periodEnd)}
Run created: ${input.runCreatedAtDisplay}
Invoices ${input.test ? "prepared for production" : "sent"}: ${input.totals.invoiceCount}
Stores: ${input.totals.storeCount}
Last week net sales: ${moneyDisplay(input.totals.currentNetSales)}
Last week royalty: ${moneyDisplay(input.totals.currentRoyaltyAmount)}
Last week ad fund: ${moneyDisplay(input.totals.currentAdFundAmount)}
Last week royalty + ad fund: ${moneyDisplay(input.totals.currentChargesAmount)}
Prior-period additional charges: ${moneyDisplay(input.totals.priorAdditionalAmount)}
Prior-period credits: ${moneyDisplay(input.totals.priorCreditAmount)}
Net prior-period adjustment: ${moneyDisplay(input.totals.netPriorAdjustmentAmount)}
Total billed: ${moneyDisplay(input.totals.totalBilledAmount)}
${input.accountingNote}

Amounts are billed invoice totals, not payment receipts.${
    storeListText ? `\n\nStores included: ${storeListText}` : ""
  }`;

  return { subject, html, text };
}
