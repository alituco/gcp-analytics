import { accessFetch } from "@/src/lib/access/client";
import { apiGet, ApiError, withBase } from "@/src/lib/api/client";

import type {
  HotColdAggregate,
  HotColdAnalysisResponse,
  HotColdDataStatus,
  HotColdItem,
  HotColdMetric,
  HotColdPeriod,
  HotColdRefreshResult,
  HotColdRefreshRun,
  HotColdStore,
  HotColdStoreOption,
  HotColdWeek,
  UnclassifiedItem,
} from "./types";

type RecordValue = Record<string, unknown>;

const object = (value: unknown): RecordValue =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : {};

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const text = (...values: unknown[]): string => {
  const value = values.find(
    (candidate) => typeof candidate === "string" && candidate.trim(),
  );
  return typeof value === "string" ? value : "";
};

const number = (...values: unknown[]): number => {
  const value = values.find((candidate) => {
    if (typeof candidate === "number") return Number.isFinite(candidate);
    if (typeof candidate !== "string" || candidate.trim() === "") return false;
    return Number.isFinite(Number(candidate));
  });
  return value === undefined ? 0 : Number(value);
};

const optionalNumber = (...values: unknown[]): number | undefined => {
  const value = values.find((candidate) => {
    if (typeof candidate === "number") return Number.isFinite(candidate);
    if (typeof candidate !== "string" || candidate.trim() === "") return false;
    return Number.isFinite(Number(candidate));
  });
  return value === undefined ? undefined : Number(value);
};

function metric(
  source: RecordValue,
  key: "hot" | "cold" | "unclassified",
): HotColdMetric {
  const nested = object(source[key]);
  const prefix = key === "unclassified" ? ["unclassified", "unknown"] : [key];
  const quantityKeys = prefix.flatMap((name) => [
    source[`${name}Quantity`],
    source[`${name}_quantity`],
    source[`${name}Qty`],
    source[`${name}_qty`],
    source[`${name}Drinks`],
    source[`${name}_drinks`],
    source[`${name}DrinksSold`],
    source[`${name}_drinks_sold`],
  ]);
  const salesKeys = prefix.flatMap((name) => [
    source[`${name}NetSales`],
    source[`${name}_net_sales`],
    source[`${name}Sales`],
    source[`${name}_sales`],
  ]);
  return {
    quantity: number(
      nested.quantity,
      nested.drinksSold,
      nested.drinks_sold,
      ...quantityKeys,
    ),
    netSales: number(
      nested.netSales,
      nested.net_sales,
      nested.sales,
      ...salesKeys,
    ),
  };
}

function aggregate(value: unknown): HotColdAggregate {
  const source = object(value);
  const classifiedLineCount = number(
    source.classifiedLineCount,
    source.classified_line_count,
  );
  const unclassifiedLineCount = number(
    source.unclassifiedLineCount,
    source.unclassified_line_count,
  );
  const totalLineCount = classifiedLineCount + unclassifiedLineCount;
  const suppliedCoverage = optionalNumber(
    source.mappingCoveragePercent,
    source.mapping_coverage_percent,
  );
  return {
    hot: metric(source, "hot"),
    cold: metric(source, "cold"),
    unclassified: metric(source, "unclassified"),
    classifiedLineCount,
    unclassifiedLineCount,
    mappingCoveragePercent:
      suppliedCoverage ??
      (totalLineCount > 0 ? (classifiedLineCount / totalLineCount) * 100 : 0),
  };
}

function week(value: unknown): HotColdWeek | null {
  const source = object(value);
  const weekStart = text(source.weekStart, source.week_start, source.week);
  const weekEnd = text(source.weekEnd, source.week_end, source.through);
  if (!weekStart || !weekEnd) return null;
  const totals = aggregate(source.totals ?? source.summary ?? source);
  return {
    ...totals,
    weekStart,
    weekEnd,
    dataThrough: text(source.dataThrough, source.data_through) || weekEnd,
    isPartial: source.isPartial === true || source.is_partial === true,
    periodLabel: text(source.periodLabel, source.period_label) || null,
    weekNumber: number(source.weekNumber, source.week_number) || null,
  };
}

function period(value: unknown, index: number): HotColdPeriod {
  const source = object(value);
  const periodNumber =
    number(source.periodNumber, source.period_number) || index + 1;
  const fiscalYear = number(source.fiscalYear, source.fiscal_year);
  const startDate = text(source.startDate, source.start_date);
  const endDate = text(source.endDate, source.end_date);
  return {
    ...aggregate(source.totals ?? source.summary ?? source),
    periodKey:
      text(source.periodKey, source.period_key, source.month, source.label) ||
      String(index + 1),
    label:
      text(source.label, source.periodLabel, source.period_label) ||
      `P${periodNumber}`,
    fiscalYear,
    periodNumber,
    quarterNumber: number(source.quarterNumber, source.quarter_number),
    startDate,
    endDate,
    dataStartDate:
      text(source.dataStartDate, source.data_start_date) || startDate,
    dataThrough: text(source.dataThrough, source.data_through) || endDate,
    isComplete: source.isComplete === true || source.is_complete === true,
  };
}

function item(value: unknown): HotColdItem | null {
  const source = object(value);
  const itemName = text(
    source.itemName,
    source.item_name,
    source.buttonName,
    source.button_name,
  );
  const itemId = text(source.itemId, source.item_id);
  if (!itemName && !itemId) return null;
  return {
    ...aggregate(source.totals ?? source.summary ?? source),
    itemId,
    itemName: itemName || `Item ${itemId}`,
  };
}

function store(value: unknown): HotColdStore | null {
  const source = object(value);
  const storeId = text(
    source.storeId,
    source.store_id,
    source.storeKey,
    source.store_key,
  );
  if (!storeId) return null;
  return {
    ...aggregate(source.totals ?? source.summary ?? source),
    storeId,
    storeName:
      text(
        source.storeName,
        source.store_name,
        source.displayName,
        source.display_name,
      ) || `Store #${storeId}`,
  };
}

function storeOption(value: unknown): HotColdStoreOption | null {
  const source = object(value);
  const storeId = text(
    source.storeId,
    source.store_id,
    source.storeKey,
    source.store_key,
    source.id,
  );
  if (!storeId) return null;
  return {
    storeId,
    storeName:
      text(
        source.storeName,
        source.store_name,
        source.displayName,
        source.display_name,
        source.name,
      ) || `Store #${storeId}`,
  };
}

function unclassifiedItem(value: unknown): UnclassifiedItem | null {
  const source = object(value);
  const parsed = item(source);
  if (!parsed) return null;
  return {
    itemId: parsed.itemId,
    itemName: parsed.itemName,
    quantity: number(
      source.quantity,
      source.drinksSold,
      source.drinks_sold,
      parsed.unclassified.quantity,
    ),
    netSales: number(
      source.netSales,
      source.net_sales,
      parsed.unclassified.netSales,
    ),
  };
}

export function normalizeHotColdResponse(
  payload: unknown,
): HotColdAnalysisResponse {
  const root = object(payload);
  const selection = object(root.selection);
  const selectedSource = object(root.selectedWeek ?? root.selected_week);
  const current = week(
    Object.keys(selectedSource).length
      ? {
          ...object(root.totals ?? root.summary),
          ...selectedSource,
        }
      : (root.summary ?? root.totals),
  );
  const selectedWeek =
    current ??
    week({
      ...object(root.summary ?? root.totals),
      weekStart:
        selection.weekStart ??
        selection.week_start ??
        root.weekStart ??
        root.week_start,
      weekEnd:
        selection.weekEnd ??
        selection.week_end ??
        root.weekEnd ??
        root.week_end,
    });
  const availableWeeks = list(
    root.availableWeeks ?? root.available_weeks ?? root.weeks,
  )
    .map(week)
    .filter((value): value is HotColdWeek => value !== null);
  const stores = list(
    root.stores ?? root.availableStores ?? root.available_stores,
  )
    .map(storeOption)
    .filter((value): value is HotColdStoreOption => value !== null);
  const items = list(root.items ?? root.itemBreakdown ?? root.item_breakdown)
    .map(item)
    .filter((value): value is HotColdItem => value !== null);
  const storeBreakdown = list(root.storeBreakdown ?? root.store_breakdown)
    .map(store)
    .filter((value): value is HotColdStore => value !== null);
  const unclassifiedItems = list(
    root.unclassifiedItems ?? root.unclassified_items,
  )
    .map(unclassifiedItem)
    .filter((value): value is UnclassifiedItem => value !== null);
  const availablePeriods = list(
    root.availablePeriods ?? root.available_periods,
  ).map(period);
  const selectedPeriodSource = root.selectedPeriod ?? root.selected_period;
  const priorPeriodSource = root.priorPeriod ?? root.prior_period;

  return {
    ...(object(root.accessCoverage).policy === "complete_store_weeks"
      ? {
          accessCoverage: {
            policy: "complete_store_weeks" as const,
            partialWeeksWithheld:
              object(root.accessCoverage).partialWeeksWithheld === true,
          },
        }
      : {}),
    generatedAt: text(root.generatedAt, root.generated_at) || null,
    sourceThrough: text(root.sourceThrough, root.source_through) || null,
    latestCompletedWeek:
      text(root.latestCompletedWeek, root.latest_completed_week) || null,
    selectedWeek,
    priorWeek: week(root.priorWeek ?? root.prior_week),
    availableWeeks,
    weeklyTrend: list(root.weeklyTrend ?? root.weekly_trend)
      .map(week)
      .filter((value): value is HotColdWeek => value !== null),
    selectedPeriod: selectedPeriodSource
      ? period(selectedPeriodSource, 0)
      : null,
    priorPeriod: priorPeriodSource ? period(priorPeriodSource, 0) : null,
    availablePeriods,
    periods: list(root.periods ?? root.months).map(period),
    items,
    storeBreakdown,
    stores,
    unclassifiedItems,
  };
}

export async function fetchHotColdAnalysis(params: {
  signal?: AbortSignal;
  weeks?: number;
  view?: "week" | "period";
  weekStart?: string | null;
  periodStart?: string | null;
  storeId?: string | null;
}): Promise<HotColdAnalysisResponse> {
  const query = new URLSearchParams({ weeks: String(params.weeks ?? 12) });
  if (params.view) query.set("view", params.view);
  if (params.weekStart) query.set("weekStart", params.weekStart);
  if (params.periodStart) query.set("periodStart", params.periodStart);
  if (params.storeId) query.set("storeId", params.storeId);
  try {
    const response = await apiGet<unknown>(
      `/api/dunn/hot-cold-analysis?${query.toString()}`,
      { signal: params.signal },
    );
    return normalizeHotColdResponse(response);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403 && error.bodyText) {
      let details: RecordValue = {};
      try {
        details = object(JSON.parse(error.bodyText));
      } catch {
        /* Do not display raw server content. */
      }
      if (details.error === "scope_unavailable")
        throw new Error(
          "This selection includes weeks outside your ownership period. Hot/Cold is available only for complete weeks you can access. Choose an earlier week or a different store.",
        );
    }
    throw error;
  }
}

function nullableText(...values: unknown[]): string | null {
  return text(...values) || null;
}

function refreshRun(value: unknown): HotColdRefreshRun | null {
  const source = object(value);
  const id = number(source.id);
  const weekStart = text(source.weekStart, source.week_start);
  const weekEnd = text(source.weekEnd, source.week_end);
  const triggerType = text(source.triggerType, source.trigger_type);
  const status = text(source.status);
  if (
    !id ||
    !weekStart ||
    !weekEnd ||
    !["scheduled", "manual", "backfill"].includes(triggerType) ||
    !["running", "succeeded", "failed"].includes(status)
  ) {
    return null;
  }
  const nullableCount = (...values: unknown[]): number | null => {
    const parsed = optionalNumber(...values);
    return parsed === undefined ? null : parsed;
  };
  return {
    id,
    weekStart,
    weekEnd,
    triggerType: triggerType as HotColdRefreshRun["triggerType"],
    status: status as HotColdRefreshRun["status"],
    sourceDayCount: nullableCount(
      source.sourceDayCount,
      source.source_day_count,
    ),
    sourceRowCount: nullableCount(
      source.sourceRowCount,
      source.source_row_count,
    ),
    classifiedRowCount: nullableCount(
      source.classifiedRowCount,
      source.classified_row_count,
    ),
    unclassifiedRowCount: nullableCount(
      source.unclassifiedRowCount,
      source.unclassified_row_count,
    ),
    sourceMaxIngestedAt: nullableText(
      source.sourceMaxIngestedAt,
      source.source_max_ingested_at,
    ),
    requestedByUserId: nullableCount(
      source.requestedByUserId,
      source.requested_by_user_id,
    ),
    errorCode: nullableText(source.errorCode, source.error_code),
    errorDetail: nullableText(source.errorDetail, source.error_detail),
    startedAt: text(source.startedAt, source.started_at),
    finishedAt: nullableText(source.finishedAt, source.finished_at),
    publishedAt: nullableText(source.publishedAt, source.published_at),
  };
}

export function normalizeHotColdDataStatus(
  payload: unknown,
): HotColdDataStatus {
  const root = object(payload);
  const latest = object(root.latestPublication ?? root.latest_publication);
  const schedule = object(root.schedule);
  const latestWeekStart = text(latest.weekStart, latest.week_start);
  const latestWeekEnd = text(latest.weekEnd, latest.week_end);
  const latestPublishedAt = text(latest.publishedAt, latest.published_at);
  return {
    latestPublication:
      latestWeekStart && latestWeekEnd && latestPublishedAt
        ? {
            weekStart: latestWeekStart,
            weekEnd: latestWeekEnd,
            publishedAt: latestPublishedAt,
            dataThrough:
              text(latest.dataThrough, latest.data_through) || latestWeekEnd,
            isPartial: latest.isPartial === true || latest.is_partial === true,
          }
        : null,
    refreshableWeeks: list(root.refreshableWeeks ?? root.refreshable_weeks)
      .map((value) => {
        const week = object(value);
        return {
          weekStart: text(week.weekStart, week.week_start),
          weekEnd: text(week.weekEnd, week.week_end),
          fiscalYear: number(week.fiscalYear, week.fiscal_year),
          periodNumber: number(week.periodNumber, week.period_number),
          weekNumber: number(week.weekNumber, week.week_number),
        };
      })
      .filter(
        (week) =>
          Boolean(week.weekStart && week.weekEnd) &&
          week.fiscalYear > 0 &&
          week.periodNumber > 0 &&
          week.weekNumber > 0,
      ),
    recentRuns: list(root.recentRuns ?? root.recent_runs)
      .map(refreshRun)
      .filter((value): value is HotColdRefreshRun => value !== null),
    schedule: {
      weekday: text(schedule.weekday) || "Daily",
      time: text(schedule.time) || "06:00",
      timezone: text(schedule.timezone) || "America/Chicago",
    },
  };
}

export async function fetchHotColdDataStatus(): Promise<HotColdDataStatus> {
  return normalizeHotColdDataStatus(
    await apiGet<unknown>("/api/dunn/hot-cold-analysis/status"),
  );
}

export async function refreshHotColdWeek(
  weekStart: string,
): Promise<HotColdRefreshResult> {
  const path = "/api/dunn/hot-cold-analysis/refresh";
  const response = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ weekStart }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    let detail = body;
    try {
      const parsed = object(JSON.parse(body));
      detail = text(parsed.detail, parsed.error) || body;
    } catch {
      // Keep a non-JSON response as-is.
    }
    throw new Error(detail || `Refresh failed (${response.status})`);
  }
  const payload = object(await response.json());
  return {
    runId: number(payload.runId, payload.run_id),
    weekStart: text(payload.weekStart, payload.week_start),
    rowCount: number(payload.rowCount, payload.row_count),
  };
}
