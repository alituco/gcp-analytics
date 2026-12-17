import { readFileSync } from "node:fs";

import {
  type NativeHourlyDay,
  type PlumHourlyRequest,
  parseNativeHours,
} from "./nativePlumHours";
import {
  enqueuePlumHostRequest,
  type PlumHostQueuePriority,
} from "./plumHostQueue.service";

export type PlumStoreNetSales = {
  ssPK: string;
  store_id: string;
  org: string;
  busiDate: string;
  status_code: string;
  host_used: string;
  action_used: string;
  url_used: string;
  net_sales: string;
  gross_sales: string;
  tax?: string;
  trans_count?: string;
  labor_hours?: string;
  labor_cost?: string;
  labor_pct_net_sales?: string;
  guest_per_labor_hour?: string;
  orders_per_labor_hour?: string;
  labor_source_field?: string;
  no_data?: boolean;
  raw_plum_dsr?: string;
  revenueCenters?: unknown;
  source?: "plum_pos" | "altametrics";
  net_sales_source_field: string;
};

export type PlumHourlyStoreLabor = {
  ssPK: string;
  store_id: string;
  busiDate: string;
  hour_index: number;
  labor_minutes: string;
  labor_hours: string;
  labor_cost: string;
  sales_cents: number;
  gross_sales_cents: number;
  trans_count: number;
  guest_count: number;
  item_count: number;
  check_avg_cents: string | null;
  ideal_minutes: string | null;
  ideal_hours: string | null;
  splh: string | null;
  no_data: boolean;
  raw_plum_dsr?: string;
};

export type MooyahDiscoveredStore = {
  storeKey: string;
  storeName: string;
  siteIds: string[];
  franchisees?: { id: string; name: string }[];
};

export type PlumSessionPayload = {
  busiDate: string;
  stores: PlumStoreNetSales[];
  hourlyLabor?: PlumHourlyStoreLabor[];
  hourlyReports?: unknown[];
  hourlyErrors?: { storeKey: string; businessDate?: string }[];
  generatedAt: string;
  reportType?: string;
  altametricsResponse?: {
    requestUrl: string;
    finalUrl?: string;
    httpStatus: number;
    responseBody: string;
    totalMeta: Record<string, string>;
    parsedStoreCount: number;
    filteredStoreCount: number;
  };
  cookies?: Record<string, string>;
  headers?: Record<string, string>;
  rawCookiesText?: string;
  windowStart?: string;
  windowEnd?: string;
  expectedStoreKeys?: string[];
  discoveredStores?: MooyahDiscoveredStore[];
  failedStores?: Array<{
    storeKey: string;
    reason: string;
  }>;
  rawArchivePath?: string;
};

export class PlumProxyError extends Error {
  statusCode: number;
  detail?: string;

  constructor(message: string, statusCode = 502, detail?: string) {
    super(message);
    this.name = "PlumProxyError";
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

export type PlumReportOptions = {
  timeoutMs?: number;
  lookbackDays?: number;
  queuePriority?: PlumHostQueuePriority;
  hourlyStoreKeys?: string[];
  hourlyAllStores?: boolean;
};

const DEFAULT_QUEUE_WAIT_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_ERROR_DETAIL_LENGTH = 2_000;

export function formatPlumError(
  error: unknown,
  maxLength = MAX_ERROR_DETAIL_LENGTH,
): string {
  const limit = Math.max(1, Math.floor(maxLength));
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof PlumProxyError)) return message.slice(0, limit);

  return [message, `status=${error.statusCode}`, error.detail?.trim() || null]
    .filter((part): part is string => Boolean(part))
    .join(" | ")
    .slice(0, limit);
}

function sanitizeTimeoutMs(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(1_000, Math.floor(n));
}

function ensureStoreRows(value: unknown): PlumStoreNetSales[] {
  if (!Array.isArray(value)) {
    throw new PlumProxyError("invalid stores payload from plum service");
  }
  return value.map((row) => {
    const rec = (row || {}) as Record<string, unknown>;
    return {
      ...(rec.org === "mooyah" && Array.isArray(rec.revenueCenters)
        ? { revenueCenters: rec.revenueCenters }
        : {}),
      ssPK: String(rec.ssPK ?? ""),
      store_id: String(rec.store_id ?? ""),
      org: String(rec.org ?? ""),
      busiDate: String(rec.busiDate ?? ""),
      status_code: String(rec.status_code ?? ""),
      host_used: String(rec.host_used ?? ""),
      action_used: String(rec.action_used ?? ""),
      url_used: String(rec.url_used ?? ""),
      net_sales: String(rec.net_sales ?? ""),
      gross_sales: String(rec.gross_sales ?? ""),
      tax:
        rec.tax === undefined || rec.tax === null ? undefined : String(rec.tax),
      trans_count:
        rec.trans_count === undefined || rec.trans_count === null
          ? undefined
          : String(rec.trans_count),
      labor_hours:
        rec.labor_hours === undefined || rec.labor_hours === null
          ? undefined
          : String(rec.labor_hours),
      labor_cost:
        rec.labor_cost === undefined || rec.labor_cost === null
          ? undefined
          : String(rec.labor_cost),
      labor_pct_net_sales:
        rec.labor_pct_net_sales === undefined ||
        rec.labor_pct_net_sales === null
          ? undefined
          : String(rec.labor_pct_net_sales),
      guest_per_labor_hour:
        rec.guest_per_labor_hour === undefined ||
        rec.guest_per_labor_hour === null
          ? undefined
          : String(rec.guest_per_labor_hour),
      orders_per_labor_hour:
        rec.orders_per_labor_hour === undefined ||
        rec.orders_per_labor_hour === null
          ? undefined
          : String(rec.orders_per_labor_hour),
      labor_source_field:
        rec.labor_source_field === undefined || rec.labor_source_field === null
          ? undefined
          : String(rec.labor_source_field),
      no_data:
        rec.no_data === true ||
        rec.no_data === "true" ||
        rec.no_data === 1 ||
        rec.no_data === "1",
      raw_plum_dsr:
        rec.raw_plum_dsr === undefined || rec.raw_plum_dsr === null
          ? undefined
          : String(rec.raw_plum_dsr),
      source: rec.source === "altametrics" ? "altametrics" : "plum_pos",
      net_sales_source_field: String(rec.net_sales_source_field ?? ""),
    };
  });
}

function finiteInteger(raw: unknown, fallback = 0): number {
  const value = Number(raw);
  return Number.isFinite(value) ? Math.round(value) : fallback;
}

function optionalString(raw: unknown): string | null {
  return raw === undefined || raw === null || String(raw).trim() === ""
    ? null
    : String(raw);
}

function ensureHourlyLaborRows(value: unknown): PlumHourlyStoreLabor[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new PlumProxyError("invalid hourly labor payload from plum service");
  }
  return value.map((row) => {
    const rec = (row || {}) as Record<string, unknown>;
    return {
      ssPK: String(rec.ssPK ?? ""),
      store_id: String(rec.store_id ?? ""),
      busiDate: String(rec.busiDate ?? ""),
      hour_index: finiteInteger(rec.hour_index, -1),
      labor_minutes: String(rec.labor_minutes ?? "0"),
      labor_hours: String(rec.labor_hours ?? "0"),
      labor_cost: String(rec.labor_cost ?? "0"),
      sales_cents: finiteInteger(rec.sales_cents),
      gross_sales_cents: finiteInteger(rec.gross_sales_cents),
      trans_count: finiteInteger(rec.trans_count),
      guest_count: finiteInteger(rec.guest_count),
      item_count: finiteInteger(rec.item_count),
      check_avg_cents: optionalString(rec.check_avg_cents),
      ideal_minutes: optionalString(rec.ideal_minutes),
      ideal_hours: optionalString(rec.ideal_hours),
      splh: optionalString(rec.splh),
      no_data:
        rec.no_data === true ||
        rec.no_data === "true" ||
        rec.no_data === 1 ||
        rec.no_data === "1",
      raw_plum_dsr:
        rec.raw_plum_dsr === undefined || rec.raw_plum_dsr === null
          ? undefined
          : String(rec.raw_plum_dsr),
    };
  });
}

function decodeGatewayHex(gatewayHex: string): string | null {
  if (!/^[0-9A-Fa-f]{8}$/.test(gatewayHex)) return null;
  const parts = gatewayHex.match(/../g);
  if (!parts || parts.length !== 4) return null;
  const octets = parts
    .reverse()
    .map((p) => parseInt(p, 16))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
  if (octets.length !== 4) return null;
  return octets.join(".");
}

function readDefaultGateway(): string | null {
  try {
    const raw = readFileSync("/proc/net/route", "utf8");
    const lines = raw.trim().split("\n");
    for (const line of lines.slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 3) continue;
      const destination = cols[1];
      const gateway = cols[2];
      if (destination === "00000000") {
        return decodeGatewayHex(gateway);
      }
    }
  } catch {
    return null;
  }
  return null;
}

function buildServiceUrls(path: string): string[] {
  const bases: string[] = [];
  const addBase = (base: string) => {
    if (!bases.includes(base)) bases.push(base);
  };

  // Local/dev override (comma-separated base URLs).
  const envBases = (process.env.PLUM_HOST_SERVICE_URLS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const base of envBases) addBase(base);

  // Single-value override (kept for compatibility).
  if (process.env.PLUM_HOST_SERVICE_URL) {
    addBase(process.env.PLUM_HOST_SERVICE_URL.trim());
  }

  // Local host fallback for non-container local runs.
  addBase("http://127.0.0.1:8787");

  // Linux Docker host gateway for this container network.
  const gw = readDefaultGateway();
  if (gw) addBase(`http://${gw}:8787`);
  // Docker Desktop and some Linux setups.
  addBase("http://host.docker.internal:8787");
  // Common host gateway in default Docker bridge.
  addBase("http://172.17.0.1:8787");
  return bases.map((base) => `${base}${path}`);
}

export function buildPlumHostServiceUrls(path: string): string[] {
  return buildServiceUrls(path);
}

function parseTimeoutEnv(name: string, fallbackMs: number): number {
  const raw = process.env[name];
  if (!raw) return fallbackMs;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallbackMs;
  return Math.floor(n);
}

const connectionFailureCodes = new Set([
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);

// A report POST starts a real scrape. Replaying it against a host alias is
// safe only when the original connection failed before the POST was sent.
function failedBeforeConnect(cause: unknown): boolean {
  if (cause instanceof AggregateError) {
    return cause.errors.length > 0 && cause.errors.every(failedBeforeConnect);
  }
  if (!(cause instanceof Error)) return false;
  const { code, syscall } = cause as NodeJS.ErrnoException;
  return syscall === "connect" || connectionFailureCodes.has(code ?? "");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseStringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const rec = value as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (v === undefined || v === null) continue;
    out[k] = String(v);
  }
  return out;
}

function parseMooyahDiscoveredStores(value: unknown): MooyahDiscoveredStore[] {
  if (!Array.isArray(value))
    throw new PlumProxyError("missing MOOYAH live store discovery");
  const keys = new Set<string>();
  const sites = new Set<string>();
  return value.map((entry) => {
    const key = String(entry?.storeKey ?? "");
    const name = String(entry?.storeName ?? "").trim();
    if (
      !/^[1-9]\d*$/.test(key) ||
      !Number.isSafeInteger(Number(key)) ||
      !name ||
      keys.has(key) ||
      !Array.isArray(entry.siteIds) ||
      !entry.siteIds.length
    ) {
      throw new PlumProxyError(
        "invalid or duplicate MOOYAH live restaurant identity",
      );
    }
    keys.add(key);
    const siteIds: string[] = entry.siteIds.map((id: unknown) => String(id));
    for (const site of siteIds) {
      if (!/^[1-9]\d*$/.test(site) || sites.has(site))
        throw new PlumProxyError(
          "invalid or duplicate MOOYAH live site identity",
        );
      sites.add(site);
    }
    const groupIds = new Set(
      Array.isArray(entry.franchiseIds) ? entry.franchiseIds.map(String) : [],
    );
    const franchisees: NonNullable<MooyahDiscoveredStore["franchisees"]> =
      Array.isArray(entry.franchisees)
        ? entry.franchisees.flatMap(
            (group: { id?: unknown; name?: unknown } | null) => {
              const id = String(group?.id ?? "");
              const name =
                typeof group?.name === "string"
                  ? group.name.trim().slice(0, 160)
                  : "";
              return groupIds.has(id) && /^[1-9][0-9]*$/.test(id) && name
                ? [{ id, name }]
                : [];
            },
          )
        : [];
    return {
      storeKey: key,
      storeName: name,
      siteIds,
      ...(groupIds.size &&
      new Set(franchisees.map((group) => group.id)).size === groupIds.size
        ? { franchisees }
        : {}),
    };
  });
}

function parsePayload(payload: unknown): PlumSessionPayload {
  const body = payload as Record<string, unknown>;
  const failedStores = Array.isArray(body.failedStores)
    ? body.failedStores
        .map((value) => {
          if (!value || typeof value !== "object" || Array.isArray(value)) {
            return null;
          }
          const row = value as Record<string, unknown>;
          const storeKey = String(row.storeKey ?? "unknown").trim();
          const reason = String(row.reason ?? "unknown_error").trim();
          return { storeKey: storeKey || "unknown", reason };
        })
        .filter(
          (value): value is { storeKey: string; reason: string } =>
            value !== null,
        )
    : undefined;
  return {
    busiDate: typeof body.busiDate === "string" ? body.busiDate : "",
    stores: ensureStoreRows(body.stores),
    hourlyLabor: ensureHourlyLaborRows(body.hourlyLabor),
    hourlyReports:
      body.reportType === "mooyah_daily_sales" &&
      Array.isArray(body.hourlyReports)
        ? body.hourlyReports
        : undefined,
    // Upstream reasons may contain request URLs. Retain only the affected identity.
    hourlyErrors:
      body.reportType === "mooyah_daily_sales" &&
      Array.isArray(body.hourlyErrors)
        ? body.hourlyErrors.flatMap((value) => {
            if (
              !value ||
              typeof value.storeKey !== "string" ||
              !/^[1-9]\d*$/.test(value.storeKey)
            )
              return [];
            if (value.businessDate === undefined)
              return [{ storeKey: value.storeKey }];
            if (
              typeof value.businessDate !== "string" ||
              !/^\d{4}-\d{2}-\d{2}$/.test(value.businessDate)
            )
              return [];
            return [
              { storeKey: value.storeKey, businessDate: value.businessDate },
            ];
          })
        : undefined,
    generatedAt:
      typeof body.generatedAt === "string"
        ? body.generatedAt
        : new Date().toISOString(),
    reportType:
      typeof body.reportType === "string" ? body.reportType : undefined,
    cookies: parseStringRecord(body.cookies),
    headers: parseStringRecord(body.headers),
    rawCookiesText:
      typeof body.rawCookiesText === "string" ? body.rawCookiesText : undefined,
    windowStart:
      typeof body.windowStart === "string" ? body.windowStart : undefined,
    windowEnd: typeof body.windowEnd === "string" ? body.windowEnd : undefined,
    discoveredStores:
      body.reportType === "mooyah_daily_sales"
        ? parseMooyahDiscoveredStores(body.discoveredStores)
        : undefined,
    expectedStoreKeys: Array.isArray(body.expectedStoreKeys)
      ? body.expectedStoreKeys.map((value) => String(value))
      : undefined,
    failedStores,
    rawArchivePath:
      typeof body.rawArchivePath === "string" ? body.rawArchivePath : undefined,
  };
}

export const rustyPlumProxyTestUtils = {
  parsePayload,
};

type QueuedReportOptions = PlumReportOptions & {
  hourlyRequests?: PlumHourlyRequest[];
};

type PlumReportEndpoint =
  | "/rusty_plum_hourly_sales_report"
  | "/dunn_plum_hourly_sales_report"
  | "/rusty_plum_daily_sales_report"
  | "/rusty_plum_daily_flash_report"
  | "/rusty_plum_daily_labor_report"
  | "/dunn_plum_item_mix_report"
  | "/dunn_plum_store_item_mix_reports"
  | "/dunn_plum_daily_sales_report"
  | "/dunn_plum_daily_labor_report"
  | "/mooyah_plum_daily_sales_report";

async function requestPlumReport(
  endpointPath: PlumReportEndpoint,
  busiDate: string,
  storeIds?: number[],
  options: QueuedReportOptions = {},
): Promise<unknown> {
  const urls = buildServiceUrls(endpointPath);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  // Frontend API route now has its own longer timeout, so backend can wait longer too.
  const primaryTimeoutMs = parseTimeoutEnv(
    "PLUM_HOST_PRIMARY_TIMEOUT_MS",
    600_000,
  );
  // Fallback hosts should still fail relatively quickly.
  const fallbackTimeoutMs = parseTimeoutEnv(
    "PLUM_HOST_FALLBACK_TIMEOUT_MS",
    20_000,
  );
  const busyRetryMs = parseTimeoutEnv("PLUM_HOST_BUSY_RETRY_MS", 2_000);
  // Docker may reach the host only at a gateway alias. An hourly batch needs
  // the full report budget there too, shared across the initial connection attempts.
  const hourly =
    endpointPath === "/rusty_plum_hourly_sales_report" ||
    endpointPath === "/dunn_plum_hourly_sales_report";
  const overallTimeoutMs =
    sanitizeTimeoutMs(options.timeoutMs) ?? (hourly ? primaryTimeoutMs : null);
  const overallDeadlineAt =
    overallTimeoutMs !== null ? Date.now() + overallTimeoutMs : null;

  const remainingOverallMs = () =>
    overallDeadlineAt === null
      ? Number.POSITIVE_INFINITY
      : overallDeadlineAt - Date.now();

  const networkErrors: string[] = [];
  const busyErrors: string[] = [];
  for (let i = 0; i < urls.length; i += 1) {
    const url = urls[i];
    const configuredTimeoutMs =
      i === 0 || hourly ? primaryTimeoutMs : fallbackTimeoutMs;
    const timeoutMs = Math.min(configuredTimeoutMs, remainingOverallMs());
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new PlumProxyError(
        "plum host service request timed out",
        504,
        `endpoint=${endpointPath} busiDate=${busiDate}`,
      );
    }
    const startedAt = Date.now();
    let lastBusyDetail = "";

    while (Date.now() - startedAt < timeoutMs && remainingOverallMs() > 0) {
      const elapsedMs = Date.now() - startedAt;
      const remainingMs = Math.min(timeoutMs - elapsedMs, remainingOverallMs());
      if (!Number.isFinite(remainingMs) || remainingMs <= 0) break;
      const requestTimeoutMs = Math.max(1_000, Math.floor(remainingMs));

      let response: Response;
      try {
        const body: Record<string, unknown> = hourly
          ? { requests: options.hourlyRequests }
          : { busi_date: busiDate };
        if (endpointPath === "/mooyah_plum_daily_sales_report" && !storeIds)
          body.all_stores = true;
        if (
          endpointPath === "/mooyah_plum_daily_sales_report" &&
          options.hourlyStoreKeys?.length
        )
          body.hourly_store_keys = options.hourlyStoreKeys;
        if (
          endpointPath === "/mooyah_plum_daily_sales_report" &&
          options.hourlyAllStores
        )
          body.hourly_all_stores = true;
        if (storeIds && storeIds.length > 0) {
          body.store_ids = storeIds;
        }
        if (options.lookbackDays) {
          body.lookback_days = options.lookbackDays;
        }
        response = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
      } catch (err) {
        const cause = err instanceof Error ? (err.cause ?? err) : err;
        const code = (cause as NodeJS.ErrnoException | null)?.code;
        const detail =
          typeof code === "string"
            ? code
            : err instanceof Error
              ? err.name
              : "unknown error";
        networkErrors.push(`${url}: ${detail}`);
        if (failedBeforeConnect(cause)) break;
        const timedOut =
          detail === "TimeoutError" ||
          detail === "UND_ERR_HEADERS_TIMEOUT" ||
          detail === "UND_ERR_BODY_TIMEOUT";
        throw new PlumProxyError(
          "plum host service response unavailable (scrape may still be running)",
          timedOut ? 504 : 502,
          networkErrors.join(" | "),
        );
      }

      if (response.status === 409) {
        const text = await response.text().catch(() => "");
        lastBusyDetail = `url=${url} status=409 body=${text || response.statusText}`;
        if (remainingMs <= busyRetryMs) break;
        await sleep(Math.min(busyRetryMs, remainingMs));
        continue;
      }

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new PlumProxyError(
          "plum host service request failed",
          response.status,
          `url=${url} status=${response.status} body=${text || response.statusText}`,
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new PlumProxyError("plum host service returned invalid JSON");
      }
      return payload;
    }

    if (lastBusyDetail) {
      busyErrors.push(lastBusyDetail);
    }
  }

  if (busyErrors.length > 0) {
    throw new PlumProxyError(
      "plum host service is busy",
      409,
      [...busyErrors, ...networkErrors].join(" | "),
    );
  }

  throw new PlumProxyError(
    "failed to reach plum host service",
    502,
    networkErrors.join(" | ") || "no reachable host-service endpoint",
  );
}

async function fetchQueuedReport(
  endpointPath: PlumReportEndpoint,
  busiDate: string,
  storeIds?: number[],
  options: QueuedReportOptions = {},
): Promise<unknown> {
  const priority = options.queuePriority ?? "production";
  const waitTimeoutMs = parseTimeoutEnv(
    "PLUM_HOST_QUEUE_WAIT_TIMEOUT_MS",
    DEFAULT_QUEUE_WAIT_TIMEOUT_MS,
  );

  return enqueuePlumHostRequest({
    label: `${endpointPath}:${busiDate}`,
    priority,
    waitTimeoutMs,
    task: () => requestPlumReport(endpointPath, busiDate, storeIds, options),
  });
}

async function runPlumReport(
  endpointPath: PlumReportEndpoint,
  busiDate: string,
  storeIds?: number[],
  options?: PlumReportOptions,
): Promise<PlumSessionPayload> {
  return parsePayload(
    await fetchQueuedReport(endpointPath, busiDate, storeIds, options),
  );
}

export function runDunnBiStoreItemMixReports(
  throughDate: string,
  priority: PlumHostQueuePriority,
): Promise<unknown> {
  return fetchQueuedReport(
    "/dunn_plum_store_item_mix_reports",
    throughDate,
    undefined,
    {
      queuePriority: priority,
    },
  );
}

export async function runDunnPlumItemMixReport(busiDate: string) {
  const data = await fetchQueuedReport("/dunn_plum_item_mix_report", busiDate);
  if (
    !data ||
    typeof data !== "object" ||
    !("brandKey" in data) ||
    data.brandKey !== "dunn_brothers" ||
    !("startDate" in data) ||
    data.startDate !== busiDate ||
    !("endDate" in data) ||
    data.endDate !== busiDate ||
    !("rows" in data) ||
    !Array.isArray(data.rows)
  ) {
    throw new PlumProxyError(
      "Unexpected brand, date or rows in Dunn xFormity report",
    );
  }
  return data.rows.map((row: unknown) => {
    if (
      !row ||
      typeof row !== "object" ||
      !("code" in row) ||
      typeof row.code !== "string" ||
      !row.code.trim() ||
      !("name" in row) ||
      typeof row.name !== "string" ||
      !row.name.trim() ||
      !("quantity" in row) ||
      typeof row.quantity !== "number" ||
      !Number.isFinite(row.quantity) ||
      !("netSales" in row) ||
      typeof row.netSales !== "number" ||
      !Number.isFinite(row.netSales)
    ) {
      throw new PlumProxyError("Invalid product in Dunn xFormity report");
    }
    return {
      code: row.code,
      name: row.name,
      quantity: row.quantity,
      netSales: row.netSales,
    };
  });
}

export async function runRustyPlumDailySalesReport(
  busiDate: string,
  storeIds?: number[],
  options?: PlumReportOptions,
): Promise<PlumSessionPayload> {
  return runPlumReport(
    "/rusty_plum_daily_sales_report",
    busiDate,
    storeIds,
    options,
  );
}

export async function runRustyPlumDailyFlashReport(
  busiDate: string,
  storeIds?: number[],
  options?: PlumReportOptions,
): Promise<PlumSessionPayload> {
  return runPlumReport(
    "/rusty_plum_daily_flash_report",
    busiDate,
    storeIds,
    options,
  );
}

export async function runRustyPlumDailyLaborReport(
  busiDate: string,
  storeIds?: number[],
  options?: PlumReportOptions,
): Promise<PlumSessionPayload> {
  return runPlumReport(
    "/rusty_plum_daily_labor_report",
    busiDate,
    storeIds,
    options,
  );
}

export async function runDunnPlumDailySalesReport(
  busiDate: string,
  storeIds?: number[],
  options?: PlumReportOptions,
): Promise<PlumSessionPayload> {
  return runPlumReport(
    "/dunn_plum_daily_sales_report",
    busiDate,
    storeIds,
    options,
  );
}

export async function runDunnPlumDailyLaborReport(
  busiDate: string,
  storeIds?: number[],
  options?: PlumReportOptions,
): Promise<PlumSessionPayload> {
  return runPlumReport(
    "/dunn_plum_daily_labor_report",
    busiDate,
    storeIds,
    options,
  );
}

export async function runMooyahPlumDailySalesReport(
  busiDate: string,
  storeIds?: number[],
  options?: PlumReportOptions,
): Promise<PlumSessionPayload> {
  return runPlumReport(
    "/mooyah_plum_daily_sales_report",
    busiDate,
    storeIds,
    options,
  );
}

export type PlumHourlyBatch = {
  generatedAt: string;
  hourlyReports: (NativeHourlyDay & { siteId: number })[];
  hourlyErrors: (PlumHourlyRequest & { reason: string })[];
};

function validDay(day: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    !day.startsWith("0000-") &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}

const hourlyFailureCodes = new Set([
  "no_data",
  "invalid_report",
  "request_failed",
  "unmapped",
]);

export function fetchRustyHourlyReports(requests: PlumHourlyRequest[]) {
  return fetchHourlyReports("rusty", requests);
}

export function fetchDunnHourlyReports(requests: PlumHourlyRequest[]) {
  return fetchHourlyReports("dunn", requests);
}

/** One typed result per requested store-day, including source failures. Never
 * forward raw host diagnostics or silently interpret a missing day as zero. */
async function fetchHourlyReports(
  tenant: "rusty" | "dunn",
  requests: PlumHourlyRequest[],
): Promise<PlumHourlyBatch> {
  if (!Array.isArray(requests) || !requests.length || requests.length > 30)
    throw new PlumProxyError("Request 1 to 30 Plum hourly reports", 400);

  const pending = new Map<string, PlumHourlyRequest>();
  for (const request of requests) {
    const { storeKey, businessDate } = request ?? {};
    const key = storeKey + "/" + businessDate;
    if (
      typeof storeKey !== "string" ||
      !/^[1-9]\d{0,8}$/.test(storeKey) ||
      typeof businessDate !== "string" ||
      !validDay(businessDate) ||
      pending.has(key)
    )
      throw new PlumProxyError("Invalid or duplicate Plum hourly request", 400);
    pending.set(key, { storeKey, businessDate });
  }

  const result = await fetchQueuedReport(
    `/${tenant}_plum_hourly_sales_report`,
    requests[0].businessDate,
    undefined,
    { hourlyRequests: [...pending.values()], queuePriority: "dry_run" },
  ).catch((error: unknown) => {
    // HTTP errors may include host URLs or authentication diagnostics.
    if (error instanceof PlumProxyError)
      throw new PlumProxyError(error.message, error.statusCode);
    throw error;
  });

  const payload = result as Partial<PlumHourlyBatch> & { reportType?: unknown };
  if (
    payload?.reportType !== `${tenant}_hourly_sales` ||
    typeof payload.generatedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(
      payload.generatedAt,
    ) ||
    !validDay(payload.generatedAt.slice(0, 10)) ||
    !Number.isFinite(Date.parse(payload.generatedAt)) ||
    !Array.isArray(payload.hourlyReports) ||
    !Array.isArray(payload.hourlyErrors)
  )
    throw new PlumProxyError(`Unexpected ${tenant} hourly payload`);

  function consume(row: PlumHourlyRequest) {
    const key = row?.storeKey + "/" + row?.businessDate;
    const expected = pending.get(key);
    if (
      !expected ||
      row.storeKey !== expected.storeKey ||
      row.businessDate !== expected.businessDate
    )
      throw new PlumProxyError("Unexpected or duplicate Plum hourly result");
    pending.delete(key);
    return expected;
  }

  const sites = new Map<number, string>();
  const stores = new Map<string, number>();
  const hourlyReports = payload.hourlyReports.map((row) => {
    const identity = consume(row);
    const { siteId, storeKey } = row;
    const hours = parseNativeHours(row.hours);
    if (
      !hours ||
      (tenant === "dunn" &&
        (hours.length < 24 || hours.some((h, i) => h.hour !== i))) ||
      !Number.isSafeInteger(siteId) ||
      siteId <= 0 ||
      (sites.has(siteId) && sites.get(siteId) !== storeKey) ||
      // Some Dunn stores migrated between two Plum sites on different dates.
      (tenant === "rusty" &&
        stores.has(storeKey) &&
        stores.get(storeKey) !== siteId)
    )
      throw new PlumProxyError("Invalid Plum hourly site or buckets");
    sites.set(siteId, storeKey);
    stores.set(storeKey, siteId);
    return { ...identity, siteId, hours };
  });

  const hourlyErrors = payload.hourlyErrors.map((row) => {
    const identity = consume(row);
    if (!hourlyFailureCodes.has(row.reason))
      throw new PlumProxyError("Unexpected Plum hourly error code");
    return { ...identity, reason: row.reason };
  });
  if (pending.size) throw new PlumProxyError("Incomplete Plum hourly response");

  return { generatedAt: payload.generatedAt, hourlyReports, hourlyErrors };
}
