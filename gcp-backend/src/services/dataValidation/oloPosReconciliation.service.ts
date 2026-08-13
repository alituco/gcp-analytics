import { runAthenaQuery } from "../athena/athena.service";
import { buildOloPosReconciliationQuery } from "./oloPosReconciliation.query";

const DEFAULT_WINDOW_DAYS = positiveInteger(
  process.env.OLO_POS_RECONCILIATION_DEFAULT_WINDOW_DAYS,
  7,
);
const MAX_WINDOW_DAYS = 35;
const CACHE_TTL_MS = positiveInteger(
  process.env.OLO_POS_RECONCILIATION_CACHE_TTL_MS,
  6 * 60 * 60 * 1000,
);
const SOURCE_LOOKBACK_DAYS = positiveInteger(
  process.env.OLO_POS_RECONCILIATION_SOURCE_LOOKBACK_DAYS,
  120,
);
const ATHENA_TIMEOUT_MS = 300_000;
const BUSINESS_TIMEZONE = "America/Los_Angeles";

export type OloPosReconciliationStatus =
  | "healthy"
  | "pending"
  | "review"
  | "no_data";

export type OloPosReconciliationMetric = {
  oloOrders: number;
  posChecks: number;
  exactMatches: number;
  inferredMatches: number;
  dateShiftedMatches: number;
  ambiguousOrders: number;
  oloOnly: number;
  posOnly: number;
  oloSalesCents: number;
  posSalesCents: number;
  differenceCents: number;
  matchRatePct: number | null;
};

export type OloPosReconciliationStore = OloPosReconciliationMetric & {
  storeId: string;
};

export type OloPosReconciliationChannel = OloPosReconciliationMetric & {
  channel: string;
  stores: OloPosReconciliationStore[];
};

export type OloPosReconciliationDay = OloPosReconciliationMetric & {
  businessDate: string;
  status: Exclude<OloPosReconciliationStatus, "no_data">;
  channels: OloPosReconciliationChannel[];
};

export type OloPosReconciliationResponse = {
  brandKey: "rusty_taco";
  pipelineKey: "olo_pos_reconciliation";
  generatedAtUtc: string;
  queriedAtUtc: string;
  status: OloPosReconciliationStatus;
  statusDetail: string;
  range: {
    startDate: string;
    endDate: string;
    completedThroughDate: string;
    windowDays: number;
  };
  summary: OloPosReconciliationMetric & {
    completedIssueDates: number;
    pendingDates: number;
  };
  definitions: {
    comparisonMode: string;
    oloSource: string;
    posSource: string;
    exactMatch: string;
    inferredMatch: string;
    comparableSales: string;
  };
  days: OloPosReconciliationDay[];
};

type LiveReconciliationRow = OloPosReconciliationMetric & {
  businessDate: string;
  storeId: string;
  channel: string;
};

type CacheEntry = {
  expiresAt: number;
  value: OloPosReconciliationResponse;
};

type FailureEntry = {
  expiresAt: number;
  error: Error;
};

export type OloPosReconciliationRequestState =
  | { state: "ready"; value: OloPosReconciliationResponse }
  | { state: "loading" };

const cache = new Map<number, CacheEntry>();
const inFlight = new Map<number, Promise<OloPosReconciliationResponse>>();
const failures = new Map<number, FailureEntry>();
const FAILURE_TTL_MS = 60_000;

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function integer(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function dateInTimezone(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  return `${values.year}-${values.month}-${values.day}`;
}

export function normalizeOloPosWindowDays(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return DEFAULT_WINDOW_DAYS;
  return Math.min(parsed, MAX_WINDOW_DAYS);
}

function dateSequence(startDate: string, endDate: string): string[] {
  const current = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const values: string[] = [];
  while (current <= end) {
    values.push(isoDate(current));
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return values;
}

export function oloPosReconciliationDateRange(
  now = new Date(),
  windowDays = DEFAULT_WINDOW_DAYS,
) {
  const end = new Date(`${dateInTimezone(now, BUSINESS_TIMEZONE)}T00:00:00Z`);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - Math.max(1, windowDays) + 1);
  const completedThrough = new Date(end);
  completedThrough.setUTCDate(completedThrough.getUTCDate() - 2);
  return {
    startDate: isoDate(start),
    endDate: isoDate(end),
    completedThroughDate: isoDate(completedThrough),
  };
}

function emptyMetric(): OloPosReconciliationMetric {
  return {
    oloOrders: 0,
    posChecks: 0,
    exactMatches: 0,
    inferredMatches: 0,
    dateShiftedMatches: 0,
    ambiguousOrders: 0,
    oloOnly: 0,
    posOnly: 0,
    oloSalesCents: 0,
    posSalesCents: 0,
    differenceCents: 0,
    matchRatePct: null,
  };
}

function addMetric(
  target: OloPosReconciliationMetric,
  source: OloPosReconciliationMetric,
) {
  target.oloOrders += source.oloOrders;
  target.posChecks += source.posChecks;
  target.exactMatches += source.exactMatches;
  target.inferredMatches += source.inferredMatches;
  target.dateShiftedMatches += source.dateShiftedMatches;
  target.ambiguousOrders += source.ambiguousOrders;
  target.oloOnly += source.oloOnly;
  target.posOnly += source.posOnly;
  target.oloSalesCents += source.oloSalesCents;
  target.posSalesCents += source.posSalesCents;
  target.differenceCents += source.differenceCents;
}

function finalizeMetric<T extends OloPosReconciliationMetric>(metric: T): T {
  const matched = metric.exactMatches + metric.inferredMatches;
  const denominator = Math.max(metric.oloOrders, metric.posChecks);
  metric.matchRatePct = denominator > 0 ? (matched / denominator) * 100 : null;
  return metric;
}

function hasIssue(metric: OloPosReconciliationMetric): boolean {
  return (
    metric.ambiguousOrders > 0 ||
    metric.oloOnly > 0 ||
    metric.posOnly > 0 ||
    metric.differenceCents !== 0
  );
}

function statusForDay(
  businessDate: string,
  metric: OloPosReconciliationMetric,
  completedThroughDate: string,
): OloPosReconciliationDay["status"] {
  if (metric.oloOrders === 0 && metric.posChecks === 0) {
    return businessDate > completedThroughDate ? "pending" : "review";
  }
  if (!hasIssue(metric)) return "healthy";
  return businessDate > completedThroughDate ? "pending" : "review";
}

function liveReconciliationRows(
  rows: Record<string, string | null>[],
): LiveReconciliationRow[] {
  return rows.map((row) => {
    const oloSalesCents = integer(row.olo_sales_cents);
    const posSalesCents = integer(row.pos_sales_cents);
    return {
      businessDate: String(row.business_date ?? ""),
      storeId: String(row.store_id ?? ""),
      channel: String(row.channel ?? "unmapped"),
      oloOrders: integer(row.olo_orders),
      posChecks: integer(row.pos_checks),
      exactMatches: integer(row.exact_matches),
      inferredMatches: integer(row.inferred_matches),
      dateShiftedMatches: integer(row.date_shifted_matches),
      ambiguousOrders: integer(row.ambiguous_orders),
      oloOnly: integer(row.olo_only),
      posOnly: integer(row.pos_only),
      oloSalesCents,
      posSalesCents,
      differenceCents: posSalesCents - oloSalesCents,
      matchRatePct: null,
    };
  });
}

export function buildOloPosReconciliationResponse(
  rows: LiveReconciliationRow[],
  range: ReturnType<typeof oloPosReconciliationDateRange>,
  windowDays = DEFAULT_WINDOW_DAYS,
  now = new Date(),
): OloPosReconciliationResponse {
  const byDate = new Map<string, LiveReconciliationRow[]>();
  for (const row of rows) {
    const group = byDate.get(row.businessDate) ?? [];
    group.push(row);
    byDate.set(row.businessDate, group);
  }

  const days = dateSequence(range.startDate, range.endDate)
    .map((businessDate) => {
      const dateRows = byDate.get(businessDate) ?? [];
      const dayMetric = emptyMetric();
      const byChannel = new Map<string, LiveReconciliationRow[]>();
      for (const row of dateRows) {
        addMetric(dayMetric, row);
        const channelRows = byChannel.get(row.channel) ?? [];
        channelRows.push(row);
        byChannel.set(row.channel, channelRows);
      }

      const channels = [...byChannel.entries()]
        .map(([channel, channelRows]) => {
          const channelMetric = emptyMetric();
          const stores = channelRows
            .map((row) =>
              finalizeMetric({
                ...emptyMetric(),
                ...row,
                storeId: row.storeId,
              }),
            )
            .sort((left, right) => left.storeId.localeCompare(right.storeId));
          for (const row of channelRows) addMetric(channelMetric, row);
          return finalizeMetric({
            ...channelMetric,
            channel,
            stores,
          });
        })
        .sort((left, right) => right.oloSalesCents - left.oloSalesCents);

      finalizeMetric(dayMetric);
      return {
        ...dayMetric,
        businessDate,
        status: statusForDay(
          businessDate,
          dayMetric,
          range.completedThroughDate,
        ),
        channels,
      };
    })
    .sort((left, right) => right.businessDate.localeCompare(left.businessDate));

  const summaryMetric = emptyMetric();
  for (const day of days) addMetric(summaryMetric, day);
  finalizeMetric(summaryMetric);
  const completedIssueDates = days.filter(
    (day) => day.status === "review",
  ).length;
  const pendingDates = days.filter((day) => day.status === "pending").length;

  let status: OloPosReconciliationStatus = "healthy";
  let statusDetail = "Completed business dates reconcile with POS checks.";
  if (rows.length === 0) {
    status = "no_data";
    statusDetail = "No Olo or matching POS channel rows were found.";
  } else if (completedIssueDates > 0) {
    status = "review";
    statusDetail =
      "A completed business date has unresolved Olo/POS differences.";
  } else if (pendingDates > 0) {
    status = "pending";
    statusDetail = "Recent business dates are still receiving source updates.";
  }

  return {
    brandKey: "rusty_taco",
    pipelineKey: "olo_pos_reconciliation",
    generatedAtUtc: now.toISOString(),
    queriedAtUtc: now.toISOString(),
    status,
    statusDetail,
    range: { ...range, windowDays },
    summary: {
      ...summaryMetric,
      completedIssueDates,
      pendingDates,
    },
    definitions: {
      comparisonMode: "Live cached Athena query over existing Bronze sources",
      oloSource: "gcp_bronze.olo_orders_clean",
      posSource: "gcp_bronze.rusty_checks_plum_current_source_v2",
      exactMatch: "Olo pos_ref or order_id equals POS onlineID",
      inferredMatch:
        "Unique store, fulfillment date, channel, and comparable-sales match",
      comparableSales: "Channel-specific non-tax amount matching POS net sales",
    },
    days,
  };
}

async function loadOloPosReconciliation(input?: {
  refresh?: boolean;
  windowDays?: number;
}): Promise<OloPosReconciliationResponse> {
  const now = new Date();
  const windowDays = normalizeOloPosWindowDays(input?.windowDays);
  const range = oloPosReconciliationDateRange(now, windowDays);
  const rows = await runAthenaQuery(
    buildOloPosReconciliationQuery({
      startDate: range.startDate,
      endDate: range.endDate,
      sourceLookbackDays: SOURCE_LOOKBACK_DAYS,
    }),
    {
      timeoutMs: ATHENA_TIMEOUT_MS,
      cacheTtlSeconds: input?.refresh ? 0 : Math.ceil(CACHE_TTL_MS / 1000),
    },
  );
  return buildOloPosReconciliationResponse(
    liveReconciliationRows(rows),
    range,
    windowDays,
    now,
  );
}

export function requestOloPosReconciliation(input?: {
  refresh?: boolean;
  windowDays?: number;
}): OloPosReconciliationRequestState {
  const windowDays = normalizeOloPosWindowDays(input?.windowDays);

  if (input?.refresh) {
    cache.delete(windowDays);
    failures.delete(windowDays);
  }

  const cached = cache.get(windowDays);
  if (!input?.refresh && cached && cached.expiresAt > Date.now()) {
    return { state: "ready", value: cached.value };
  }

  const failure = failures.get(windowDays);
  if (!input?.refresh && failure) {
    if (failure.expiresAt > Date.now()) throw failure.error;
    failures.delete(windowDays);
  }

  const active = inFlight.get(windowDays);
  if (active) return { state: "loading" };

  const request = loadOloPosReconciliation({ ...input, windowDays })
    .then((value) => {
      failures.delete(windowDays);
      cache.set(windowDays, {
        expiresAt: Date.now() + CACHE_TTL_MS,
        value,
      });
      return value;
    })
    .catch((error: unknown) => {
      const normalized =
        error instanceof Error ? error : new Error(String(error));
      failures.set(windowDays, {
        expiresAt: Date.now() + FAILURE_TTL_MS,
        error: normalized,
      });
      throw normalized;
    })
    .finally(() => {
      inFlight.delete(windowDays);
    });
  inFlight.set(windowDays, request);
  void request.catch(() => undefined);
  return { state: "loading" };
}
