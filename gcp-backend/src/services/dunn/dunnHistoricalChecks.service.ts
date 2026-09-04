import {
  getDunnHistoricalCheckDetailRecord,
  listDunnHistoricalCheckRecords,
  listDunnHistoricalCheckStoreRecords,
  summarizeDunnHistoricalCheckRecords,
  type DunnHistoricalCheckCursor,
  type DunnHistoricalCheckDetailRecord,
  type DunnHistoricalCheckRecord,
  type DunnHistoricalCheckStoreMetadataRecord,
  type DunnHistoricalCheckTotalsRecord,
} from "../../repositories/dunnHistoricalChecks.repo";

const DUNN_BRAND_KEY = "dunn_brothers" as const;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_RANGE_DAYS = 366;
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;
const POSITIVE_BIGINT = /^[1-9][0-9]{0,18}$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

export type DunnHistoricalCheckListQuery = {
  startDate: string;
  endDate: string;
  storeId: number | null;
  checkId: string | null;
  status: string | null;
  cursor: DunnHistoricalCheckCursor | null;
  limit: number;
};

export type DunnHistoricalReceiptModifier = {
  name: string;
  amount: string | null;
};

export type DunnHistoricalReceiptItem = {
  lineId: string | null;
  name: string;
  quantity: string | null;
  unitPriceAmount: string | null;
  grossAmount: string | null;
  discountAmount: string | null;
  netAmount: string | null;
  category: string | null;
  modifiers: DunnHistoricalReceiptModifier[];
};

export type DunnHistoricalCheckListResponse = {
  brandKey: typeof DUNN_BRAND_KEY;
  checks: DunnHistoricalCheckRecord[];
  page: {
    hasMore: boolean;
    nextCursor: string | null;
  };
};

export type DunnHistoricalCheckStoresResponse = {
  brandKey: typeof DUNN_BRAND_KEY;
  stores: DunnHistoricalCheckStoreMetadataRecord["stores"];
  availability: DunnHistoricalCheckStoreMetadataRecord["availability"];
};

export type DunnHistoricalCheckSummaryResponse = {
  brandKey: typeof DUNN_BRAND_KEY;
  totals: DunnHistoricalCheckTotalsRecord;
};

export type DunnHistoricalCheckDetailResponse = {
  brandKey: typeof DUNN_BRAND_KEY;
  check: Omit<
    DunnHistoricalCheckDetailRecord,
    "receiptPayload" | "receiptText" | "sanitizerVersion"
  > & {
    receipt: {
      items: DunnHistoricalReceiptItem[];
      receiptText: string | null;
      sanitizerVersion: string | null;
    } | null;
  };
};

export class DunnHistoricalChecksValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DunnHistoricalChecksValidationError";
  }
}

export class DunnHistoricalChecksForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DunnHistoricalChecksForbiddenError";
  }
}

function one(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function requiredText(value: unknown, name: string, maxLength: number): string {
  const normalized = String(one(value) ?? "").trim();
  if (!normalized || normalized.length > maxLength) {
    throw new DunnHistoricalChecksValidationError(
      `${name} is required and must be at most ${maxLength} characters`,
    );
  }
  return normalized;
}

function optionalText(
  value: unknown,
  name: string,
  maxLength: number,
): string | null {
  if (one(value) === undefined || one(value) === null) return null;
  const normalized = String(one(value)).trim();
  if (!normalized) return null;
  if (
    normalized.length > maxLength ||
    Array.from(normalized).some((character) => {
      const point = character.codePointAt(0) ?? 0;
      return point < 0x20 || point === 0x7f;
    })
  ) {
    throw new DunnHistoricalChecksValidationError(
      `${name} must be at most ${maxLength} safe characters`,
    );
  }
  return normalized;
}

function validYmd(value: string): boolean {
  if (!YMD.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function requireYmd(value: unknown, name: string): string {
  const normalized = requiredText(value, name, 10);
  if (!validYmd(normalized)) {
    throw new DunnHistoricalChecksValidationError(
      `${name} must use YYYY-MM-DD`,
    );
  }
  return normalized;
}

function positiveInteger(value: unknown, name: string): number {
  const raw = String(one(value) ?? "").trim();
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new DunnHistoricalChecksValidationError(
      `${name} must be a positive integer`,
    );
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) {
    throw new DunnHistoricalChecksValidationError(
      `${name} must be a safe positive integer`,
    );
  }
  return parsed;
}

function optionalPositiveInteger(value: unknown, name: string): number | null {
  return one(value) === undefined || one(value) === null || one(value) === ""
    ? null
    : positiveInteger(value, name);
}

function validHistoricalCheckId(value: string): boolean {
  return POSITIVE_BIGINT.test(value) && BigInt(value) <= POSTGRES_BIGINT_MAX;
}

function parseCursor(value: unknown): DunnHistoricalCheckCursor | null {
  if (one(value) === undefined || one(value) === null || one(value) === "") {
    return null;
  }
  const encoded = String(one(value));
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(encoded)) {
    throw new DunnHistoricalChecksValidationError("cursor is invalid");
  }
  try {
    const decoded = Buffer.from(encoded, "base64url");
    if (decoded.toString("base64url") !== encoded) {
      throw new Error("non-canonical cursor");
    }
    const parsed = JSON.parse(decoded.toString("utf8")) as Record<
      string,
      unknown
    >;
    const businessDate = String(parsed.businessDate ?? "");
    const historicalCheckId = String(parsed.historicalCheckId ?? "");
    if (
      parsed.v !== 1 ||
      !validYmd(businessDate) ||
      !validHistoricalCheckId(historicalCheckId)
    ) {
      throw new Error("invalid cursor payload");
    }
    return { businessDate, historicalCheckId };
  } catch {
    throw new DunnHistoricalChecksValidationError("cursor is invalid");
  }
}

function encodeCursor(cursor: DunnHistoricalCheckCursor): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      businessDate: cursor.businessDate,
      historicalCheckId: cursor.historicalCheckId,
    }),
    "utf8",
  ).toString("base64url");
}

export function parseDunnHistoricalCheckListQuery(
  query: Record<string, unknown>,
): DunnHistoricalCheckListQuery {
  const startDate = requireYmd(query.startDate, "startDate");
  const endDate = requireYmd(query.endDate, "endDate");
  const startMs = Date.parse(`${startDate}T00:00:00.000Z`);
  const endMs = Date.parse(`${endDate}T00:00:00.000Z`);
  const inclusiveDays = Math.floor((endMs - startMs) / 86_400_000) + 1;
  if (inclusiveDays < 1) {
    throw new DunnHistoricalChecksValidationError(
      "startDate must be on or before endDate",
    );
  }
  if (inclusiveDays > MAX_RANGE_DAYS) {
    throw new DunnHistoricalChecksValidationError(
      `date range cannot exceed ${MAX_RANGE_DAYS} days`,
    );
  }

  const limit =
    query.limit === undefined || query.limit === null || query.limit === ""
      ? DEFAULT_LIMIT
      : positiveInteger(query.limit, "limit");
  if (limit > MAX_LIMIT) {
    throw new DunnHistoricalChecksValidationError(
      `limit cannot exceed ${MAX_LIMIT}`,
    );
  }

  const cursor = parseCursor(query.cursor);
  if (
    cursor &&
    (cursor.businessDate < startDate || cursor.businessDate > endDate)
  ) {
    throw new DunnHistoricalChecksValidationError(
      "cursor is outside the requested date range",
    );
  }

  return {
    startDate,
    endDate,
    storeId: optionalPositiveInteger(query.storeId, "storeId"),
    checkId: optionalText(query.checkId, "checkId", 200),
    status: optionalText(query.status, "status", 100),
    cursor,
    limit,
  };
}

function authorizedStoreIds(values: number[]): number[] {
  return [...new Set(values)]
    .filter((value) => Number.isSafeInteger(value) && value > 0)
    .sort((left, right) => left - right);
}

function requireAuthorizedRequestedStore(
  requestedStoreId: number | null,
  allowedStoreIds: number[],
): void {
  if (
    requestedStoreId !== null &&
    !new Set(allowedStoreIds).has(requestedStoreId)
  ) {
    throw new DunnHistoricalChecksForbiddenError(
      "The requested store is outside your Dunn Brothers access.",
    );
  }
}

export async function listDunnHistoricalChecks(input: {
  query: Record<string, unknown>;
  allowedStoreIds: number[];
}): Promise<DunnHistoricalCheckListResponse> {
  const parsed = parseDunnHistoricalCheckListQuery(input.query);
  const allowedStoreIds = authorizedStoreIds(input.allowedStoreIds);
  requireAuthorizedRequestedStore(parsed.storeId, allowedStoreIds);

  const records = await listDunnHistoricalCheckRecords({
    brandKey: DUNN_BRAND_KEY,
    allowedStoreIds,
    ...parsed,
  });
  const hasMore = records.length > parsed.limit;
  const checks = records.slice(0, parsed.limit);
  const last = checks.at(-1);
  return {
    brandKey: DUNN_BRAND_KEY,
    checks,
    page: {
      hasMore,
      nextCursor:
        hasMore && last
          ? encodeCursor({
              businessDate: last.businessDate,
              historicalCheckId: last.historicalCheckId,
            })
          : null,
    },
  };
}

export async function summarizeDunnHistoricalChecks(input: {
  query: Record<string, unknown>;
  allowedStoreIds: number[];
}): Promise<DunnHistoricalCheckSummaryResponse> {
  const parsed = parseDunnHistoricalCheckListQuery({
    ...input.query,
    cursor: undefined,
    limit: DEFAULT_LIMIT,
  });
  const allowedStoreIds = authorizedStoreIds(input.allowedStoreIds);
  requireAuthorizedRequestedStore(parsed.storeId, allowedStoreIds);
  const totals = await summarizeDunnHistoricalCheckRecords({
    brandKey: DUNN_BRAND_KEY,
    allowedStoreIds,
    startDate: parsed.startDate,
    endDate: parsed.endDate,
    storeId: parsed.storeId,
    checkId: parsed.checkId,
    status: parsed.status,
  });
  return { brandKey: DUNN_BRAND_KEY, totals };
}

export async function listDunnHistoricalCheckStores(input: {
  allowedStoreIds: number[];
}): Promise<DunnHistoricalCheckStoresResponse> {
  const metadata = await listDunnHistoricalCheckStoreRecords({
    brandKey: DUNN_BRAND_KEY,
    allowedStoreIds: authorizedStoreIds(input.allowedStoreIds),
  });
  return { brandKey: DUNN_BRAND_KEY, ...metadata };
}

function safeString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const normalized = String(value).trim();
  return normalized && normalized.length <= maxLength ? normalized : null;
}

function safeDecimal(value: unknown): string | null {
  const normalized = safeString(value, 64);
  return normalized && /^-?\d+(?:\.\d+)?$/.test(normalized) ? normalized : null;
}

function receiptItems(payload: unknown): DunnHistoricalReceiptItem[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const rawItems = (payload as Record<string, unknown>).items;
  if (!Array.isArray(rawItems)) return [];
  return rawItems.slice(0, 2_000).flatMap((rawItem) => {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      return [];
    }
    const item = rawItem as Record<string, unknown>;
    const name = safeString(item.name, 500);
    if (!name) return [];
    const rawModifiers = Array.isArray(item.modifiers) ? item.modifiers : [];
    const modifiers = rawModifiers.slice(0, 200).flatMap((rawModifier) => {
      if (
        !rawModifier ||
        typeof rawModifier !== "object" ||
        Array.isArray(rawModifier)
      ) {
        return [];
      }
      const modifier = rawModifier as Record<string, unknown>;
      const modifierName = safeString(modifier.name, 500);
      return modifierName
        ? [{ name: modifierName, amount: safeDecimal(modifier.amount) }]
        : [];
    });
    return [
      {
        lineId: safeString(item.lineId, 200),
        name,
        quantity: safeDecimal(item.quantity),
        unitPriceAmount: safeDecimal(item.unitPriceAmount),
        grossAmount: safeDecimal(item.grossAmount),
        discountAmount: safeDecimal(item.discountAmount),
        netAmount: safeDecimal(item.netAmount),
        category: safeString(item.category, 300),
        modifiers,
      },
    ];
  });
}

function restoreStructuredCheckNumber(
  receiptText: string | null,
  checkNumber: string | null,
  referenceNumber: string | null,
  checkId: string,
): string | null {
  if (!receiptText) return receiptText;
  const identifier = checkNumber ?? referenceNumber ?? checkId;
  return receiptText.replace(
    /^Check \[REDACTED\]$/m,
    () => `Check ${identifier}`,
  );
}

export async function getDunnHistoricalCheck(input: {
  historicalCheckId: string;
  allowedStoreIds: number[];
}): Promise<DunnHistoricalCheckDetailResponse | null> {
  if (!validHistoricalCheckId(input.historicalCheckId)) {
    throw new DunnHistoricalChecksValidationError(
      "historicalCheckId must be a positive integer",
    );
  }
  const detail = await getDunnHistoricalCheckDetailRecord({
    brandKey: DUNN_BRAND_KEY,
    allowedStoreIds: authorizedStoreIds(input.allowedStoreIds),
    historicalCheckId: input.historicalCheckId,
  });
  if (!detail) return null;

  const { receiptPayload, receiptText, sanitizerVersion, ...header } = detail;
  const displayReceiptText = restoreStructuredCheckNumber(
    receiptText,
    header.checkNumber,
    header.referenceNumber,
    header.checkId,
  );
  const hasReceipt =
    receiptPayload !== null ||
    displayReceiptText !== null ||
    sanitizerVersion !== null;
  return {
    brandKey: DUNN_BRAND_KEY,
    check: {
      ...header,
      receipt: hasReceipt
        ? {
            items: receiptItems(receiptPayload),
            receiptText: displayReceiptText,
            sanitizerVersion,
          }
        : null,
    },
  };
}
