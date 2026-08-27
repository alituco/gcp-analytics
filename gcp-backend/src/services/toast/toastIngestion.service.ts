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

  const hourly = (
    Array.isArray(responseBody.trendsByHour) ? responseBody.trendsByHour : []
  )
    .map((raw) => record(raw))
    .map((row) => ({
      hourIndex: Number(firstValue(row, ["hourOfDay"])),
      transCount: nullableCount(firstValue(row, ["orderCount"])),
      netSales: nullableMoney(firstValue(row, ["netSales"])),
      grossSales: null,
      tax: null,
      guestCount: nullableCount(firstValue(row, ["guestCount"])),
    }))
    .filter(
      (row) =>
        Number.isInteger(row.hourIndex) &&
        row.hourIndex >= 0 &&
        row.hourIndex <= 23,
    )
    .sort((left, right) => left.hourIndex - right.hourIndex);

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

function effectiveReportLocationToken(route: DbToastStoreRoute): string | null {
  const configured = String(route.report_location_token ?? "").trim();
  if (configured) return configured;
  if (route.store_key !== "3959") return null;
  return String(process.env.TOAST_REPORT_LOCATION_TOKEN ?? "").trim() || null;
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
  const routesByIdentity = new Map<string, ToastStoreDateRoute[]>();
  for (const route of input.routes) {
    const key = routeIdentity(route.route);
    routesByIdentity.set(key, [...(routesByIdentity.get(key) ?? []), route]);
  }

  for (const groupedRoutes of routesByIdentity.values()) {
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
    if (!route.toast_enabled || missingConfig.length > 0) {
      const detail = !route.toast_enabled
        ? "Toast store configuration is disabled"
        : `Toast store configuration is missing ${missingConfig.join(", ")}`;
      for (const entry of groupedRoutes) {
        result.rowsFailed += 1;
        result.issues.push(
          `${entry.businessDate} #${route.store_key}: ${detail}`,
        );
        result.failedRows.push({
          storeKey: route.store_key,
          reason: `${entry.businessDate}:toast_config_invalid`,
        });
      }
      continue;
    }

    const hostPayload = await runToastDailyMetrics({
      businessDates: groupedRoutes.map((entry) => entry.businessDate),
      storeKey: route.store_key,
      restaurantGuid: route.restaurant_guid!,
      managementSetGuid: route.management_set_guid!,
      restaurantSetGuid: route.restaurant_set_guid!,
      reportGroupId: route.report_group_id!,
      reportLocationToken: reportLocationToken!,
      queuePriority: input.queuePriority,
      timeoutMs: input.timeoutMs,
    });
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
        parsed = parseToastMetrics(response, route.timezone!);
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
