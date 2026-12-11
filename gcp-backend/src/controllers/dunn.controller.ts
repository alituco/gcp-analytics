import { validHourlyWeekday } from "../utils/hourlyWeekday";
import { auditUser } from "../services/auth/impersonation";
import { createAccessDeliveryGuard } from "../services/accessV2/delivery";
import { hasPlatformAccess } from "../services/accessV2/policy";
import { getAccessExecution } from "../services/accessV2/runtime";
import type { Request, Response } from "express";
import { pool } from "../config/db";
import {
  getDunnDailyTrend,
  getDunnDaypartSalesWithCoverage,
  getDunnKpis,
  getDunnLeaderboard,
  getDunnHourlySales,
  getDunnQuartiles,
  getDunnSalesChannels,
  getDunnSegments,
  getDunnTimeHorizons,
  type DunnHourlyPeriod,
} from "../services/dunn/dunnDailySales.service";
import {
  getDunnStoreWeeklyHistory,
  getDunnWeeklyChannelMix,
  getDunnWeeklyStores,
  getDunnWeeklySummary,
} from "../services/dunn/dunnWeeklySales.service";
import {
  requireCapability,
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
  type RequestAuthContext,
} from "../services/auth/authorization.service";
import {
  buildDunnLtoDailyFrequencyCsv,
  type DunnLtoExportDefinition,
  type DunnLtoStoreScope,
} from "../services/dunn/dunnLtoExport.service";
import {
  DUNN_DAILY_SALES_TRAFFIC_EXPORT_COLUMNS,
  buildDunnDailySalesTrafficCsv,
  listDunnDailySalesTrafficExportStores as listDunnDailySalesTrafficExportStoresFromReport,
  type DunnDailySalesTrafficExportColumn,
} from "../services/dunn/dunnDataExport.service";
import { getDunnLtoReadiness } from "../services/dunn/dunnLtoReadiness.service";
import {
  getPublishedDunnLtoCampaign,
  recordDunnLtoExportRun,
} from "../repositories/dunnLtoCampaign.repo";
import { listDunnDailyReportStores } from "../repositories/dunnDailyReport.repo";
import { getActiveDunnDailyReportStoreIds } from "../services/dunn/dunnDailyReportSettings.service";

const DUNN_BRAND_KEY = "dunn_brothers";
const DUNN_EXPORT_MIN_DATE = "2025-01-01";

function requireDunnLtoExportAccess(
  authz: RequestAuthContext,
  res: Response,
): boolean {
  if (!authz.hasBrandAccess(DUNN_BRAND_KEY)) {
    res.status(403).json({
      error: "forbidden",
      detail: "Dunn Brothers brand access is required",
    });
    return false;
  }

  const access = requireCapability(authz, "dunn.lto.export");
  if (!access.ok) {
    res.status(access.status).json({
      error: access.error,
      detail: access.detail,
    });
    return false;
  }

  return true;
}

export function hello(_req: Request, res: Response) {
  res.status(200).send("hello from dunn backend!");
}

function isYMD(s: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

function isValidYmd(value: string): boolean {
  if (!isYMD(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function parseStoreIdsFromBody(raw: unknown): number[] | null | undefined {
  if (raw === undefined || raw === null) return undefined;
  const values = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : null;
  if (!values) return null;

  const seen = new Set<number>();
  for (const value of values) {
    const normalized = String(value).trim();
    if (!/^\d+$/.test(normalized)) return null;
    const storeId = Number.parseInt(normalized, 10);
    if (!Number.isSafeInteger(storeId) || storeId <= 0) return null;
    seen.add(storeId);
  }
  return [...seen].sort((a, b) => a - b);
}

function parseYmdFromBody(raw: unknown): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  return isValidYmd(value) ? value : null;
}

function parseDunnDailySalesTrafficExportColumns(
  raw: unknown,
): DunnDailySalesTrafficExportColumn[] | null | undefined {
  if (raw === undefined || raw === null) return undefined;
  const values = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : null;
  if (!values) return null;

  const allowed = new Set<string>(DUNN_DAILY_SALES_TRAFFIC_EXPORT_COLUMNS);
  const selected: DunnDailySalesTrafficExportColumn[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const column = String(value ?? "").trim();
    if (!allowed.has(column)) return null;
    if (seen.has(column)) continue;
    seen.add(column);
    selected.push(column as DunnDailySalesTrafficExportColumn);
  }
  return selected;
}

export async function getDunnLtoExportReadiness(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;
  if (!requireDunnLtoExportAccess(authz, res)) return;

  try {
    return res.status(200).json(await getDunnLtoReadiness());
  } catch (err) {
    console.error("[dunn/export/lto-daily-frequency/readiness]", err);
    return res.status(503).json({
      error: "data_readiness_unavailable",
      detail: "Unable to verify Dunn data readiness. Please try again.",
    });
  }
}

export async function exportDunnLtoDailyFrequencyCsv(
  req: Request,
  res: Response,
) {
  const canDeliver = createAccessDeliveryGuard(req);
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;
  if (!requireDunnLtoExportAccess(authz, res)) return;

  let storeScope: DunnLtoStoreScope;
  if (authz.accessV2 || authz.user.authorization_version === 2) {
    storeScope = hasPlatformAccess(authz.accessV2?.context) ? "all" : "v2";
  } else if (authz.hasCapability("dunn.lto.manage")) {
    storeScope = "all";
  } else {
    const scoped = resolveScopedStoreIdNums(authz, DUNN_BRAND_KEY);
    if (!scoped.ok) {
      return res
        .status(scoped.status)
        .json({ error: scoped.error, detail: scoped.detail });
    }
    storeScope = scoped.storeIds;
  }

  const body = (req.body ?? {}) as {
    campaign?: unknown;
    startDate?: unknown;
    endDate?: unknown;
  };
  const rawCampaign = body.campaign ?? "summer_2026";
  const campaign =
    typeof rawCampaign === "string" ? rawCampaign.trim() : rawCampaign;
  if (
    typeof campaign !== "string" ||
    campaign.length < 3 ||
    campaign.length > 64 ||
    !/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(campaign)
  ) {
    return res.status(400).json({
      error: "bad_request",
      detail: "campaign must be a valid published Dunn LTO campaign key",
    });
  }
  const startDate =
    typeof body.startDate === "string" ? body.startDate.trim() : "";
  const endDate = typeof body.endDate === "string" ? body.endDate.trim() : "";

  if (!isValidYmd(startDate) || !isValidYmd(endDate)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "startDate and endDate are required (YYYY-MM-DD)",
    });
  }
  if (startDate > endDate) {
    return res.status(400).json({
      error: "bad_request",
      detail: "startDate must be on or before endDate",
    });
  }

  let publishedCampaign;
  try {
    publishedCampaign = await getPublishedDunnLtoCampaign(
      DUNN_BRAND_KEY,
      campaign,
    );
  } catch (err) {
    console.error("[dunn/export/lto-daily-frequency/config]", err);
    return res.status(503).json({
      error: "campaign_configuration_unavailable",
      detail: "Unable to load the published Dunn LTO campaign.",
    });
  }
  if (!publishedCampaign || publishedCampaign.approvedMappings.length === 0) {
    return res.status(409).json({
      error: "campaign_not_published",
      detail:
        "The selected Dunn LTO campaign is not published or has no approved pairs.",
    });
  }
  if (startDate < publishedCampaign.minDate) {
    return res.status(400).json({
      error: "bad_request",
      detail: `startDate cannot be earlier than ${publishedCampaign.minDate} for ${campaign}`,
    });
  }
  if (
    publishedCampaign.effectiveEndDate &&
    endDate > publishedCampaign.effectiveEndDate
  ) {
    return res.status(400).json({
      error: "bad_request",
      detail: `endDate cannot be later than ${publishedCampaign.effectiveEndDate} for ${campaign}`,
    });
  }

  let latestCompleteDate: string | null;
  try {
    latestCompleteDate = (await getDunnLtoReadiness()).latestCompleteDate;
  } catch (err) {
    console.error("[dunn/export/lto-daily-frequency/readiness]", err);
    return res.status(503).json({
      error: "data_readiness_unavailable",
      detail: "Unable to verify Dunn data readiness. Please try again.",
    });
  }

  if (!latestCompleteDate || endDate > latestCompleteDate) {
    return res.status(409).json({
      error: "data_processing_pending",
      detail: latestCompleteDate
        ? `Data processing is pending. The latest available end date is ${latestCompleteDate}.`
        : "Data processing is pending. No complete export date is available yet.",
      latestCompleteDate,
    });
  }

  const definition: DunnLtoExportDefinition = {
    campaignKey: publishedCampaign.campaignKey,
    revisionId: publishedCampaign.revisionId,
    filenamePrefix: publishedCampaign.filenamePrefix,
    effectiveStartDate: publishedCampaign.minDate,
    effectiveEndDate: publishedCampaign.effectiveEndDate,
    mappings: publishedCampaign.approvedMappings.map((mapping) => ({
      itemId: mapping.sourceItemId,
      buttonName: mapping.buttonName,
      itemName: mapping.outputItemName,
    })),
  };

  let exportRunId: number;
  try {
    const exportRun = await recordDunnLtoExportRun({
      revisionId: publishedCampaign.revisionId,
      requestedByUserId: auditUser(req, authz.user).id,
      requestedByEmail: auditUser(req, authz.user).email,
      startDate,
      endDate,
      metadata: { campaignKey: campaign },
    });
    exportRunId = exportRun.id;
  } catch (err) {
    console.error("[dunn/export/lto-daily-frequency/audit-start]", err);
    return res.status(503).json({
      error: "export_audit_unavailable",
      detail: "Unable to start an audited Dunn LTO export.",
    });
  }

  try {
    const result = await buildDunnLtoDailyFrequencyCsv({
      storeScope,
      definition,
      startDate,
      endDate,
    });
    await recordDunnLtoExportRun({
      runId: exportRunId,
      status: "succeeded",
      rowCount: result.rowCount,
    });
    const filename = `${publishedCampaign.filenamePrefix}_${startDate}_to_${endDate}.csv`;

    if (!(await canDeliver(res))) return;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("X-Export-Row-Count", String(result.rowCount));
    res.setHeader("X-Dunn-LTO-Revision", String(publishedCampaign.revisionNo));
    return res.status(200).send(result.csv);
  } catch (err) {
    console.error("[dunn/export/lto-daily-frequency]", err);
    try {
      await recordDunnLtoExportRun({
        runId: exportRunId,
        status: "failed",
        errorText: "Dunn LTO export query or final audit failed",
      });
    } catch (auditError) {
      console.error(
        "[dunn/export/lto-daily-frequency/audit-failure]",
        auditError,
      );
    }
    return res.status(500).json({
      error: "export_failed",
      detail: "Unable to build the Dunn LTO export.",
    });
  }
}

/** GET /dunn/export/daily-sales-traffic/stores */
export async function listDunnDailySalesTrafficExportStores(
  req: Request,
  res: Response,
) {
  const rawAsOf = Array.isArray(req.query.asOf)
    ? req.query.asOf[0]
    : req.query.asOf;
  const asOf = typeof rawAsOf === "string" ? rawAsOf.trim() : "";
  if (!isValidYmd(asOf)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "asOf is required (YYYY-MM-DD)",
    });
  }
  if (asOf < DUNN_EXPORT_MIN_DATE) {
    return res.status(400).json({
      error: "bad_request",
      detail: `asOf cannot be earlier than ${DUNN_EXPORT_MIN_DATE}`,
    });
  }

  const allowedStoreIds = await resolveDunnScopedStoreIds(req, res);
  if (!allowedStoreIds) return;

  try {
    const stores = await listDunnDailySalesTrafficExportStoresFromReport({
      asOf,
      allowedStoreIds,
    });
    return res.status(200).json({
      brand: DUNN_BRAND_KEY,
      asOf,
      activeWindowDays: 14,
      stores,
    });
  } catch (err) {
    console.error("[dunn/export/daily-sales-traffic/stores]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/** POST /dunn/export/daily-sales-traffic */
export async function exportDunnDailySalesTrafficCsv(
  req: Request,
  res: Response,
) {
  const canDeliver = createAccessDeliveryGuard(req);
  const body = (req.body ?? {}) as {
    startDate?: unknown;
    endDate?: unknown;
    storeIds?: unknown;
    columns?: unknown;
  };

  const startDate = parseYmdFromBody(body.startDate);
  const endDate = parseYmdFromBody(body.endDate);
  if (!startDate || !endDate) {
    return res.status(400).json({
      error: "bad_request",
      detail: "startDate and endDate are required (YYYY-MM-DD)",
    });
  }
  if (startDate > endDate) {
    return res.status(400).json({
      error: "bad_request",
      detail: "startDate must be on or before endDate",
    });
  }
  if (startDate < DUNN_EXPORT_MIN_DATE || endDate < DUNN_EXPORT_MIN_DATE) {
    return res.status(400).json({
      error: "bad_request",
      detail: `startDate and endDate cannot be earlier than ${DUNN_EXPORT_MIN_DATE}`,
    });
  }

  const storeIds = parseStoreIdsFromBody(body.storeIds);
  if (storeIds === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds must be an array of positive integers",
    });
  }
  if (body.storeIds !== undefined && storeIds?.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds resolved to empty selection",
    });
  }

  const columns = parseDunnDailySalesTrafficExportColumns(body.columns);
  if (columns === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: `columns must be one or more of: ${DUNN_DAILY_SALES_TRAFFIC_EXPORT_COLUMNS.join(", ")}`,
    });
  }
  if (body.columns !== undefined && columns?.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "columns resolved to empty selection",
    });
  }

  const scopedStoreIds = await resolveDunnScopedStoreIds(
    req,
    res,
    storeIds ?? undefined,
  );
  if (!scopedStoreIds) return;

  try {
    const result = await buildDunnDailySalesTrafficCsv({
      startDate,
      endDate,
      storeIds: scopedStoreIds,
      columns:
        columns && columns.length > 0
          ? columns
          : [...DUNN_DAILY_SALES_TRAFFIC_EXPORT_COLUMNS],
    });
    const filename = `Dunn_Brothers_Daily_Sales_Traffic_${startDate}_to_${endDate}.csv`;

    if (!(await canDeliver(res))) return;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("X-Export-Row-Count", String(result.rowCount));
    return res.status(200).send(result.csv);
  } catch (err) {
    console.error("[dunn/export/daily-sales-traffic]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/** Require explicit UTC YYYY-MM-DD (no defaults). */
function requireAsOf(req: Request, res: Response): string | null {
  const raw = req.query.asOf;
  let asOf = "";
  if (Array.isArray(raw)) {
    const first = raw[0];
    asOf = typeof first === "string" ? first : "";
  } else if (typeof raw === "string") {
    asOf = raw;
  } else {
    asOf = "";
  }
  if (!asOf || !isYMD(asOf)) {
    res.status(400).json({ error: "asOf is required (YYYY-MM-DD)" });
    return null;
  }
  return asOf;
}

function parseStoreIds(raw: unknown): number[] | undefined {
  if (!raw) return undefined;
  const str = Array.isArray(raw) ? raw.join(",") : String(raw);
  const ids = str
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !isNaN(n) && n > 0);
  return ids.length > 0 ? ids : undefined;
}

function parseSingleStoreId(raw: unknown): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const parsed = Number.parseInt(String(value ?? "").trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseOptionalAsOf(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const value = String(Array.isArray(raw) ? raw[0] : raw).trim();
  return isYMD(value) ? value : null;
}

function parseWeeks(raw: unknown, fallback = 12): number | null {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = Number.parseInt(String(Array.isArray(raw) ? raw[0] : raw), 10);
  return Number.isFinite(value) && value >= 1 && value <= 52 ? value : null;
}

function parseDunnHourlyPeriod(raw: unknown): DunnHourlyPeriod | null {
  const value = String(Array.isArray(raw) ? raw[0] : (raw ?? "WTD"))
    .trim()
    .toUpperCase();
  return value === "DAY" ||
    value === "WTD" ||
    value === "PTD" ||
    value === "QTD" ||
    value === "YTD"
    ? value
    : null;
}

function parseLeadingStoreIdNum(value: string): number | null {
  const match = String(value)
    .trim()
    .match(/^0*([0-9]+)/);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

async function resolveDunnScopedStoreIds(
  req: Request,
  res: Response,
  requestedStoreIds?: number[],
): Promise<number[] | null> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;

  const scoped = resolveScopedStoreIdNums(
    authz,
    DUNN_BRAND_KEY,
    requestedStoreIds,
  );
  if (!scoped.ok) {
    res.status(scoped.status).json({
      error: scoped.error,
      detail: scoped.detail,
    });
    return null;
  }

  return scoped.storeIds;
}

type DunnDailySalesScope = {
  detailStoreIds: number[];
  systemStoreIds: number[];
};

/**
 * Reproduce the populations used by the emailed Dunn daily reports.
 *
 * The unfiltered report shows configured-checklist stores in its detail and
 * comp rows, while System totals retain every historical Dunn store. An
 * explicit dashboard filter intentionally narrows both populations. All
 * populations remain bounded by the authenticated user's store access.
 */
async function resolveDunnDailySalesScope(
  req: Request,
  res: Response,
  requestedStoreIds?: number[],
): Promise<DunnDailySalesScope | null> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;

  const scoped = resolveScopedStoreIdNums(
    authz,
    DUNN_BRAND_KEY,
    requestedStoreIds,
  );
  if (!scoped.ok) {
    res.status(scoped.status).json({
      error: scoped.error,
      detail: scoped.detail,
    });
    return null;
  }

  if (requestedStoreIds && requestedStoreIds.length > 0) {
    return {
      detailStoreIds: scoped.storeIds,
      systemStoreIds: scoped.storeIds,
    };
  }

  const [configuredStoreIds, systemStores] = await Promise.all([
    getActiveDunnDailyReportStoreIds(),
    listDunnDailyReportStores(true),
  ]);
  const allowedStoreIds = new Set(scoped.storeIds);
  const detailStoreIds = configuredStoreIds.filter((storeId) =>
    allowedStoreIds.has(storeId),
  );
  const systemStoreIds = systemStores
    .map((store) => store.storeIdNum)
    .filter((storeId) => allowedStoreIds.has(storeId));

  return {
    detailStoreIds:
      detailStoreIds.length > 0 ? detailStoreIds : scoped.storeIds,
    systemStoreIds:
      systemStoreIds.length > 0 ? systemStoreIds : scoped.storeIds,
  };
}

function toUtcDate(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map((x) => parseInt(x, 10));
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
}

function toYMD(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDaysUTC(d: Date, deltaDays: number): Date {
  const out = new Date(d);
  out.setUTCDate(out.getUTCDate() + deltaDays);
  return out;
}

function addYearsUTC(d: Date, deltaYears: number): Date {
  const out = new Date(d);
  out.setUTCFullYear(out.getUTCFullYear() + deltaYears);
  return out;
}

type Totals = {
  orders_count: number;
  net_sales: number;
  taxes: number;
  discounts: number;
  gross_sales: number;
  tips: number;
};

export async function listStores(req: Request, res: Response) {
  const allowedStoreIds = await resolveDunnScopedStoreIds(req, res);
  if (!allowedStoreIds) return;

  const brand = DUNN_BRAND_KEY;
  const execution = getAccessExecution();
  if (execution) {
    const allowed = new Set(allowedStoreIds);
    return res.json({
      brand,
      stores: [
        "ALL",
        ...execution.loaded.stores
          .filter(
            (store) =>
              store.brandKey === brand &&
              /^\d+$/.test(store.storeKey) &&
              allowed.has(Number(store.storeKey)),
          )
          .map((store) => `${Number(store.storeKey)} ${store.displayName}`),
      ],
    });
  }
  const { rows } = await pool.query(
    `
    SELECT DISTINCT store_name
    FROM daily_store_metrics
    WHERE brand = $1
      AND store_name IS NOT NULL
      AND CASE
            WHEN split_part(store_name, ' ', 1) ~ '^[0-9]+$'
              THEN COALESCE(NULLIF(ltrim(split_part(store_name, ' ', 1), '0'), ''), '0')::int
            ELSE NULL
          END = ANY($2::int[])
    ORDER BY store_name ASC
    `,
    [brand, allowedStoreIds],
  );

  res.json({
    brand,
    stores: ["ALL", ...rows.map((r: { store_name: string }) => r.store_name)],
  });
}

// ── Daily Sales (serving layer) endpoints ───────────────────────────────────

/** GET /dunn/kpis */
export async function getKpis(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1D");
    const scope = await resolveDunnDailySalesScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scope) return;

    const kpis = await getDunnKpis(
      asOf,
      range,
      scope.detailStoreIds,
      scope.systemStoreIds,
    );
    return res.json({ brand: "dunn_brothers", asOf, range, kpis });
  } catch (err) {
    console.error("[dunn/kpis]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/daily-trend */
export async function getDailyTrend(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const scope = await resolveDunnDailySalesScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scope) return;

    const dailyTrend = await getDunnDailyTrend(
      asOf,
      range,
      scope.systemStoreIds,
    );
    return res.json({ brand: "dunn_brothers", asOf, range, dailyTrend });
  } catch (err) {
    console.error("[dunn/daily-trend]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/time-horizons */
export async function getTimeHorizons(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const scope = await resolveDunnDailySalesScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scope) return;

    const timeHorizons = await getDunnTimeHorizons(asOf, scope.systemStoreIds);
    return res.json({ brand: "dunn_brothers", asOf, timeHorizons });
  } catch (err) {
    console.error("[dunn/time-horizons]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/leaderboard */
export async function getLeaderboard(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const scope = await resolveDunnDailySalesScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scope) return;

    const data = await getDunnLeaderboard(asOf, range, scope.detailStoreIds);
    return res.json({ brand: "dunn_brothers", asOf, range, ...data });
  } catch (err) {
    console.error("[dunn/leaderboard]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/sales-channels */
export async function getSalesChannels(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const salesChannels = await getDunnSalesChannels(asOf, storeIds);
    return res.json({ brand: "dunn_brothers", asOf, salesChannels });
  } catch (err) {
    console.error("[dunn/sales-channels]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/daypart-sales */
export async function getDaypartSales(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1D");
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const daypartResult = await getDunnDaypartSalesWithCoverage(
      asOf,
      range,
      storeIds,
    );
    return res.json({ brand: "dunn_brothers", asOf, range, ...daypartResult });
  } catch (err) {
    console.error("[dunn/daypart-sales]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /dunn/quartiles
 * - AUV quartiles are based on current quarter-to-date ending on asOf.
 * - Quartile aggregates are computed brand-wide.
 * - storeIds is used only to identify a focus store for row highlighting.
 */
export async function getQuartiles(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = "QTD";
    const requestedStoreIds = parseStoreIds(req.query.storeIds);
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      requestedStoreIds,
    );
    if (!storeIds) return;

    const focusStoreId =
      requestedStoreIds && requestedStoreIds.length === 1
        ? requestedStoreIds[0]
        : storeIds.length === 1
          ? storeIds[0]
          : undefined;

    const quartiles = await getDunnQuartiles(
      asOf,
      range,
      undefined,
      focusStoreId,
    );
    return res.json({ brand: "dunn_brothers", asOf, range, quartiles });
  } catch (err) {
    console.error("[dunn/quartiles]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/segments */
export async function getSegments(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const segments = await getDunnSegments(asOf, range, storeIds);
    return res.json({ brand: "dunn_brothers", asOf, range, segments });
  } catch (err) {
    console.error("[dunn/segments]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

export async function getDashboard(req: Request, res: Response) {
  const allowedStoreIds = await resolveDunnScopedStoreIds(req, res);
  if (!allowedStoreIds) return;

  const brand = DUNN_BRAND_KEY;
  const store = String(req.query.store ?? "ALL");
  if (store !== "ALL") {
    const selectedStoreId = parseLeadingStoreIdNum(store);
    if (!selectedStoreId || !allowedStoreIds.includes(selectedStoreId)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `unauthorized store selection: ${store}`,
      });
    }
  }

  const days = Math.max(
    1,
    Math.min(60, parseInt(String(req.query.days ?? "7"), 10) || 7),
  );

  // NEW: pretend “today” is whatever asOf says (YYYY-MM-DD)
  const asOfRaw = req.query.asOf ? String(req.query.asOf) : null;
  const endDateUTC =
    asOfRaw && isYMD(asOfRaw) ? toUtcDate(asOfRaw) : new Date(); // fallback
  const end = toYMD(endDateUTC);

  // inclusive range = (days) ending at `end`
  const startDateUTC = addDaysUTC(endDateUTC, -(days - 1));
  const start = toYMD(startDateUTC);

  const endLY = toYMD(addYearsUTC(endDateUTC, -1));
  const startLY = toYMD(addYearsUTC(startDateUTC, -1));

  const storeFilterSql = store === "ALL" ? "" : " AND store_name = $5 ";
  const allowedStoreFilterSql = `
      AND CASE
            WHEN split_part(store_name, ' ', 1) ~ '^[0-9]+$'
              THEN COALESCE(NULLIF(ltrim(split_part(store_name, ' ', 1), '0'), ''), '0')::int
            ELSE NULL
          END = ANY($4::int[])
  `;

  // current daily
  const curDailyParams: unknown[] = [brand, start, end, allowedStoreIds];
  if (store !== "ALL") curDailyParams.push(store);

  const curDailySql = `
    SELECT
      day::text AS day,
      SUM(orders_count)::int AS orders_count,
      SUM(net_sales)::float8 AS net_sales,
      SUM(taxes)::float8 AS taxes,
      SUM(discounts)::float8 AS discounts,
      SUM(gross_sales)::float8 AS gross_sales,
      SUM(tips)::float8 AS tips
    FROM daily_store_metrics
    WHERE brand = $1
      AND day BETWEEN $2::date AND $3::date
      ${allowedStoreFilterSql}
      ${storeFilterSql}
    GROUP BY day
    ORDER BY day ASC
  `;

  const lyDailyParams: unknown[] = [brand, startLY, endLY, allowedStoreIds];
  if (store !== "ALL") lyDailyParams.push(store);

  const lyDailySql = `
    SELECT
      day::text AS day,
      SUM(orders_count)::int AS orders_count,
      SUM(net_sales)::float8 AS net_sales,
      SUM(taxes)::float8 AS taxes,
      SUM(discounts)::float8 AS discounts,
      SUM(gross_sales)::float8 AS gross_sales,
      SUM(tips)::float8 AS tips
    FROM daily_store_metrics
    WHERE brand = $1
      AND day BETWEEN $2::date AND $3::date
      ${allowedStoreFilterSql}
      ${storeFilterSql}
    GROUP BY day
    ORDER BY day ASC
  `;

  const [curDaily, lyDaily] = await Promise.all([
    pool.query(curDailySql, curDailyParams),
    pool.query(lyDailySql, lyDailyParams),
  ]);

  type RowLike = Record<string, unknown>;
  const sumTotals = (rows: RowLike[]): Totals => {
    const t: Totals = {
      orders_count: 0,
      net_sales: 0,
      taxes: 0,
      discounts: 0,
      gross_sales: 0,
      tips: 0,
    };
    for (const r of rows) {
      t.orders_count += Number(r.orders_count ?? 0);
      t.net_sales += Number(r.net_sales ?? 0);
      t.taxes += Number(r.taxes ?? 0);
      t.discounts += Number(r.discounts ?? 0);
      t.gross_sales += Number(r.gross_sales ?? 0);
      t.tips += Number(r.tips ?? 0);
    }
    // round cents
    t.net_sales = Math.round(t.net_sales * 100) / 100;
    t.taxes = Math.round(t.taxes * 100) / 100;
    t.discounts = Math.round(t.discounts * 100) / 100;
    t.gross_sales = Math.round(t.gross_sales * 100) / 100;
    t.tips = Math.round(t.tips * 100) / 100;
    return t;
  };

  const curTotals = sumTotals(curDaily.rows as RowLike[]);
  const lyTotals = sumTotals(lyDaily.rows as RowLike[]);

  const deltaNet = curTotals.net_sales - lyTotals.net_sales;
  const pct =
    lyTotals.net_sales === 0 ? null : (deltaNet / lyTotals.net_sales) * 100;

  res.json({
    brand,
    store,
    range: { start, end, days },
    current: { daily: curDaily.rows, totals: curTotals },
    last_year: { daily: lyDaily.rows, totals: lyTotals },
    delta: { net_sales: deltaNet, net_sales_pct: pct },
  });
}

export async function getHourlySales(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;

    const allowedStoreIds = await resolveDunnScopedStoreIds(req, res);
    if (!allowedStoreIds) return;

    const rawStore = String(
      Array.isArray(req.query.store)
        ? req.query.store[0]
        : (req.query.store ?? "ALL"),
    )
      .trim()
      .toUpperCase();
    const selectedStoreId =
      rawStore === "ALL" ? null : parseSingleStoreId(rawStore);
    if (rawStore !== "ALL" && selectedStoreId === null) {
      return res.status(400).json({
        error: "bad_request",
        detail: "store must be ALL or a positive integer store id",
      });
    }
    if (
      selectedStoreId !== null &&
      !allowedStoreIds.includes(selectedStoreId)
    ) {
      return res.status(403).json({
        error: "forbidden",
        detail: `unauthorized store selection: ${selectedStoreId}`,
      });
    }

    const period = parseDunnHourlyPeriod(req.query.period);
    if (!period) {
      return res.status(400).json({
        error: "bad_request",
        detail: "period must be one of: DAY, WTD, PTD, QTD, YTD",
      });
    }

    const weekday = req.query.weekday;
    if (weekday !== undefined && !validHourlyWeekday(weekday)) {
      return res.status(400).json({
        error: "bad_request",
        detail: "weekday must be 0 (Sunday) through 6 (Saturday)",
      });
    }
    const payload = await getDunnHourlySales({
      asOf,
      period,
      ...(weekday === undefined ? {} : { weekday: Number(weekday) }),
      allowedStoreIdNums: allowedStoreIds,
      selectedStoreIdNum: selectedStoreId,
    });
    return res.json({
      ...payload,
      store: selectedStoreId === null ? "ALL" : String(selectedStoreId),
    });
  } catch (err) {
    console.error("[dunn/hourly-sales]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

export async function getWeeklySummary(req: Request, res: Response) {
  try {
    const weeks = parseWeeks(req.query.weeks);
    if (!weeks) {
      return res.status(400).json({
        error: "bad_request",
        detail: "weeks must be an integer between 1 and 52",
      });
    }
    const asOf = parseOptionalAsOf(req.query.asOf);
    if (req.query.asOf !== undefined && !asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    return res.json(
      await getDunnWeeklySummary({
        weeks,
        asOf: asOf ?? undefined,
        storeIds,
      }),
    );
  } catch (err) {
    console.error("[dunn/weekly-summary]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

export async function getWeeklyStores(req: Request, res: Response) {
  try {
    const asOf = parseOptionalAsOf(req.query.asOf);
    if (req.query.asOf !== undefined && !asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    return res.json(
      await getDunnWeeklyStores({ asOf: asOf ?? undefined, storeIds }),
    );
  } catch (err) {
    console.error("[dunn/weekly-stores]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

export async function getWeeklyChannelMix(req: Request, res: Response) {
  try {
    const weeks = parseWeeks(req.query.weeks);
    if (!weeks) {
      return res.status(400).json({
        error: "bad_request",
        detail: "weeks must be an integer between 1 and 52",
      });
    }
    const asOf = parseOptionalAsOf(req.query.asOf);
    if (req.query.asOf !== undefined && !asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    return res.json(
      await getDunnWeeklyChannelMix({
        weeks,
        asOf: asOf ?? undefined,
        storeIds,
      }),
    );
  } catch (err) {
    console.error("[dunn/weekly-channel-mix]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

export async function getStoreWeeklyHistory(req: Request, res: Response) {
  try {
    const storeId = parseSingleStoreId(req.query.storeId);
    if (!storeId) {
      return res.status(400).json({
        error: "bad_request",
        detail: "storeId is required and must be a positive integer",
      });
    }
    const weeks = parseWeeks(req.query.weeks);
    if (!weeks) {
      return res.status(400).json({
        error: "bad_request",
        detail: "weeks must be an integer between 1 and 52",
      });
    }
    const asOf = parseOptionalAsOf(req.query.asOf);
    if (req.query.asOf !== undefined && !asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }
    const storeIds = await resolveDunnScopedStoreIds(req, res);
    if (!storeIds) return;
    if (!storeIds.includes(storeId)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `storeId is outside your Dunn Brothers store scope: ${storeId}`,
      });
    }

    const payload = await getDunnStoreWeeklyHistory({
      storeId,
      weeks,
      asOf: asOf ?? undefined,
      storeIds,
    });
    if (!payload) {
      return res.status(404).json({
        error: "not_found",
        detail: `No weekly history found for storeId=${storeId}`,
      });
    }
    return res.json(payload);
  } catch (err) {
    console.error("[dunn/store-weekly-history]", err);
    return res.status(500).json({ error: "internal error" });
  }
}
