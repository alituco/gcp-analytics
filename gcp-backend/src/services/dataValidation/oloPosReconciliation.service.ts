import { runAthenaQuery } from "../athena/athena.service";

const TABLE = athenaTableName(
  process.env.OLO_POS_RECONCILIATION_TABLE ??
    "gcp_silver.rusty_olo_pos_store_day_channel_v1",
);
const WINDOW_DAYS = positiveInteger(
  process.env.OLO_POS_RECONCILIATION_WINDOW_DAYS,
  35,
);
const CACHE_TTL_MS = positiveInteger(
  process.env.OLO_POS_RECONCILIATION_CACHE_TTL_MS,
  15 * 60 * 1000,
);
const STALE_AFTER_HOURS = positiveInteger(
  process.env.OLO_POS_RECONCILIATION_STALE_AFTER_HOURS,
  36,
);
const ATHENA_TIMEOUT_MS = 300_000;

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
  materializedAtUtc: string | null;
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
    aggregateTable: string;
    orderTable: string;
    oloSource: string;
    posSource: string;
    exactMatch: string;
    inferredMatch: string;
    comparableSales: string;
  };
  days: OloPosReconciliationDay[];
};

type MaterializedRow = OloPosReconciliationMetric & {
  businessDate: string;
  storeId: string;
  channel: string;
  materializedAtUtc: string | null;
};

type CacheEntry = {
  expiresAt: number;
  value: OloPosReconciliationResponse;
};

let cached: CacheEntry | null = null;
let inFlight: Promise<OloPosReconciliationResponse> | null = null;

function athenaTableName(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/.test(normalized)) {
    throw new Error(`Invalid Athena table name: ${value}`);
  }
  return normalized;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function integer(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function athenaUtcTimestamp(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const timestamp = raw.match(
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)/,
  );
  const normalized = timestamp
    ? `${timestamp[1]}T${timestamp[2]}Z`
    : raw.replace(/ UTC$/i, "Z");
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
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
  windowDays = WINDOW_DAYS,
) {
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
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

function materializedRows(
  rows: Record<string, string | null>[],
): MaterializedRow[] {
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
      materializedAtUtc: athenaUtcTimestamp(row.materialized_at),
    };
  });
}

export function buildOloPosReconciliationResponse(
  rows: MaterializedRow[],
  range: ReturnType<typeof oloPosReconciliationDateRange>,
  windowDays = WINDOW_DAYS,
  now = new Date(),
): OloPosReconciliationResponse {
  const byDate = new Map<string, MaterializedRow[]>();
  for (const row of rows) {
    const group = byDate.get(row.businessDate) ?? [];
    group.push(row);
    byDate.set(row.businessDate, group);
  }

  const days = dateSequence(range.startDate, range.endDate)
    .map((businessDate) => {
      const dateRows = byDate.get(businessDate) ?? [];
      const dayMetric = emptyMetric();
      const byChannel = new Map<string, MaterializedRow[]>();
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
    statusDetail = "No materialized Olo/POS reconciliation rows were found.";
  } else if (completedIssueDates > 0) {
    status = "review";
    statusDetail =
      "A completed business date has unresolved Olo/POS differences.";
  } else if (pendingDates > 0) {
    status = "pending";
    statusDetail = "Recent business dates are still receiving source updates.";
  }

  const materializedAtUtc =
    rows
      .map((row) => row.materializedAtUtc)
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? null;
  const materializationAgeMs = materializedAtUtc
    ? now.getTime() - new Date(materializedAtUtc).getTime()
    : null;
  const materializationStale =
    materializationAgeMs !== null &&
    materializationAgeMs > STALE_AFTER_HOURS * 60 * 60 * 1000;

  if (rows.length > 0 && materializationStale) {
    status = "review";
    statusDetail = `The Silver reconciliation has not refreshed in more than ${STALE_AFTER_HOURS} hours.`;
  }

  return {
    brandKey: "rusty_taco",
    pipelineKey: "olo_pos_reconciliation",
    generatedAtUtc: now.toISOString(),
    materializedAtUtc,
    status,
    statusDetail,
    range: { ...range, windowDays },
    summary: {
      ...summaryMetric,
      completedIssueDates,
      pendingDates,
    },
    definitions: {
      aggregateTable: TABLE,
      orderTable: "gcp_silver.rusty_olo_pos_order_reconciliation_v1",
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
}): Promise<OloPosReconciliationResponse> {
  const range = oloPosReconciliationDateRange(new Date(), WINDOW_DAYS);
  const rows = await runAthenaQuery(
    `
SELECT
  CAST(business_date AS varchar) AS business_date,
  store_id,
  channel,
  olo_orders,
  pos_checks,
  exact_matches,
  inferred_matches,
  date_shifted_matches,
  ambiguous_orders,
  olo_only,
  pos_only,
  olo_sales_cents,
  pos_sales_cents,
  CAST(materialized_at AS varchar) AS materialized_at
FROM ${TABLE}
WHERE business_date BETWEEN DATE '${range.startDate}' AND DATE '${range.endDate}'
ORDER BY business_date DESC, channel, store_id
    `.trim(),
    {
      timeoutMs: ATHENA_TIMEOUT_MS,
      cacheTtlSeconds: input?.refresh ? 0 : 5 * 60,
    },
  );
  return buildOloPosReconciliationResponse(
    materializedRows(rows),
    range,
    WINDOW_DAYS,
  );
}

export async function getOloPosReconciliation(input?: {
  refresh?: boolean;
}): Promise<OloPosReconciliationResponse> {
  if (!input?.refresh && cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (inFlight) return inFlight;

  inFlight = loadOloPosReconciliation(input)
    .then((value) => {
      cached = { expiresAt: Date.now() + CACHE_TTL_MS, value };
      return value;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
