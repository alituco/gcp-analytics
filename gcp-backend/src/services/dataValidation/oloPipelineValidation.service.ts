import { runAthenaQuery } from "../athena/athena.service";

const RAW_TABLE = athenaTableName(
  process.env.OLO_VALIDATION_RAW_TABLE ?? "gcp_raw.olo_rusty_taco_orders_raw",
);
const BRONZE_DATABASE = athenaIdentifier(
  process.env.OLO_VALIDATION_BRONZE_DATABASE ?? "gcp_bronze",
);
const DEFAULT_WINDOW_DAYS = positiveInteger(
  process.env.OLO_VALIDATION_WINDOW_DAYS,
  35,
);
const CACHE_TTL_MS = positiveInteger(
  process.env.OLO_VALIDATION_CACHE_TTL_MS,
  15 * 60 * 1000,
);
const ATHENA_TIMEOUT_MS = 300_000;

export type OloPipelineStatus = "healthy" | "pending" | "review" | "no_data";

export type OloPipelineValidationDay = {
  landingDate: string;
  status: Exclude<OloPipelineStatus, "no_data">;
  rawEvents: number;
  rawOrders: number;
  supersededEvents: number;
  invalidRawEvents: number;
  bronzeOrders: number;
  missingOrders: number;
  extraBronzeOrders: number;
  lineageMismatches: number;
  missingOrderIds: string[];
  rawSubtotalCents: number;
  bronzeSubtotalCents: number;
  subtotalDifferenceCents: number;
  rawTotalCents: number;
  bronzeTotalCents: number;
  totalDifferenceCents: number;
  expectedItems: number;
  actualItems: number;
  expectedModifiers: number;
  actualModifiers: number;
  expectedPayments: number;
  actualPayments: number;
  unmappedOrders: number;
  unmappedStoreVendorPairs: string[];
  latestRawArrivalUtc: string | null;
  latestBronzeProcessedUtc: string | null;
};

export type OloPipelineValidationResponse = {
  brandKey: "rusty_taco";
  pipelineKey: "olo";
  generatedAtUtc: string;
  status: OloPipelineStatus;
  statusDetail: string;
  range: {
    startDate: string;
    endDate: string;
    completedThroughDate: string;
    windowDays: number;
  };
  freshness: {
    latestRawLandingDate: string | null;
    latestRawArrivalUtc: string | null;
    latestBronzeLandingDate: string | null;
    latestBronzeProcessedUtc: string | null;
    landingDateLagDays: number | null;
    processingLagMinutes: number | null;
  };
  summary: {
    rawEvents: number;
    rawOrders: number;
    bronzeOrders: number;
    supersededEvents: number;
    missingOrders: number;
    extraBronzeOrders: number;
    lineageMismatches: number;
    subtotalDifferenceCents: number;
    totalDifferenceCents: number;
    incompleteDates: number;
    pendingDates: number;
    unmappedOrders: number;
  };
  definitions: {
    raw: string;
    bronzeOrders: string;
    bronzeItems: string;
    bronzeModifiers: string;
    bronzePayments: string;
    comparison: string;
  };
  days: OloPipelineValidationDay[];
};

type OloAthenaDay = Omit<OloPipelineValidationDay, "status">;

type CacheEntry = {
  expiresAt: number;
  value: OloPipelineValidationResponse;
};

let cached: CacheEntry | null = null;
let inFlight: Promise<OloPipelineValidationResponse> | null = null;

function athenaIdentifier(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!/^[a-z_][a-z0-9_]*$/.test(normalized)) {
    throw new Error(`Invalid Athena identifier: ${value}`);
  }
  return normalized;
}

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

function stringList(value: unknown): string[] {
  return String(value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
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
  return Number.isNaN(parsed.getTime()) ? raw : parsed.toISOString();
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function oloValidationDateRange(now = new Date(), windowDays = 35) {
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - Math.max(1, windowDays) + 1);
  const completedThrough = new Date(end);
  completedThrough.setUTCDate(completedThrough.getUTCDate() - 1);
  return {
    startDate: isoDate(start),
    endDate: isoDate(end),
    completedThroughDate: isoDate(completedThrough),
  };
}

function table(name: string): string {
  return `${BRONZE_DATABASE}.${name}`;
}

export function buildOloValidationSql(startDate: string, endDate: string) {
  return `
WITH raw_events AS (
  SELECT
    CAST(r.orderid AS varchar) AS order_id,
    CAST(r.landing_date AS date) AS landing_dt,
    "$file_modified_time" AS raw_arrived_at,
    "$path" AS source_file_path,
    r.*
  FROM ${RAW_TABLE} r
  WHERE r.landing_date BETWEEN '${startDate}' AND '${endDate}'
),
raw_daily AS (
  SELECT
    CAST(r.landing_date AS date) AS landing_date,
    count(*) AS raw_events,
    count(DISTINCT CAST(r.orderid AS varchar)) AS raw_orders,
    count_if(r.orderid IS NULL) AS invalid_raw_events,
    max("$file_modified_time") AS latest_raw_arrival
  FROM ${RAW_TABLE} r
  WHERE r.landing_date BETWEEN '${startDate}' AND '${endDate}'
  GROUP BY 1
),
raw_order_days AS (
  SELECT DISTINCT landing_dt AS landing_date, order_id
  FROM raw_events
  WHERE order_id IS NOT NULL
),
raw_item_counts AS (
  SELECT
    r.source_file_path,
    r.order_id,
    count(*) AS expected_items,
    sum(coalesce(cardinality(item.modifiers), 0)) AS expected_modifiers
  FROM raw_events r
  CROSS JOIN UNNEST(r.items) AS u(item)
  GROUP BY 1, 2
),
bronze_orders AS (
  SELECT *
  FROM ${table("olo_orders_clean")}
  WHERE landing_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
),
all_bronze_order_ids AS (
  SELECT DISTINCT order_id
  FROM ${table("olo_orders_clean")}
),
bronze_item_counts AS (
  SELECT
    order_id,
    count(*) AS actual_items,
    min(source_file_path) AS min_source_file_path,
    max(source_file_path) AS max_source_file_path
  FROM ${table("olo_order_items")}
  WHERE landing_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
  GROUP BY order_id
),
bronze_modifier_counts AS (
  SELECT
    order_id,
    count(*) AS actual_modifiers,
    min(source_file_path) AS min_source_file_path,
    max(source_file_path) AS max_source_file_path
  FROM ${table("olo_order_modifiers")}
  WHERE landing_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
  GROUP BY order_id
),
bronze_payment_counts AS (
  SELECT
    order_id,
    count(*) AS actual_payments,
    min(source_file_path) AS min_source_file_path,
    max(source_file_path) AS max_source_file_path
  FROM ${table("olo_payments")}
  WHERE landing_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
  GROUP BY order_id
),
raw_presence AS (
  SELECT
    r.landing_date,
    count_if(b.order_id IS NULL) AS missing_orders,
    array_join(
      slice(
        array_agg(r.order_id ORDER BY r.order_id)
          FILTER (WHERE b.order_id IS NULL),
        1,
        20
      ),
      ','
    ) AS missing_order_ids
  FROM raw_order_days r
  LEFT JOIN all_bronze_order_ids b ON b.order_id = r.order_id
  GROUP BY 1
),
bronze_comparison AS (
  SELECT
    b.landing_date,
    count(*) AS bronze_orders,
    count_if(raw_by_id.order_id IS NULL) AS extra_bronze_orders,
    count_if(
      raw_source.order_id IS NULL
      OR (
        coalesce(items.actual_items, 0) > 0
        AND (
          items.min_source_file_path <> b.source_file_path
          OR items.max_source_file_path <> b.source_file_path
        )
      )
      OR (
        coalesce(modifiers.actual_modifiers, 0) > 0
        AND (
          modifiers.min_source_file_path <> b.source_file_path
          OR modifiers.max_source_file_path <> b.source_file_path
        )
      )
      OR (
        coalesce(payments.actual_payments, 0) > 0
        AND (
          payments.min_source_file_path <> b.source_file_path
          OR payments.max_source_file_path <> b.source_file_path
        )
      )
    ) AS lineage_mismatches,
    CAST(round(coalesce(sum(raw_source.totals.subtotal), 0) * 100) AS bigint) AS raw_subtotal_cents,
    CAST(round(coalesce(sum(b.subtotal), 0) * 100) AS bigint) AS bronze_subtotal_cents,
    CAST(round(coalesce(sum(raw_source.totals.total), 0) * 100) AS bigint) AS raw_total_cents,
    CAST(round(coalesce(sum(b.total), 0) * 100) AS bigint) AS bronze_total_cents,
    sum(coalesce(raw_items.expected_items, 0)) AS expected_items,
    sum(coalesce(items.actual_items, 0)) AS actual_items,
    sum(coalesce(raw_items.expected_modifiers, 0)) AS expected_modifiers,
    sum(coalesce(modifiers.actual_modifiers, 0)) AS actual_modifiers,
    sum(coalesce(cardinality(raw_source.payments), 0)) AS expected_payments,
    sum(coalesce(payments.actual_payments, 0)) AS actual_payments,
    count_if(
      b.store_number IS NULL
      OR b.vendor_id IS NULL
      OR m.store_vendor_key IS NULL
    ) AS unmapped_orders,
    array_join(
      slice(
        array_distinct(
          array_agg(
            coalesce(b.store_number, 'null') || ':' || coalesce(b.vendor_id, 'null')
          ) FILTER (
            WHERE b.store_number IS NULL
              OR b.vendor_id IS NULL
              OR m.store_vendor_key IS NULL
          )
        ),
        1,
        20
      ),
      ','
    ) AS unmapped_store_vendor_pairs,
    max(b.ingested_at) AS latest_bronze_processed
  FROM bronze_orders b
  LEFT JOIN raw_events raw_source
    ON raw_source.order_id = b.order_id
   AND raw_source.source_file_path = b.source_file_path
  LEFT JOIN (SELECT DISTINCT order_id FROM raw_events) raw_by_id
    ON raw_by_id.order_id = b.order_id
  LEFT JOIN raw_item_counts raw_items
    ON raw_items.order_id = b.order_id
   AND raw_items.source_file_path = b.source_file_path
  LEFT JOIN bronze_item_counts items ON items.order_id = b.order_id
  LEFT JOIN bronze_modifier_counts modifiers ON modifiers.order_id = b.order_id
  LEFT JOIN bronze_payment_counts payments ON payments.order_id = b.order_id
  LEFT JOIN ${table("olo_store_vendor_map")} m
    ON m.store_number = b.store_number
   AND m.vendor_id = b.vendor_id
  GROUP BY 1
),
all_dates AS (
  SELECT landing_date FROM raw_daily
  UNION
  SELECT landing_date FROM bronze_comparison
)
SELECT
  CAST(d.landing_date AS varchar) AS landing_date,
  coalesce(rd.raw_events, 0) AS raw_events,
  coalesce(rd.raw_orders, 0) AS raw_orders,
  greatest(coalesce(rd.raw_events, 0) - coalesce(rd.raw_orders, 0), 0) AS superseded_events,
  coalesce(rd.invalid_raw_events, 0) AS invalid_raw_events,
  coalesce(bc.bronze_orders, 0) AS bronze_orders,
  coalesce(rp.missing_orders, 0) AS missing_orders,
  coalesce(bc.extra_bronze_orders, 0) AS extra_bronze_orders,
  coalesce(bc.lineage_mismatches, 0) AS lineage_mismatches,
  coalesce(rp.missing_order_ids, '') AS missing_order_ids,
  coalesce(bc.raw_subtotal_cents, 0) AS raw_subtotal_cents,
  coalesce(bc.bronze_subtotal_cents, 0) AS bronze_subtotal_cents,
  coalesce(bc.bronze_subtotal_cents, 0) - coalesce(bc.raw_subtotal_cents, 0) AS subtotal_difference_cents,
  coalesce(bc.raw_total_cents, 0) AS raw_total_cents,
  coalesce(bc.bronze_total_cents, 0) AS bronze_total_cents,
  coalesce(bc.bronze_total_cents, 0) - coalesce(bc.raw_total_cents, 0) AS total_difference_cents,
  coalesce(bc.expected_items, 0) AS expected_items,
  coalesce(bc.actual_items, 0) AS actual_items,
  coalesce(bc.expected_modifiers, 0) AS expected_modifiers,
  coalesce(bc.actual_modifiers, 0) AS actual_modifiers,
  coalesce(bc.expected_payments, 0) AS expected_payments,
  coalesce(bc.actual_payments, 0) AS actual_payments,
  coalesce(bc.unmapped_orders, 0) AS unmapped_orders,
  coalesce(bc.unmapped_store_vendor_pairs, '') AS unmapped_store_vendor_pairs,
  CAST(rd.latest_raw_arrival AS varchar) AS latest_raw_arrival,
  CAST(bc.latest_bronze_processed AS varchar) AS latest_bronze_processed
FROM all_dates d
LEFT JOIN raw_daily rd ON rd.landing_date = d.landing_date
LEFT JOIN raw_presence rp ON rp.landing_date = d.landing_date
LEFT JOIN bronze_comparison bc ON bc.landing_date = d.landing_date
ORDER BY d.landing_date DESC
  `.trim();
}

function hasMismatch(day: OloAthenaDay): boolean {
  return (
    day.invalidRawEvents > 0 ||
    day.missingOrders > 0 ||
    day.extraBronzeOrders > 0 ||
    day.lineageMismatches > 0 ||
    day.subtotalDifferenceCents !== 0 ||
    day.totalDifferenceCents !== 0 ||
    day.expectedItems !== day.actualItems ||
    day.expectedModifiers !== day.actualModifiers ||
    day.expectedPayments !== day.actualPayments ||
    day.unmappedOrders > 0
  );
}

function statusForDay(
  day: OloAthenaDay,
  pendingStartDate: string,
): OloPipelineValidationDay["status"] {
  if (!hasMismatch(day)) return "healthy";
  return day.landingDate >= pendingStartDate ? "pending" : "review";
}

function dateDifferenceDays(
  later: string | null,
  earlier: string | null,
): number | null {
  if (!later || !earlier) return null;
  const laterDate = new Date(`${later}T00:00:00Z`);
  const earlierDate = new Date(`${earlier}T00:00:00Z`);
  return Math.round((laterDate.getTime() - earlierDate.getTime()) / 86_400_000);
}

function timestampDifferenceMinutes(
  later: string | null,
  earlier: string | null,
): number | null {
  if (!later || !earlier) return null;
  const difference = new Date(later).getTime() - new Date(earlier).getTime();
  return Number.isFinite(difference)
    ? Math.max(0, Math.round(difference / 60_000))
    : null;
}

export function buildOloPipelineValidationResponse(
  rows: OloAthenaDay[],
  range: ReturnType<typeof oloValidationDateRange>,
  windowDays = DEFAULT_WINDOW_DAYS,
): OloPipelineValidationResponse {
  const days = rows
    .map((row) => ({
      ...row,
      status: statusForDay(row, range.completedThroughDate),
    }))
    .sort((left, right) => right.landingDate.localeCompare(left.landingDate));
  const completedDays = days.filter(
    (day) => day.landingDate <= range.completedThroughDate,
  );
  const incompleteDates = completedDays.filter(
    (day) => day.status === "review",
  ).length;
  const pendingDates = days.filter((day) => day.status === "pending").length;
  const latestRawDay = days.find((day) => day.rawEvents > 0) ?? null;
  const latestBronzeDay = days.find((day) => day.bronzeOrders > 0) ?? null;
  const latestRawLandingDate = latestRawDay?.landingDate ?? null;
  const latestBronzeLandingDate = latestBronzeDay?.landingDate ?? null;
  const latestRawArrivalUtc = latestRawDay?.latestRawArrivalUtc ?? null;
  const latestBronzeProcessedUtc =
    latestBronzeDay?.latestBronzeProcessedUtc ?? null;

  let status: OloPipelineStatus = "healthy";
  let statusDetail = "Completed landing dates reconcile with Bronze.";
  if (days.length === 0 || !latestRawDay) {
    status = "no_data";
    statusDetail = "No Olo Raw events were found in the validation window.";
  } else if (incompleteDates > 0) {
    status = "review";
    statusDetail =
      "A completed landing date has unresolved pipeline differences.";
  } else if (pendingDates > 0) {
    status = "pending";
    statusDetail =
      "Recent Raw arrivals are waiting for the next Bronze refresh.";
  }

  const sum = (selector: (day: OloPipelineValidationDay) => number) =>
    days.reduce((total, day) => total + selector(day), 0);

  return {
    brandKey: "rusty_taco",
    pipelineKey: "olo",
    generatedAtUtc: new Date().toISOString(),
    status,
    statusDetail,
    range: { ...range, windowDays },
    freshness: {
      latestRawLandingDate,
      latestRawArrivalUtc,
      latestBronzeLandingDate,
      latestBronzeProcessedUtc,
      landingDateLagDays: dateDifferenceDays(
        latestRawLandingDate,
        latestBronzeLandingDate,
      ),
      processingLagMinutes: timestampDifferenceMinutes(
        latestRawArrivalUtc,
        latestBronzeProcessedUtc,
      ),
    },
    summary: {
      rawEvents: sum((day) => day.rawEvents),
      rawOrders: sum((day) => day.rawOrders),
      bronzeOrders: sum((day) => day.bronzeOrders),
      supersededEvents: sum((day) => day.supersededEvents),
      missingOrders: sum((day) => day.missingOrders),
      extraBronzeOrders: sum((day) => day.extraBronzeOrders),
      lineageMismatches: sum((day) => day.lineageMismatches),
      subtotalDifferenceCents: sum((day) => day.subtotalDifferenceCents),
      totalDifferenceCents: sum((day) => day.totalDifferenceCents),
      incompleteDates,
      pendingDates,
      unmappedOrders: sum((day) => day.unmappedOrders),
    },
    definitions: {
      raw: RAW_TABLE,
      bronzeOrders: table("olo_orders_clean"),
      bronzeItems: table("olo_order_items"),
      bronzeModifiers: table("olo_order_modifiers"),
      bronzePayments: table("olo_payments"),
      comparison:
        "Latest Raw event per Olo order compared with source-faithful Bronze entities by landing date",
    },
    days,
  };
}

function mapAthenaRows(rows: Record<string, string | null>[]): OloAthenaDay[] {
  return rows.map((row) => ({
    landingDate: String(row.landing_date ?? ""),
    rawEvents: integer(row.raw_events),
    rawOrders: integer(row.raw_orders),
    supersededEvents: integer(row.superseded_events),
    invalidRawEvents: integer(row.invalid_raw_events),
    bronzeOrders: integer(row.bronze_orders),
    missingOrders: integer(row.missing_orders),
    extraBronzeOrders: integer(row.extra_bronze_orders),
    lineageMismatches: integer(row.lineage_mismatches),
    missingOrderIds: stringList(row.missing_order_ids),
    rawSubtotalCents: integer(row.raw_subtotal_cents),
    bronzeSubtotalCents: integer(row.bronze_subtotal_cents),
    subtotalDifferenceCents: integer(row.subtotal_difference_cents),
    rawTotalCents: integer(row.raw_total_cents),
    bronzeTotalCents: integer(row.bronze_total_cents),
    totalDifferenceCents: integer(row.total_difference_cents),
    expectedItems: integer(row.expected_items),
    actualItems: integer(row.actual_items),
    expectedModifiers: integer(row.expected_modifiers),
    actualModifiers: integer(row.actual_modifiers),
    expectedPayments: integer(row.expected_payments),
    actualPayments: integer(row.actual_payments),
    unmappedOrders: integer(row.unmapped_orders),
    unmappedStoreVendorPairs: stringList(row.unmapped_store_vendor_pairs),
    latestRawArrivalUtc: athenaUtcTimestamp(row.latest_raw_arrival),
    latestBronzeProcessedUtc: athenaUtcTimestamp(row.latest_bronze_processed),
  }));
}

async function loadOloPipelineValidation(input?: {
  refresh?: boolean;
}): Promise<OloPipelineValidationResponse> {
  const range = oloValidationDateRange(new Date(), DEFAULT_WINDOW_DAYS);
  const rows = await runAthenaQuery(
    buildOloValidationSql(range.startDate, range.endDate),
    {
      timeoutMs: ATHENA_TIMEOUT_MS,
      cacheTtlSeconds: input?.refresh ? 0 : 5 * 60,
    },
  );
  return buildOloPipelineValidationResponse(
    mapAthenaRows(rows),
    range,
    DEFAULT_WINDOW_DAYS,
  );
}

export async function getOloPipelineValidation(input?: {
  refresh?: boolean;
}): Promise<OloPipelineValidationResponse> {
  if (!input?.refresh && cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (inFlight) return inFlight;

  inFlight = loadOloPipelineValidation(input)
    .then((value) => {
      cached = {
        expiresAt: Date.now() + CACHE_TTL_MS,
        value,
      };
      return value;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
