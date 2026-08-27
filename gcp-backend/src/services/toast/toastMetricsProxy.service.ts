import {
  buildPlumHostServiceUrls,
  PlumProxyError,
} from "../plum/rustyPlumProxy.service";
import {
  enqueuePlumHostRequest,
  type PlumHostQueuePriority,
} from "../plum/plumHostQueue.service";

export type ToastMetricsHostResult = {
  businessDate: string;
  operationName: string;
  requestVariables: Record<string, unknown>;
  httpStatus: number;
  responseBody: unknown;
};

export type ToastMetricsHostPayload = {
  generatedAt: string;
  reportType: "toast_daily_metrics";
  storeKey: string;
  results: ToastMetricsHostResult[];
};

export type ToastMetricsRequest = {
  businessDates: string[];
  storeKey: string;
  restaurantGuid: string;
  managementSetGuid: string;
  restaurantSetGuid: string;
  reportGroupId: string;
  reportLocationToken: string;
  queuePriority?: PlumHostQueuePriority;
  timeoutMs?: number;
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function parsePayload(value: unknown): ToastMetricsHostPayload {
  const body = record(value);
  if (body.reportType !== "toast_daily_metrics") {
    throw new PlumProxyError("invalid Toast metrics payload report type");
  }
  if (!Array.isArray(body.results)) {
    throw new PlumProxyError("invalid Toast metrics results payload");
  }

  const results = body.results.map((raw): ToastMetricsHostResult => {
    const row = record(raw);
    const businessDate = String(row.businessDate ?? "").trim();
    const operationName = String(row.operationName ?? "").trim();
    const httpStatus = Number(row.httpStatus);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(businessDate) ||
      !operationName ||
      !Number.isInteger(httpStatus)
    ) {
      throw new PlumProxyError("invalid Toast metrics result row");
    }
    return {
      businessDate,
      operationName,
      requestVariables: record(row.requestVariables),
      httpStatus,
      responseBody: row.responseBody ?? null,
    };
  });

  return {
    generatedAt:
      typeof body.generatedAt === "string"
        ? body.generatedAt
        : new Date().toISOString(),
    reportType: "toast_daily_metrics",
    storeKey: String(body.storeKey ?? "").trim(),
    results,
  };
}

function positiveTimeout(raw: unknown, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

async function requestToastMetrics(
  input: ToastMetricsRequest,
): Promise<ToastMetricsHostPayload> {
  const urls = buildPlumHostServiceUrls("/toast_daily_metrics");
  const overallTimeoutMs = positiveTimeout(
    input.timeoutMs,
    positiveTimeout(process.env.TOAST_HOST_PRIMARY_TIMEOUT_MS, 600_000),
  );
  const deadlineAt = Date.now() + overallTimeoutMs;
  const errors: string[] = [];

  for (const url of urls) {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) break;

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          business_dates: input.businessDates,
          store_key: input.storeKey,
          restaurant_guid: input.restaurantGuid,
          management_set_guid: input.managementSetGuid,
          restaurant_set_guid: input.restaurantSetGuid,
          report_group_id: input.reportGroupId,
          report_location_token: input.reportLocationToken,
        }),
        signal: AbortSignal.timeout(remaining),
      });
      if (!response.ok) {
        const responseText = await response.text().catch(() => "");
        throw new PlumProxyError(
          "Toast host service request failed",
          response.status,
          `url=${url} status=${response.status} body=${responseText.slice(0, 2_000) || response.statusText}`,
        );
      }
      return parsePayload(await response.json());
    } catch (error) {
      if (error instanceof PlumProxyError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      errors.push(`${url}: ${detail}`);
    }
  }

  throw new PlumProxyError(
    "failed to reach Toast host service",
    502,
    errors.join(" | ") || "no reachable host-service endpoint",
  );
}

export function runToastDailyMetrics(
  input: ToastMetricsRequest,
): Promise<ToastMetricsHostPayload> {
  const priority = input.queuePriority ?? "production";
  const queueWaitTimeoutMs = positiveTimeout(
    process.env.PLUM_HOST_QUEUE_WAIT_TIMEOUT_MS,
    30 * 60 * 1_000,
  );

  return enqueuePlumHostRequest({
    label: `/toast_daily_metrics:${input.storeKey}:${input.businessDates.join(",")}`,
    priority,
    waitTimeoutMs: queueWaitTimeoutMs,
    task: () => requestToastMetrics(input),
  });
}
