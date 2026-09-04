import { createHash } from "node:crypto";

export const DUNN_HISTORICAL_SOURCE_SYSTEM = "qu_historical_export";
export const DUNN_RECEIPT_TEXT_SANITIZER_VERSION = "qu-fixed-width-items-v1";
export const DUNN_HISTORICAL_PAYLOAD_SCHEMA_VERSION = 1;

const MONEY = /^-?(?:(?:0|[1-9]\d*)|(?:[1-9]\d{0,2}(?:,\d{3})+))\.(\d{2})$/;
const INTEGER = /^-?(?:0|[1-9]\d*)$/;
const SOURCE_DATE = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}) (AM|PM)$/;
const MAX_BIGINT = 9_223_372_036_854_775_807n;
const MIN_BIGINT = -9_223_372_036_854_775_808n;
const MAX_INTEGER = 2_147_483_647;
const MIN_INTEGER = -2_147_483_648;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_SOURCE_TEXT_BYTES = 8 * 1024 * 1024;
const LAB_LOCATION = /\b(?:lab|laboratory|test|training)\b/i;
const PRINTER_COMMAND = /\{[A-Za-z]{1,12}\}/g;
const ITEM_HEADER = /^\s*(?:\{[A-Za-z]{1,12}\}\s*)?ITEM\b.*\bPRICE\s*$/i;
const TOTAL_LINE = /^\s*(?:\{[A-Za-z]{1,12}\}\s*)?TOTAL\b/i;
const SENSITIVE_LABELED_LINE =
  /^\s*(?:customer|guest|member|loyalty|rewards?|card|account|authorization|auth(?:orization)? code|approval|payment|tender|employee|cashier|server)\s*:/i;
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE = /(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g;
const LONG_DIGIT_SEQUENCE = /\b(?:\d[ -]?){12,19}\b/g;

type JsonObject = Record<string, unknown>;

export type CanonicalDunnHistoricalCheck = {
  sourceSystem: typeof DUNN_HISTORICAL_SOURCE_SYSTEM;
  sourceStoreId: string;
  sourceCheckId: string;
  businessDate: string;
  checkTimestamp: string;
  referenceNumber: string | null;
  checkNumber: string | null;
  status: string | null;
  terminalName: string | null;
  orderTypeName: string | null;
  orderChannelName: string | null;
  itemsSoldCount: number | null;
  grossSalesCents: string;
  discountsCents: string;
  netSalesCents: string;
  taxesCents: string;
  serviceChargesCents: string;
  tipsCents: string;
  amountDueCents: string;
  amountPaidCents: string;
  sourceRecordSha256: string;
  sourceLocation: string;
  excludedAsLab: boolean;
  qa: {
    grossEqualsNetPlusDiscounts: boolean;
    paidEqualsDuePlusTips: boolean;
  };
};

export type CanonicalDunnHistoricalReceipt = {
  sourceSystem: typeof DUNN_HISTORICAL_SOURCE_SYSTEM;
  sourceStoreId: string;
  sourceCheckId: string;
  businessDate: string;
  parentCheckNumber: string | null;
  parentReferenceNumber: string | null;
  parentLocation: string;
  receiptCheckTotalCents: string | null;
  receiptPayload: Record<string, never>;
  payloadSchemaVersion: typeof DUNN_HISTORICAL_PAYLOAD_SCHEMA_VERSION;
  receiptText: string;
  textSanitizerVersion: typeof DUNN_RECEIPT_TEXT_SANITIZER_VERSION;
  sourcePayloadSha256: string;
  excludedAsLab: boolean;
};

export type ParentReconciliation = {
  identityMatches: boolean;
  locationMatches: boolean;
  dateMatches: boolean;
  checkNumberMatches: boolean;
  referenceNumberMatches: boolean;
  receiptTotalEqualsAmountDue: boolean | null;
  receiptTotalEqualsAmountPaid: boolean | null;
  receiptTotalDeltaFromAmountDueCents: string | null;
};

export class DunnHistoricalSourceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DunnHistoricalSourceError";
    this.code = code;
  }
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sourceError(code: string, message: string): never {
  throw new DunnHistoricalSourceError(code, message);
}

function requiredObject(value: unknown, label: string): JsonObject {
  if (!isObject(value))
    sourceError("invalid_object", `${label} must be an object`);
  return value;
}

function safeSourceText(
  value: unknown,
  label: string,
  maximumLength: number,
): string {
  if (typeof value !== "string") {
    sourceError("invalid_text", `${label} must be a string`);
  }
  const normalized = value.trim();
  if (!normalized || normalized.length > maximumLength) {
    sourceError(
      "invalid_text",
      `${label} must be nonempty and no longer than ${maximumLength} characters`,
    );
  }
  if (
    Array.from(normalized).some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code === 0 || code === 0x7f || (code < 0x20 && code !== 0x09);
    })
  ) {
    sourceError(
      "unsafe_text",
      `${label} contains a prohibited control character`,
    );
  }
  return normalized;
}

function optionalSourceText(
  value: unknown,
  label: string,
  maximumLength: number,
): string | null {
  if (value === null || value === undefined || value === "") return null;
  return safeSourceText(value, label, maximumLength);
}

function parseStoreLocation(
  value: unknown,
  label: string,
): {
  sourceStoreId: string;
  location: string;
  excludedAsLab: boolean;
} {
  const location = safeSourceText(value, label, 500);
  const match = /^(\d+)(?:\s+|$)/.exec(location);
  if (!match) {
    if (LAB_LOCATION.test(location)) {
      return {
        sourceStoreId: `lab:${location
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")}`,
        location,
        excludedAsLab: true,
      };
    }
    sourceError(
      "invalid_store_location",
      `${label} must begin with a numeric Dunn store key`,
    );
  }
  const sourceStoreId = match[1].replace(/^0+(?=\d)/, "");
  if (sourceStoreId === "0") {
    sourceError(
      "invalid_store_location",
      `${label} has an invalid zero store key`,
    );
  }
  return {
    sourceStoreId,
    location,
    excludedAsLab: LAB_LOCATION.test(location),
  };
}

function calendarDate(year: number, month: number, day: number): boolean {
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/** Parse the source-local wall time without inventing a timezone. */
export function parseDunnHistoricalSourceDate(
  value: unknown,
  label = "date",
): {
  businessDate: string;
  checkTimestamp: string;
} {
  const text = safeSourceText(value, label, 40);
  const match = SOURCE_DATE.exec(text);
  if (!match) {
    sourceError(
      "invalid_source_date",
      `${label} must use MM/DD/YYYY hh:mm AM/PM`,
    );
  }
  const [, monthText, dayText, yearText, hourText, minuteText, meridiem] =
    match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const sourceHour = Number(hourText);
  const minute = Number(minuteText);
  if (
    !calendarDate(year, month, day) ||
    sourceHour < 1 ||
    sourceHour > 12 ||
    minute < 0 ||
    minute > 59
  ) {
    sourceError("invalid_source_date", `${label} is not a valid source date`);
  }
  const hour =
    meridiem === "AM"
      ? sourceHour === 12
        ? 0
        : sourceHour
      : sourceHour === 12
        ? 12
        : sourceHour + 12;
  const businessDate = `${yearText}-${monthText}-${dayText}`;
  return {
    businessDate,
    checkTimestamp: `${businessDate}T${String(hour).padStart(2, "0")}:${minuteText}:00`,
  };
}

/** Convert a source decimal to signed integer cents without IEEE-754 math. */
export function exactMoneyCents(value: unknown, label: string): string {
  if (typeof value !== "string" || !MONEY.test(value)) {
    sourceError(
      "invalid_money",
      `${label} must be a strictly grouped decimal string with exactly two decimal places`,
    );
  }
  const negative = value.startsWith("-");
  const unsigned = (negative ? value.slice(1) : value).replace(/,/g, "");
  const [whole, fraction] = unsigned.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction);
  const signed = negative ? -cents : cents;
  if (signed < MIN_BIGINT || signed > MAX_BIGINT) {
    sourceError("money_out_of_range", `${label} exceeds signed bigint range`);
  }
  return signed.toString();
}

/** `raw.checkTotal` is a JSON number; accept it only when it is exact to cents. */
export function numericMoneyCents(value: unknown, label: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    sourceError("invalid_money", `${label} must be a finite JSON number`);
  }
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  if (!Number.isSafeInteger(rounded) || Math.abs(scaled - rounded) > 1e-7) {
    sourceError(
      "invalid_money",
      `${label} cannot be represented in exact cents`,
    );
  }
  return String(rounded);
}

function optionalNumericMoneyCents(
  value: unknown,
  label: string,
): string | null {
  if (value === null || value === undefined || value === "") return null;
  return numericMoneyCents(value, label);
}

function optionalInteger(value: unknown, label: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !INTEGER.test(value)) {
    sourceError("invalid_integer", `${label} must be an integer string`);
  }
  const parsed = Number(value);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < MIN_INTEGER ||
    parsed > MAX_INTEGER
  ) {
    sourceError(
      "integer_out_of_range",
      `${label} exceeds PostgreSQL integer range`,
    );
  }
  return parsed;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])]),
    );
  }
  return value;
}

export function deterministicJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function deterministicSha256(value: unknown): string {
  return createHash("sha256")
    .update(deterministicJson(value), "utf8")
    .digest("hex");
}

export function parseDunnHistoricalCheck(
  value: unknown,
): CanonicalDunnHistoricalCheck {
  const row = requiredObject(value, "check row");
  const identity = requiredObject(
    row.checkNumberSubreport,
    "checkNumberSubreport",
  );
  const sourceCheckId = safeSourceText(
    identity.checkId,
    "checkNumberSubreport.checkId",
    500,
  );
  const store = parseStoreLocation(row.location, "location");
  const sourceDate = parseDunnHistoricalSourceDate(row.date);
  const grossSalesCents = exactMoneyCents(row.grossSales, "grossSales");
  const discountsCents = exactMoneyCents(row.discounts, "discounts");
  const netSalesCents = exactMoneyCents(row.netSales, "netSales");
  const tipsCents = exactMoneyCents(row.tips, "tips");
  const amountDueCents = exactMoneyCents(row.checkAmountDue, "checkAmountDue");
  const amountPaidCents = exactMoneyCents(
    row.checkAmountPaid,
    "checkAmountPaid",
  );

  const canonical = {
    schemaVersion: 1,
    sourceSystem: DUNN_HISTORICAL_SOURCE_SYSTEM,
    sourceStoreId: store.sourceStoreId,
    sourceCheckId,
    businessDate: sourceDate.businessDate,
    checkTimestamp: sourceDate.checkTimestamp,
    referenceNumber: optionalSourceText(
      row.referenceNumber,
      "referenceNumber",
      500,
    ),
    checkNumber: optionalSourceText(row.checkNumber, "checkNumber", 500),
    status: optionalSourceText(row.checkState, "checkState", 200),
    terminalName: optionalSourceText(row.terminalName, "terminalName", 500),
    orderTypeName: optionalSourceText(row.orderTypeName, "orderTypeName", 500),
    orderChannelName: optionalSourceText(
      row.orderChannelName,
      "orderChannelName",
      500,
    ),
    itemsSoldCount: optionalInteger(row.itemsSoldCount, "itemsSoldCount"),
    grossSalesCents,
    discountsCents,
    netSalesCents,
    taxesCents: exactMoneyCents(row.taxes, "taxes"),
    serviceChargesCents: exactMoneyCents(row.serviceCharges, "serviceCharges"),
    tipsCents,
    amountDueCents,
    amountPaidCents,
  } as const;

  return {
    ...canonical,
    // Hash the complete parsed source row so even a change to a deliberately
    // non-persisted field (for example employee data) is visible in lineage.
    sourceRecordSha256: deterministicSha256(row),
    sourceLocation: store.location,
    excludedAsLab: store.excludedAsLab,
    qa: {
      grossEqualsNetPlusDiscounts:
        BigInt(grossSalesCents) ===
        BigInt(netSalesCents) + BigInt(discountsCents),
      paidEqualsDuePlusTips:
        BigInt(amountPaidCents) === BigInt(amountDueCents) + BigInt(tipsCents),
    },
  };
}

function decodeReceiptSource(value: unknown): string {
  if (typeof value !== "string" || !value) {
    sourceError("invalid_receipt_data", "raw.data must be a nonempty string");
  }
  if (Buffer.byteLength(value, "utf8") > MAX_SOURCE_TEXT_BYTES) {
    sourceError("receipt_too_large", "raw.data exceeds the source size limit");
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    sourceError(
      "invalid_receipt_encoding",
      "raw.data is not valid percent-encoded text",
    );
  }
  decoded = decoded.replace(/\r\n?/g, "\n");
  if (
    Array.from(decoded).some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return (
        code === 0 ||
        code === 0x7f ||
        (code < 0x20 && code !== 0x09 && code !== 0x0a)
      );
    })
  ) {
    sourceError(
      "unsafe_receipt_control_character",
      "decoded receipt contains a prohibited control character",
    );
  }
  return decoded;
}

function sanitizeReceiptItemSection(decoded: string): string {
  const lines = decoded.split("\n");
  const itemHeaderIndex = lines.findIndex((line) => ITEM_HEADER.test(line));
  if (itemHeaderIndex < 0) {
    sourceError(
      "receipt_item_header_missing",
      "decoded receipt does not contain the expected ITEM / PRICE header",
    );
  }
  const totalIndex = lines.findIndex(
    (line, index) => index > itemHeaderIndex && TOTAL_LINE.test(line),
  );
  if (totalIndex < 0) {
    sourceError(
      "receipt_total_missing",
      "decoded receipt does not contain TOTAL after its item header",
    );
  }

  const safeLines: string[] = [];
  for (const sourceLine of lines.slice(itemHeaderIndex, totalIndex + 1)) {
    let line = sourceLine.replace(PRINTER_COMMAND, "");
    if (SENSITIVE_LABELED_LINE.test(line)) continue;
    line = line
      .replace(EMAIL, "[REDACTED]")
      .replace(PHONE, "[REDACTED]")
      .replace(LONG_DIGIT_SEQUENCE, "[REDACTED]")
      .replace(/[ \t]+$/g, "");
    safeLines.push(line);
  }
  while (safeLines.length > 0 && !safeLines[0].trim()) safeLines.shift();
  while (safeLines.length > 0 && !safeLines.at(-1)?.trim()) safeLines.pop();
  if (safeLines.length < 2) {
    sourceError(
      "empty_receipt",
      "receipt item section is empty after redaction",
    );
  }
  return safeLines.join("\n");
}

function safeReceiptHeaderValue(value: string): string {
  return value
    .replace(EMAIL, "[REDACTED]")
    .replace(PHONE, "[REDACTED]")
    .replace(LONG_DIGIT_SEQUENCE, "[REDACTED]")
    .replace(/[\r\n\t]/g, " ")
    .trim();
}

export function parseDunnHistoricalReceipt(
  value: unknown,
): CanonicalDunnHistoricalReceipt {
  const row = requiredObject(value, "receipt row");
  const raw = requiredObject(row.raw, "raw");
  const sourceCheckId = safeSourceText(row._checkId, "_checkId", 500);
  const store = parseStoreLocation(row._parent_location, "_parent_location");
  const sourceDate = parseDunnHistoricalSourceDate(
    row._parent_date,
    "_parent_date",
  );
  const parentCheckNumber = optionalSourceText(
    row._parent_checkNumber,
    "_parent_checkNumber",
    500,
  );
  const parentReferenceNumber = optionalSourceText(
    row._parent_referenceNumber,
    "_parent_referenceNumber",
    500,
  );
  const decoded = decodeReceiptSource(raw.data);
  const safeItems = sanitizeReceiptItemSection(decoded);
  const safeLocation = safeReceiptHeaderValue(store.location);
  const safeCheck = safeReceiptHeaderValue(
    parentCheckNumber ?? parentReferenceNumber ?? sourceCheckId,
  );
  const receiptText = [
    "DUNN BROTHERS",
    safeLocation,
    String(row._parent_date),
    `Check ${safeCheck}`,
    "----------------------------------------",
    safeItems,
  ].join("\n");
  if (Buffer.byteLength(receiptText, "utf8") > MAX_TEXT_BYTES) {
    sourceError(
      "receipt_too_large",
      "sanitized receipt text exceeds the database size limit",
    );
  }

  const receiptPayload = {};
  const canonical = {
    schemaVersion: DUNN_HISTORICAL_PAYLOAD_SCHEMA_VERSION,
    sourceSystem: DUNN_HISTORICAL_SOURCE_SYSTEM,
    sourceStoreId: store.sourceStoreId,
    sourceCheckId,
    businessDate: sourceDate.businessDate,
    receiptPayload,
    receiptText,
    textSanitizerVersion: DUNN_RECEIPT_TEXT_SANITIZER_VERSION,
  } as const;
  return {
    ...canonical,
    parentCheckNumber,
    parentReferenceNumber,
    parentLocation: store.location,
    receiptCheckTotalCents: optionalNumericMoneyCents(
      raw.checkTotal,
      "raw.checkTotal",
    ),
    payloadSchemaVersion: DUNN_HISTORICAL_PAYLOAD_SCHEMA_VERSION,
    // The hash covers the raw payload; only the sanitized projection is stored.
    sourcePayloadSha256: deterministicSha256(row),
    excludedAsLab: store.excludedAsLab,
  };
}

export function reconcileDunnHistoricalParent(
  check: Pick<
    CanonicalDunnHistoricalCheck,
    | "sourceStoreId"
    | "sourceCheckId"
    | "businessDate"
    | "checkNumber"
    | "referenceNumber"
    | "amountDueCents"
    | "amountPaidCents"
  >,
  receipt: Pick<
    CanonicalDunnHistoricalReceipt,
    | "sourceStoreId"
    | "sourceCheckId"
    | "businessDate"
    | "parentCheckNumber"
    | "parentReferenceNumber"
    | "receiptCheckTotalCents"
  >,
): ParentReconciliation {
  const delta =
    receipt.receiptCheckTotalCents === null
      ? null
      : BigInt(receipt.receiptCheckTotalCents) - BigInt(check.amountDueCents);
  return {
    identityMatches:
      check.sourceCheckId === receipt.sourceCheckId &&
      check.sourceStoreId === receipt.sourceStoreId &&
      check.businessDate === receipt.businessDate,
    locationMatches: check.sourceStoreId === receipt.sourceStoreId,
    dateMatches: check.businessDate === receipt.businessDate,
    checkNumberMatches: check.checkNumber === receipt.parentCheckNumber,
    referenceNumberMatches:
      check.referenceNumber === receipt.parentReferenceNumber,
    receiptTotalEqualsAmountDue: delta === null ? null : delta === 0n,
    receiptTotalEqualsAmountPaid:
      receipt.receiptCheckTotalCents === null
        ? null
        : BigInt(receipt.receiptCheckTotalCents) ===
          BigInt(check.amountPaidCents),
    receiptTotalDeltaFromAmountDueCents: delta?.toString() ?? null,
  };
}
