import { runAthenaQuery } from "../athena/athena.service";
import {
  getDunnLtoReadiness,
  type DunnLtoReadiness,
} from "../dunn/dunnLtoReadiness.service";
import { buildDunnItemCheckReconciliationQuery } from "./dunnItemCheckReconciliation.query";

const BRAND_KEY = "dunn_brothers";
const START_DATE = "2026-01-01";
const ATHENA_TIMEOUT_MS = 300_000;
const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_TTL_MS = Number(
  process.env.DUNN_ITEM_RECONCILIATION_CACHE_TTL_MS ?? DEFAULT_CACHE_TTL_MS,
);

export type DunnItemCheckReconciliationStatus =
  | "healthy"
  | "review"
  | "no_data";

type MetricTotals = {
  totalChecks: number;
  representedChecks: number;
  checksWithoutItems: number;
  zeroSalesChecksWithoutItems: number;
  nonzeroChecks: number;
  representedNonzeroChecks: number;
  nonzeroChecksWithoutItems: number;
  itemRows: number;
  exactChecks: number;
  withinOnePctChecks: number;
  checkNetSalesCents: number;
  representedCheckNetSalesCents: number;
  itemAmountCents: number;
  ticketDiscountCents: number;
  itemDiscountCents: number;
  adjustedItemSalesCents: number;
  differenceCents: number;
  absoluteDifferenceCents: number;
  invalidDiscountRows: number;
};

export type DunnItemCheckReconciliationMetric = MetricTotals & {
  coveragePct: number | null;
  nonzeroCoveragePct: number | null;
  representedCheckSalesPct: number | null;
  exactCheckPct: number | null;
  withinOnePctCheckPct: number | null;
  accuracyPct: number | null;
};

export type DunnItemCheckReconciliationStore =
  DunnItemCheckReconciliationMetric & {
    storeId: string;
    status: DunnItemCheckReconciliationStatus;
  };

export type DunnItemCheckReconciliationDay =
  DunnItemCheckReconciliationMetric & {
    businessDate: string;
    status: DunnItemCheckReconciliationStatus;
    stores: DunnItemCheckReconciliationStore[];
  };

export type DunnItemCheckReconciliationMonth =
  DunnItemCheckReconciliationMetric & {
    month: string;
    status: DunnItemCheckReconciliationStatus;
  };

export type DunnItemCheckReconciliationResponse = {
  brandKey: typeof BRAND_KEY;
  generatedAtUtc: string;
  status: DunnItemCheckReconciliationStatus;
  statusDetail: string;
  range: {
    startDate: string;
    endDate: string | null;
    checkFirstDate: string | null;
    checkLastDate: string | null;
    itemFirstDate: string | null;
    itemLastDate: string | null;
  };
  freshness: {
    evaluatedDate: string;
    isEvaluatedDateComplete: boolean;
    latestCompleteDate: string | null;
    evaluatedAtUtc: string;
  };
  definitions: {
    checks: string;
    items: string;
    coverage: string;
    arithmetic: string;
    status: string;
    timing: string;
  };
  summary: DunnItemCheckReconciliationMetric;
  days: DunnItemCheckReconciliationDay[];
  months: DunnItemCheckReconciliationMonth[];
};

export type DunnItemCheckStoreDay = MetricTotals & {
  storeId: string;
  businessDate: string;
};

type CacheEntry = {
  expiresAt: number;
  value: DunnItemCheckReconciliationResponse;
};

let cached: CacheEntry | null = null;
let inFlight: Promise<DunnItemCheckReconciliationResponse> | null = null;

function emptyTotals(): MetricTotals {
  return {
    totalChecks: 0,
    representedChecks: 0,
    checksWithoutItems: 0,
    zeroSalesChecksWithoutItems: 0,
    nonzeroChecks: 0,
    representedNonzeroChecks: 0,
    nonzeroChecksWithoutItems: 0,
    itemRows: 0,
    exactChecks: 0,
    withinOnePctChecks: 0,
    checkNetSalesCents: 0,
    representedCheckNetSalesCents: 0,
    itemAmountCents: 0,
    ticketDiscountCents: 0,
    itemDiscountCents: 0,
    adjustedItemSalesCents: 0,
    differenceCents: 0,
    absoluteDifferenceCents: 0,
    invalidDiscountRows: 0,
  };
}

const METRIC_FIELDS = Object.keys(emptyTotals()) as Array<keyof MetricTotals>;

function addTotals(target: MetricTotals, source: MetricTotals): void {
  for (const field of METRIC_FIELDS) target[field] += source[field];
}

function percentage(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return (numerator / denominator) * 100;
}

function representedCheckSalesPct(totals: MetricTotals): number | null {
  if (totals.totalChecks === 0) return null;
  if (totals.checkNetSalesCents === 0) {
    return totals.representedCheckNetSalesCents === 0 ? 100 : null;
  }
  return (
    (totals.representedCheckNetSalesCents / totals.checkNetSalesCents) * 100
  );
}

function accuracyPct(totals: MetricTotals): number | null {
  if (totals.representedChecks === 0) return null;
  if (totals.representedCheckNetSalesCents === 0) {
    return totals.absoluteDifferenceCents === 0 ? 100 : null;
  }
  return Math.max(
    0,
    100 -
      (totals.absoluteDifferenceCents /
        Math.abs(totals.representedCheckNetSalesCents)) *
        100,
  );
}

function metric(totals: MetricTotals): DunnItemCheckReconciliationMetric {
  return {
    ...totals,
    coveragePct: percentage(totals.representedChecks, totals.totalChecks),
    nonzeroCoveragePct: percentage(
      totals.representedNonzeroChecks,
      totals.nonzeroChecks,
    ),
    representedCheckSalesPct: representedCheckSalesPct(totals),
    exactCheckPct: percentage(totals.exactChecks, totals.representedChecks),
    withinOnePctCheckPct: percentage(
      totals.withinOnePctChecks,
      totals.representedChecks,
    ),
    accuracyPct: accuracyPct(totals),
  };
}

function status(totals: MetricTotals): DunnItemCheckReconciliationStatus {
  if (totals.totalChecks === 0) return "no_data";
  if (
    totals.invalidDiscountRows > 0 ||
    totals.nonzeroChecksWithoutItems > 0 ||
    totals.representedCheckNetSalesCents !== totals.checkNetSalesCents ||
    totals.exactChecks !== totals.representedChecks
  ) {
    return "review";
  }
  return "healthy";
}

function statusDetail(totals: MetricTotals): string {
  if (totals.totalChecks === 0) {
    return "No complete Dunn webhook checks were found in the reconciliation range.";
  }

  const issues: string[] = [];
  if (totals.invalidDiscountRows > 0) {
    issues.push(
      `${totals.invalidDiscountRows} item rows have malformed discounts`,
    );
  }
  if (totals.nonzeroChecksWithoutItems > 0) {
    issues.push(
      `${totals.nonzeroChecksWithoutItems} nonzero-sales checks have no item rows`,
    );
  }
  if (totals.representedCheckNetSalesCents !== totals.checkNetSalesCents) {
    issues.push("represented-check sales do not cover all webhook check sales");
  }
  const mismatchedChecks = totals.representedChecks - totals.exactChecks;
  if (mismatchedChecks > 0) {
    issues.push(
      `${mismatchedChecks} represented checks do not reconcile arithmetically`,
    );
  }
  if (issues.length > 0) return `${issues.join("; ")}.`;
  if (totals.zeroSalesChecksWithoutItems > 0) {
    return `${totals.zeroSalesChecksWithoutItems} zero-sales checks have no item rows; nonzero-sales coverage and item arithmetic otherwise reconcile.`;
  }
  return "Every complete Dunn webhook check has item coverage and exact item arithmetic.";
}

function integer(
  value: unknown,
  field: string,
  options: { signed?: boolean } = {},
): number {
  if (value === null || value === undefined || value === "") {
    throw new Error(`Missing Dunn item reconciliation ${field}`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || (!options.signed && parsed < 0)) {
    throw new Error(`Invalid Dunn item reconciliation ${field}`);
  }
  return parsed;
}

function ymd(value: unknown, field: string): string {
  const text = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new Error(`Invalid Dunn item reconciliation ${field}`);
  }
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== text
  ) {
    throw new Error(`Invalid Dunn item reconciliation ${field}`);
  }
  return text;
}

function text(value: unknown, field: string): string {
  const result = String(value ?? "").trim();
  if (
    !result ||
    result.length > 100 ||
    Array.from(result).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 31 || codePoint === 127;
    })
  ) {
    throw new Error(`Invalid Dunn item reconciliation ${field}`);
  }
  return result;
}

function parseStoreDay(
  row: Record<string, string | null>,
): DunnItemCheckStoreDay {
  const result: DunnItemCheckStoreDay = {
    storeId: text(row.store_id, "store_id"),
    businessDate: ymd(row.business_date, "business_date"),
    totalChecks: integer(row.total_checks, "total_checks"),
    representedChecks: integer(row.represented_checks, "represented_checks"),
    checksWithoutItems: integer(
      row.checks_without_items,
      "checks_without_items",
    ),
    zeroSalesChecksWithoutItems: integer(
      row.zero_sales_checks_without_items,
      "zero_sales_checks_without_items",
    ),
    nonzeroChecks: integer(row.nonzero_checks, "nonzero_checks"),
    representedNonzeroChecks: integer(
      row.represented_nonzero_checks,
      "represented_nonzero_checks",
    ),
    nonzeroChecksWithoutItems: integer(
      row.nonzero_checks_without_items,
      "nonzero_checks_without_items",
    ),
    itemRows: integer(row.item_rows, "item_rows"),
    exactChecks: integer(row.exact_checks, "exact_checks"),
    withinOnePctChecks: integer(
      row.within_one_pct_checks,
      "within_one_pct_checks",
    ),
    checkNetSalesCents: integer(
      row.check_net_sales_cents,
      "check_net_sales_cents",
      { signed: true },
    ),
    representedCheckNetSalesCents: integer(
      row.represented_check_net_sales_cents,
      "represented_check_net_sales_cents",
      { signed: true },
    ),
    itemAmountCents: integer(row.item_amount_cents, "item_amount_cents", {
      signed: true,
    }),
    ticketDiscountCents: integer(
      row.ticket_discount_cents,
      "ticket_discount_cents",
      { signed: true },
    ),
    itemDiscountCents: integer(row.item_discount_cents, "item_discount_cents", {
      signed: true,
    }),
    adjustedItemSalesCents: integer(
      row.adjusted_item_sales_cents,
      "adjusted_item_sales_cents",
      { signed: true },
    ),
    differenceCents: integer(row.difference_cents, "difference_cents", {
      signed: true,
    }),
    absoluteDifferenceCents: integer(
      row.absolute_difference_cents,
      "absolute_difference_cents",
    ),
    invalidDiscountRows: integer(
      row.invalid_discount_rows,
      "invalid_discount_rows",
    ),
  };

  if (
    result.totalChecks !==
      result.representedChecks + result.checksWithoutItems ||
    result.checksWithoutItems !==
      result.nonzeroChecksWithoutItems + result.zeroSalesChecksWithoutItems ||
    result.nonzeroChecks !==
      result.representedNonzeroChecks + result.nonzeroChecksWithoutItems ||
    result.representedChecks > result.totalChecks ||
    result.representedNonzeroChecks > result.representedChecks ||
    result.exactChecks > result.representedChecks ||
    result.withinOnePctChecks > result.representedChecks ||
    result.invalidDiscountRows > result.itemRows ||
    result.adjustedItemSalesCents !==
      result.itemAmountCents -
        result.ticketDiscountCents -
        result.itemDiscountCents ||
    result.differenceCents !==
      result.adjustedItemSalesCents - result.representedCheckNetSalesCents ||
    result.absoluteDifferenceCents < Math.abs(result.differenceCents)
  ) {
    throw new Error("Invalid Dunn item reconciliation aggregate invariants");
  }
  return result;
}

function dateRange(values: string[]): {
  first: string | null;
  last: string | null;
} {
  const sorted = [...new Set(values.filter(Boolean))].sort();
  return { first: sorted[0] ?? null, last: sorted.at(-1) ?? null };
}

function storeSort(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true });
}

export function buildDunnItemCheckReconciliationResponse(input: {
  rows: DunnItemCheckStoreDay[];
  readiness: DunnLtoReadiness;
  now?: Date;
}): DunnItemCheckReconciliationResponse {
  const endDate = input.readiness.latestCompleteDate;
  if (
    input.rows.some(
      (row) =>
        !endDate || row.businessDate < START_DATE || row.businessDate > endDate,
    )
  ) {
    throw new Error("Dunn item reconciliation row is outside the report range");
  }

  const rows = [...input.rows].sort(
    (left, right) =>
      left.businessDate.localeCompare(right.businessDate) ||
      storeSort(left.storeId, right.storeId),
  );
  const summaryTotals = emptyTotals();
  const monthTotals = new Map<string, MetricTotals>();
  const dayRows = new Map<string, DunnItemCheckStoreDay[]>();

  for (const row of rows) {
    addTotals(summaryTotals, row);
    const month = row.businessDate.slice(0, 7);
    const monthMetric = monthTotals.get(month) ?? emptyTotals();
    addTotals(monthMetric, row);
    monthTotals.set(month, monthMetric);
    const stores = dayRows.get(row.businessDate) ?? [];
    stores.push(row);
    dayRows.set(row.businessDate, stores);
  }

  const recentDates = [...dayRows.keys()].sort().reverse().slice(0, 7);
  const days = recentDates.map((businessDate) => {
    const stores = (dayRows.get(businessDate) ?? [])
      .map((row) => ({
        ...metric(row),
        storeId: row.storeId,
        status: status(row),
      }))
      .sort((left, right) => storeSort(left.storeId, right.storeId));
    const totals = emptyTotals();
    stores.forEach((store) => addTotals(totals, store));
    return {
      ...metric(totals),
      businessDate,
      status: status(totals),
      stores,
    };
  });

  const months = [...monthTotals.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([month, totals]) => ({
      ...metric(totals),
      month,
      status: status(totals),
    }));
  const checkRange = dateRange(rows.map((row) => row.businessDate));
  const itemRange = dateRange(
    rows
      .filter((row) => row.representedChecks > 0)
      .map((row) => row.businessDate),
  );

  return {
    brandKey: BRAND_KEY,
    generatedAtUtc: (input.now ?? new Date()).toISOString(),
    status: status(summaryTotals),
    statusDetail: statusDetail(summaryTotals),
    range: {
      startDate: START_DATE,
      endDate,
      checkFirstDate: checkRange.first,
      checkLastDate: checkRange.last,
      itemFirstDate: itemRange.first,
      itemLastDate: itemRange.last,
    },
    freshness: {
      evaluatedDate: input.readiness.evaluatedDate,
      isEvaluatedDateComplete: input.readiness.isComplete,
      latestCompleteDate: input.readiness.latestCompleteDate,
      evaluatedAtUtc: input.readiness.evaluatedAt,
    },
    definitions: {
      checks: "Closed Dunn rows from gcp_bronze.plum_checks_latest.",
      items:
        "Closed Dunn rows from gcp_bronze.plum_items_latest, the same source used by the LTO export.",
      coverage:
        "An item represents a check only when restaurant, source file, raw store, business date, check number, and null-safe order number all match; nonzero coverage includes refunds.",
      arithmetic:
        "Per represented check: item amount minus ticketDiscount minus itemDiscount. Signed and absolute differences are aggregated separately so offsets cannot hide errors.",
      status:
        "Review means a nonzero-sales check lacks items, a discount is malformed, represented sales are incomplete, or any represented check is not exact. Missing zero-sales item sets remain visible without failing financial coverage.",
      timing:
        "Fixed January 1, 2026 start through the latest complete Dunn business date from webhook readiness.",
    },
    summary: metric(summaryTotals),
    days,
    months,
  };
}

function effectiveCacheTtlMs(): number {
  return Number.isFinite(CACHE_TTL_MS) && CACHE_TTL_MS > 0
    ? CACHE_TTL_MS
    : DEFAULT_CACHE_TTL_MS;
}

async function loadDunnItemCheckReconciliation(input: {
  refresh: boolean;
}): Promise<DunnItemCheckReconciliationResponse> {
  const readiness = await getDunnLtoReadiness();
  const endDate = readiness.latestCompleteDate;
  const rows =
    endDate && endDate >= START_DATE
      ? await runAthenaQuery(
          buildDunnItemCheckReconciliationQuery({
            startDate: START_DATE,
            endDate,
          }),
          {
            timeoutMs: ATHENA_TIMEOUT_MS,
            cacheTtlSeconds: input.refresh
              ? 0
              : Math.ceil(effectiveCacheTtlMs() / 1000),
          },
        )
      : [];

  return buildDunnItemCheckReconciliationResponse({
    rows: rows.map(parseStoreDay),
    readiness,
  });
}

export async function getDunnItemCheckReconciliation(input?: {
  refresh?: boolean;
}): Promise<DunnItemCheckReconciliationResponse> {
  const refresh = input?.refresh === true;
  if (!refresh && cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (inFlight) return inFlight;

  inFlight = loadDunnItemCheckReconciliation({ refresh })
    .then((value) => {
      cached = {
        value,
        expiresAt: Date.now() + effectiveCacheTtlMs(),
      };
      return value;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

export const dunnItemCheckReconciliationTestUtils = {
  parseStoreDay,
  status,
};
