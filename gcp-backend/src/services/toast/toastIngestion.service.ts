import { createHash } from "node:crypto";

import {
  insertToastIngestionResponse,
  replaceToastDailyStoreBreakdownMetrics,
  replaceToastHourlyStoreMetrics,
  type DbToastStoreRoute,
  upsertToastDailyStoreMetrics,
} from "../../repositories/toastIngestion.repo";
import {
  type DbPlumIngestionRunFailedRow,
  type DbPlumIngestionRunUpsertedRow,
  upsertPlumDailyStoreSales,
} from "../../repositories/plumIngestion.repo";
import {
  runToastDailyMetrics,
  ToastHostError,
  type ToastMetricsHostResult,
} from "./toastMetricsProxy.service";
import type { PlumHostQueuePriority } from "../plum/plumHostQueue.service";

const BRAND_KEY = "rusty_taco";

export type ToastStoreDateRoute = {
  businessDate: string;
  route: DbToastStoreRoute;
};

export type ToastBatchIngestionResult = {
  rowsAttempted: number;
  rowsStaged: number;
  rowsFinalized: number;
  rowsFailed: number;
  issues: string[];
  failedRows: DbPlumIngestionRunFailedRow[];
  upsertedRows: DbPlumIngestionRunUpsertedRow[];
};

type ParsedToastMetrics = {
  businessDate: string;
  transCount: number | null;
  netSales: string | null;
  grossSales: string | null;
  tax: string | null;
  discountAmount: string | null;
  guestCount: number | null;
  itemCount: string | null;
  refundAmount: string | null;
  tipAmount: string | null;
  noData: boolean;
  completeForDailySales: boolean;
  missingMetrics: string[];
  hourly: Array<{
    hourIndex: number;
    transCount: number | null;
    netSales: string | null;
    grossSales: string | null;
    tax: string | null;
    guestCount: number | null;
  }>;
  breakdowns: Array<{
    sectionKey: string;
    rowIndex: number;
    dimensionKey: string;
    dimensionName: string | null;
    orderCount: number | null;
    paymentCount: number | null;
    guestCount: number | null;
    itemCount: string | null;
    grossSales: string | null;
    netSales: string | null;
    taxAmount: string | null;
    discountAmount: string | null;
    refundAmount: string | null;
    tipAmount: string | null;
    totalAmount: string | null;
    rawMetrics: Record<string, unknown>;
  }>;
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function nullableMoney(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue.toFixed(2) : null;
}

function nullableDecimal(value: unknown, scale = 2): string | null {
  if (value === undefined || value === null || value === "") return null;
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue.toFixed(scale) : null;
}

function nullableCount(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const numberValue = Number(value);
  return Number.isFinite(numberValue) && numberValue >= 0
    ? Math.round(numberValue)
    : null;
}

function firstRow(value: unknown): Record<string, unknown> {
  return Array.isArray(value) ? record(value[0]) : {};
}

function firstValue(row: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== null) return row[name];
  }
  return null;
}

function snakeCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

function dimensionName(row: Record<string, unknown>): string | null {
  const value = firstValue(row, [
    "diningOptionName",
    "revenueCenterName",
    "rvncntrName",
    "serviceName",
    "salesCategoryName",
    "serviceChargeName",
    "deferredName",
    "discountName",
    "paymentType",
    "taxrate_name",
    "serviceMode",
    "rowName",
    "unpaidOrdersName",
    "dayOfWeek",
    "hourOfDay",
    "yyyymmdd",
  ]);
  const text = String(value ?? "").trim();
  return text || null;
}

function parseReportBreakdowns(
  responseBody: Record<string, unknown>,
): ParsedToastMetrics["breakdowns"] {
  const rows: ParsedToastMetrics["breakdowns"] = [];
  for (const [rawSectionKey, rawSection] of Object.entries(responseBody)) {
    if (rawSectionKey === "localizations" || !Array.isArray(rawSection)) {
      continue;
    }
    const sectionKey = snakeCase(rawSectionKey);
    rawSection.forEach((raw, rowIndex) => {
      const metrics = record(raw);
      if (Object.keys(metrics).length === 0) return;
      const name = dimensionName(metrics);
      rows.push({
        sectionKey,
        rowIndex,
        dimensionKey: `${sectionKey}:${snakeCase(name ?? String(rowIndex))}`,
        dimensionName: name,
        orderCount: nullableCount(firstValue(metrics, ["orderCount"])),
        paymentCount: nullableCount(firstValue(metrics, ["paymentCount"])),
        guestCount: nullableCount(firstValue(metrics, ["guestCount"])),
        itemCount: nullableDecimal(firstValue(metrics, ["itemCount"]), 3),
        grossSales: nullableMoney(firstValue(metrics, ["grossSales"])),
        netSales: nullableMoney(
          firstValue(metrics, ["netSales", "netAmount", "netamount"]),
        ),
        taxAmount: nullableMoney(
          firstValue(metrics, ["taxAmount", "taxamount"]),
        ),
        discountAmount: nullableMoney(firstValue(metrics, ["discountAmount"])),
        refundAmount: nullableMoney(
          firstValue(metrics, ["refundAmount", "salesRefundAmount"]),
        ),
        tipAmount: nullableMoney(
          firstValue(metrics, [
            "tipAmount",
            "legacyTipAmount",
            "tipsAmount",
            "tipsCollected",
          ]),
        ),
        totalAmount: nullableMoney(
          firstValue(metrics, ["totalAmount", "grandTotal", "total"]),
        ),
        rawMetrics: metrics,
      });
    });
  }
  return rows;
}

function currentMetricValue(metric: unknown): unknown {
  const current = record(record(metric).current);
  return current.amount ?? record(metric).current ?? null;
}

function currentMoney(metric: unknown): string | null {
  return nullableMoney(currentMetricValue(record(metric).totals));
}

function currentCount(metric: unknown): number | null {
  const raw = currentMetricValue(record(metric).totals);
  if (raw === null || raw === undefined || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function firstMetric(
  container: Record<string, unknown>,
  names: string[],
): unknown {
  for (const name of names) {
    if (container[name] !== undefined && container[name] !== null) {
      return container[name];
    }
  }
  return null;
}

function metricHourly(metric: unknown): unknown[] {
  const hourly = record(metric).hourly;
  return Array.isArray(hourly) ? hourly : [];
}

function localHour(timestamp: unknown, timeZone: string): number | null {
  if (typeof timestamp !== "string" || !timestamp.trim()) return null;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return null;
  const hourText = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    hourCycle: "h23",
  })
    .formatToParts(date)
    .find((part) => part.type === "hour")?.value;
  const hour = Number.parseInt(hourText ?? "", 10);
  if (!Number.isInteger(hour)) return null;
  return hour === 24 ? 0 : hour;
}

function moneyByHour(metric: unknown, timeZone: string): Map<number, string> {
  const totals = new Map<number, number>();
  for (const raw of metricHourly(metric)) {
    const row = record(raw);
    const hour = localHour(row.startTime, timeZone);
    const amountText = nullableMoney(currentMetricValue(row));
    if (hour === null || amountText === null) continue;
    const amount = Number(amountText);
    totals.set(hour, (totals.get(hour) ?? 0) + amount);
  }
  return new Map(
    [...totals.entries()].map(([hour, amount]) => [hour, amount.toFixed(2)]),
  );
}

function countByHour(metric: unknown, timeZone: string): Map<number, number> {
  const totals = new Map<number, number>();
  for (const raw of metricHourly(metric)) {
    const row = record(raw);
    const hour = localHour(row.startTime, timeZone);
    const rawCount = currentMetricValue(row);
    if (rawCount === null || rawCount === undefined || rawCount === "")
      continue;
    const count = Number(rawCount);
    if (hour === null || !Number.isFinite(count) || count < 0) continue;
    totals.set(hour, (totals.get(hour) ?? 0) + count);
  }
  return new Map(
    [...totals.entries()].map(([hour, count]) => [hour, Math.round(count)]),
  );
}

function sumField(value: unknown, names: string[]): number | null {
  if (!Array.isArray(value)) return null;
  let total = 0;
  let found = false;
  for (const raw of value) {
    const numberValue = Number(firstValue(record(raw), names));
    if (!Number.isFinite(numberValue)) continue;
    found = true;
    total += numberValue;
  }
  return found ? total : null;
}

function hourlyMatchesDay({
  hourly,
  netSales,
  transCount,
}: Pick<ParsedToastMetrics, "hourly" | "netSales" | "transCount">): boolean {
  const cents = hourly.reduce(
    (sum, row) => sum + Math.round(Number(row.netSales) * 100),
    0,
  );
  const orders = hourly.reduce((sum, row) => sum + (row.transCount ?? 0), 0);
  return (
    netSales !== null &&
    cents === Math.round(Number(netSales) * 100) &&
    orders === transCount
  );
}

function parseSalesSummaryReport(
  result: ToastMetricsHostResult,
): ParsedToastMetrics {
  const responseBody = record(result.responseBody);
  const dailyTrend = firstRow(responseBody.trendsByDate);
  const salesSummary = firstRow(responseBody.netSales);
  const revenueSummary = firstRow(responseBody.revenueSummary);

  const transCount = nullableCount(
    firstValue(dailyTrend, ["orderCount"]) ??
      sumField(responseBody.diningOptions, ["orderCount"]),
  );
  const netSales = nullableMoney(
    firstValue(salesSummary, ["netSales"]) ??
      firstValue(revenueSummary, ["netSales"]),
  );
  const grossSales = nullableMoney(firstValue(salesSummary, ["grossSales"]));
  const tax = nullableMoney(
    firstValue(revenueSummary, ["taxAmount"]) ??
      sumField(responseBody.diningOptions, ["taxAmount"]),
  );
  const rawDiscount = firstValue(salesSummary, ["discountAmount"]);
  const discountAmount =
    rawDiscount === null || !Number.isFinite(Number(rawDiscount))
      ? nullableMoney(sumField(responseBody.discounts, ["discountAmount"]))
      : Math.abs(Number(rawDiscount)).toFixed(2);
  const guestCount = nullableCount(firstValue(dailyTrend, ["guestCount"]));
  const itemCount = nullableDecimal(
    sumField(responseBody.diningOptions, ["itemCount"]) ??
      sumField(responseBody.revenueCenters, ["itemCount"]),
    3,
  );
  const refundAmount = nullableMoney(
    firstValue(salesSummary, ["refundAmount"]),
  );
  const tipAmount = nullableMoney(firstValue(revenueSummary, ["tipsAmount"]));
  const missingMetrics = [
    ["trans_count", transCount],
    ["net_sales", netSales],
    ["gross_sales", grossSales],
    ["tax", tax],
  ]
    .filter(([, value]) => value === null)
    .map(([name]) => String(name));
  const completeForDailySales = missingMetrics.length === 0;
  const noData =
    completeForDailySales &&
    transCount === 0 &&
    Number(netSales) === 0 &&
    Number(grossSales) === 0 &&
    Number(tax) === 0;

  const hourRows = Array.isArray(responseBody.trendsByHour)
    ? responseBody.trendsByHour.map(record)
    : [];
  const hourly = hourRows
    .map((row) => ({
      hourIndex: /^\d{1,2}$/.test(String(row.hourOfDay))
        ? Number(row.hourOfDay)
        : NaN,
      transCount: nullableCount(firstValue(row, ["orderCount"])),
      netSales: nullableMoney(firstValue(row, ["netSales"])),
      grossSales: null,
      tax: null,
      guestCount: nullableCount(firstValue(row, ["guestCount"])),
    }))
    .sort((left, right) => left.hourIndex - right.hourIndex);

  if (
    hourly.some(
      (row, index) =>
        !Number.isInteger(row.hourIndex) ||
        row.hourIndex < 0 ||
        row.hourIndex > 23 ||
        row.transCount === null ||
        hourly[index - 1]?.hourIndex === row.hourIndex,
    )
  )
    throw new Error("Toast returned invalid or duplicate hourly sales");

  // Toast can explicitly return a null sale for an hour with orders.
  // Preserve that null only when all sales and orders reconcile to the day.
  if (hourly.some((row) => row.netSales === null)) {
    if (
      !completeForDailySales ||
      hourRows.some(
        (row) => row.netSales !== null && nullableMoney(row.netSales) === null,
      ) ||
      !hourlyMatchesDay({ hourly, netSales, transCount })
    )
      throw new Error("Toast hourly totals are incomplete");
  }

  return {
    businessDate: result.businessDate,
    transCount,
    netSales,
    grossSales,
    tax,
    discountAmount,
    guestCount,
    itemCount,
    refundAmount,
    tipAmount,
    noData,
    completeForDailySales,
    missingMetrics,
    hourly,
    breakdowns: parseReportBreakdowns(responseBody),
  };
}

function parseToastMetrics(
  result: ToastMetricsHostResult,
  timeZone: string,
): ParsedToastMetrics {
  if (result.httpStatus < 200 || result.httpStatus >= 300) {
    throw new Error(`Toast metrics request returned HTTP ${result.httpStatus}`);
  }

  if (result.operationName === "SalesSummaryReport") {
    return parseSalesSummaryReport(result);
  }

  const responseBody = record(result.responseBody);
  if (Array.isArray(responseBody.errors) && responseBody.errors.length > 0) {
    throw new Error("Toast GraphQL response contains errors");
  }
  const metrics = record(
    record(record(responseBody.data).getRestaurantMetrics).orderMetrics,
  );
  if (Object.keys(metrics).length === 0) {
    throw new Error("Toast response is missing orderMetrics");
  }

  const netMetric = firstMetric(metrics, ["netSales"]);
  const grossMetric = firstMetric(metrics, ["grossSales"]);
  const taxMetric = firstMetric(metrics, ["tax", "taxAmount", "taxes"]);
  const countMetric = firstMetric(metrics, [
    "transactionCount",
    "transactions",
    "orderCount",
    "checkCount",
  ]);
  const discountMetric = firstMetric(metrics, ["discountAmount", "discounts"]);

  const netSales = currentMoney(netMetric);
  const grossSales = currentMoney(grossMetric);
  const tax = currentMoney(taxMetric);
  const transCount = currentCount(countMetric);
  const discountAmount = currentMoney(discountMetric);
  const missingMetrics = [
    ["trans_count", transCount],
    ["net_sales", netSales],
    ["gross_sales", grossSales],
    ["tax", tax],
  ]
    .filter(([, value]) => value === null)
    .map(([name]) => String(name));
  const completeForDailySales = missingMetrics.length === 0;
  const noData =
    completeForDailySales &&
    transCount === 0 &&
    Number(netSales) === 0 &&
    Number(grossSales) === 0 &&
    Number(tax) === 0;

  const netByHour = moneyByHour(netMetric, timeZone);
  const grossByHour = moneyByHour(grossMetric, timeZone);
  const taxByHour = moneyByHour(taxMetric, timeZone);
  const transactionsByHour = countByHour(countMetric, timeZone);
  const hourly = [...netByHour.entries()]
    .sort(([left], [right]) => left - right)
    .map(([hourIndex, hourlyNetSales]) => ({
      hourIndex,
      transCount: transactionsByHour.get(hourIndex) ?? null,
      netSales: hourlyNetSales,
      grossSales: grossByHour.get(hourIndex) ?? null,
      tax: taxByHour.get(hourIndex) ?? null,
      guestCount: null,
    }));

  return {
    businessDate: result.businessDate,
    transCount,
    netSales,
    grossSales,
    tax,
    discountAmount,
    guestCount: null,
    itemCount: null,
    refundAmount: null,
    tipAmount: null,
    noData,
    completeForDailySales,
    missingMetrics,
    hourly,
    breakdowns: [],
  };
}

// Used by the scheduled import and by the non-writing account check.
export function parseStoreReport(
  route: DbToastStoreRoute,
  response: ToastMetricsHostResult,
): ParsedToastMetrics {
  const metrics = parseToastMetrics(response, route.timezone!);
  if (
    metrics.completeForDailySales &&
    !metrics.noData &&
    !metrics.hourly.length
  )
    throw new Error("Toast returned sales without hourly detail");
  // Full-day and hourly totals agree for Dulles 2, including its one
  // explicitly blank sales hour. Reject truncated series before any upsert.
  if (
    route.store_key === "3973" &&
    (!metrics.completeForDailySales || !hourlyMatchesDay(metrics))
  )
    throw new Error("Dulles 2 hourly totals are incomplete");
  return metrics;
}

export const toastIngestionTestUtils = {
  parseToastMetrics,
};

function routeIdentity(route: DbToastStoreRoute): string {
  return [
    route.store_id,
    route.restaurant_guid,
    route.management_set_guid,
    route.restaurant_set_guid,
    route.report_group_id,
    effectiveReportLocationToken(route),
  ].join("|");
}

export function effectiveReportLocationToken(
  route: DbToastStoreRoute,
): string | null {
  const configured = String(route.report_location_token ?? "").trim();
  if (configured) return configured;
  if (route.store_key !== "3959") return null;
  return String(process.env.TOAST_REPORT_LOCATION_TOKEN ?? "").trim() || null;
}

export function matchesToastSelection(
  route: DbToastStoreRoute,
  response: ToastMetricsHostResult,
) {
  const scope = response.requestVariables;
  const restaurant = scope.verifiedLocationGuid;
  const legacy = route.store_key === "3959";
  if (
    !legacy &&
    (response.operationName !== "SalesSummaryReport" || !restaurant)
  )
    return false;
  if (
    restaurant &&
    String(restaurant).toLowerCase() !== route.restaurant_guid?.toLowerCase()
  )
    return false;
  if (response.operationName !== "SalesSummaryReport") return legacy;
  if (
    scope.reportLocationToken !== effectiveReportLocationToken(route) ||
    String(scope.reportGroupId) !== route.report_group_id ||
    scope.businessDate !== response.businessDate
  )
    return false;
  const dates = record(response.responseBody).trendsByDate;
  // Empty reports have no trend rows. Never accept another day's report or
  // a multi-day aggregate as a single store-day.
  return (
    !Array.isArray(dates) ||
    !dates.length ||
    (dates.length === 1 &&
      String(record(dates[0]).yyyymmdd) ===
        response.businessDate.replaceAll("-", ""))
  );
}

// The host caps requests at 35 days. Use the same one-week windows as
// the daily job so a backfill releases the shared queue between windows.
function* toastWindows(routes: ToastStoreDateRoute[]) {
  const byStore = new Map<string, ToastStoreDateRoute[]>();
  for (const entry of routes) {
    const key = routeIdentity(entry.route);
    const group = byStore.get(key) ?? [];
    group.push(entry);
    byStore.set(key, group);
  }
  for (const group of byStore.values()) {
    for (let i = 0; i < group.length; i += 7) yield group.slice(i, i + 7);
  }
}

export async function ingestToastStoreDates(input: {
  runId: number;
  routes: ToastStoreDateRoute[];
  queuePriority: PlumHostQueuePriority;
  timeoutMs?: number;
}): Promise<ToastBatchIngestionResult> {
  const result: ToastBatchIngestionResult = {
    rowsAttempted: input.routes.length,
    rowsStaged: 0,
    rowsFinalized: 0,
    rowsFailed: 0,
    issues: [],
    failedRows: [],
    upsertedRows: [],
  };
  const deadline =
    input.timeoutMs === undefined ? undefined : Date.now() + input.timeoutMs;
  const blocked = new Map<string, string>();
  for (const groupedRoutes of toastWindows(input.routes)) {
    const route = groupedRoutes[0]?.route;
    if (!route) continue;
    const reportLocationToken = effectiveReportLocationToken(route);
    const missingConfig = [
      ["restaurant_guid", route.restaurant_guid],
      ["management_set_guid", route.management_set_guid],
      ["restaurant_set_guid", route.restaurant_set_guid],
      ["report_group_id", route.report_group_id],
      ["report_location_token", reportLocationToken],
      ["timezone", route.timezone],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    const failStore = (code: string, detail: string) => {
      for (const { businessDate } of groupedRoutes) {
        result.rowsFailed += 1;
        result.issues.push(`${businessDate} #${route.store_key}: ${detail}`);
        result.failedRows.push({
          storeKey: route.store_key,
          reason: `${businessDate}:${code}`,
        });
      }
    };
    if (route.source_system !== "toast_pos") {
      failStore("toast_config_invalid", "Missing active Toast source period");
      continue;
    }
    const blockedCode = blocked.get(route.store_key);
    if (blockedCode) {
      failStore(
        blockedCode,
        `Toast request skipped after a prior failure (${blockedCode})`,
      );
      continue;
    }
    if (!route.toast_enabled || missingConfig.length > 0) {
      failStore(
        "toast_config_invalid",
        !route.toast_enabled
          ? "Toast store configuration is disabled"
          : `Toast store configuration is missing ${missingConfig.join(", ")}`,
      );
      continue;
    }

    const businessDates = groupedRoutes.map((entry) => entry.businessDate);
    const remaining =
      deadline === undefined ? undefined : deadline - Date.now();
    if (remaining !== undefined && remaining <= 0) {
      failStore("toast_timeout", "Toast run deadline exceeded");
      continue;
    }
    let hostPayload;
    try {
      hostPayload = await runToastDailyMetrics({
        businessDates,
        storeKey: route.store_key,
        restaurantGuid: route.restaurant_guid!,
        managementSetGuid: route.management_set_guid!,
        restaurantSetGuid: route.restaurant_set_guid!,
        reportGroupId: route.report_group_id!,
        reportLocationToken: reportLocationToken!,
        queuePriority: input.queuePriority,
        timeoutMs: remaining,
      });
    } catch (error) {
      // The other account can still run if this store needs verification.
      // Keep database errors outside this handler.
      const code =
        error instanceof ToastHostError ? error.code : "toast_request_failed";
      blocked.set(route.store_key, code);
      failStore(code, `Toast request failed (${code})`);
      continue;
    }
    const dates = hostPayload.results.map((row) => row.businessDate);
    if (
      hostPayload.storeKey !== route.store_key ||
      new Set(dates).size !== dates.length ||
      dates.some((date) => !businessDates.includes(date)) ||
      hostPayload.results.some((row) => !matchesToastSelection(route, row))
    ) {
      blocked.set(route.store_key, "toast_scope_mismatch");
      failStore(
        "toast_scope_mismatch",
        "Toast returned an unexpected location or date",
      );
      continue;
    }
    const responseByDate = new Map(
      hostPayload.results.map((response) => [response.businessDate, response]),
    );

    for (const entry of groupedRoutes) {
      const response = responseByDate.get(entry.businessDate);
      if (!response) {
        result.rowsFailed += 1;
        result.issues.push(
          `${entry.businessDate} #${route.store_key}: Toast returned no response row`,
        );
        result.failedRows.push({
          storeKey: route.store_key,
          reason: `${entry.businessDate}:toast_missing_response`,
        });
        continue;
      }

      const fetchedAt = new Date(hostPayload.generatedAt);
      const safeFetchedAt = Number.isFinite(fetchedAt.getTime())
        ? fetchedAt
        : new Date();
      let parsed: ParsedToastMetrics | null = null;
      let parseError: string | null = null;
      try {
        parsed = parseStoreReport(route, response);
      } catch (error) {
        parseError = error instanceof Error ? error.message : String(error);
      }
      const responseJson = JSON.stringify(response.responseBody ?? null);
      const responseId = await insertToastIngestionResponse({
        runId: input.runId,
        brandKey: BRAND_KEY,
        storeId: route.store_id,
        businessDate: entry.businessDate,
        operationName: response.operationName,
        requestVariables: response.requestVariables,
        httpStatus: response.httpStatus,
        responseBody: response.responseBody,
        responseSha256: createHash("sha256").update(responseJson).digest("hex"),
        parseStatus: parseError
          ? "failed"
          : parsed?.completeForDailySales
            ? "parsed"
            : "incomplete",
        errorText: parseError,
        fetchedAt: safeFetchedAt,
      });

      if (!parsed) {
        result.rowsFailed += 1;
        result.issues.push(
          `${entry.businessDate} #${route.store_key}: ${parseError ?? "Toast response could not be parsed"}`,
        );
        result.failedRows.push({
          storeKey: route.store_key,
          reason: `${entry.businessDate}:toast_parse_failed`,
        });
        continue;
      }

      await upsertToastDailyStoreMetrics({
        brandKey: BRAND_KEY,
        storeId: route.store_id,
        businessDate: parsed.businessDate,
        transCount: parsed.transCount,
        netSales: parsed.netSales,
        grossSales: parsed.grossSales,
        tax: parsed.tax,
        discountAmount: parsed.discountAmount,
        guestCount: parsed.guestCount,
        itemCount: parsed.itemCount,
        refundAmount: parsed.refundAmount,
        tipAmount: parsed.tipAmount,
        noData: parsed.noData,
        completeForDailySales: parsed.completeForDailySales,
        missingMetrics: parsed.missingMetrics,
        responseId,
        scrapedAt: safeFetchedAt,
      });
      if (parsed.hourly.length || parsed.noData)
        await replaceToastHourlyStoreMetrics({
          brandKey: BRAND_KEY,
          storeId: route.store_id,
          businessDate: parsed.businessDate,
          rows: parsed.hourly.map((hour) => ({
            brandKey: BRAND_KEY,
            storeId: route.store_id,
            businessDate: parsed!.businessDate,
            hourIndex: hour.hourIndex,
            transCount: hour.transCount,
            netSales: hour.netSales,
            grossSales: hour.grossSales,
            tax: hour.tax,
            guestCount: hour.guestCount,
            responseId,
            scrapedAt: safeFetchedAt,
          })),
        });
      await replaceToastDailyStoreBreakdownMetrics({
        brandKey: BRAND_KEY,
        storeId: route.store_id,
        businessDate: parsed.businessDate,
        rows: parsed.breakdowns.map((breakdown) => ({
          brandKey: BRAND_KEY,
          storeId: route.store_id,
          businessDate: parsed!.businessDate,
          ...breakdown,
          responseId,
          scrapedAt: safeFetchedAt,
        })),
      });
      result.rowsStaged += 1;

      if (!parsed.completeForDailySales) {
        result.rowsFailed += 1;
        result.issues.push(
          `${entry.businessDate} #${route.store_key}: Toast metrics missing ${parsed.missingMetrics.join(", ")}`,
        );
        result.failedRows.push({
          storeKey: route.store_key,
          reason: `${entry.businessDate}:toast_incomplete_${parsed.missingMetrics.join("_")}`,
        });
        continue;
      }

      const finalizedRows = await upsertPlumDailyStoreSales([
        {
          brandKey: BRAND_KEY,
          storeId: route.store_id,
          businessDate: parsed.businessDate,
          transCount: parsed.transCount!,
          netSales: parsed.netSales!,
          grossSales: parsed.grossSales!,
          tax: parsed.tax!,
          scrapedAt: safeFetchedAt,
          noData: parsed.noData,
          source: "toast_pos",
        },
      ]);
      result.rowsFinalized += finalizedRows.length;
      for (const row of finalizedRows) {
        result.upsertedRows.push({
          storeId: row.store_id,
          storeKey: route.store_key,
          businessDate: row.business_date,
          transCount: row.trans_count,
          netSales: row.net_sales,
          grossSales: row.gross_sales,
          tax: row.tax,
          noData: row.no_data,
          source: row.source,
        });
      }
    }
  }

  return result;
}
