import { getMappingReviewEvidence } from "../services/dunn/itemSales/reviewEvidence";
import type { Candidate } from "../services/dunn/itemSales/mappingCandidates";
import {
  approveMapping,
  listMappingRuns,
  MappingReviewError,
} from "../services/dunn/itemSales/mappingIngestion";
import { validHourlyWeekday } from "../utils/hourlyWeekday";
import { auditUser } from "../services/auth/impersonation";
import { createAccessDeliveryGuard } from "../services/accessV2/delivery";
import { canReadAccessModule } from "../services/accessV2/readBoundary";
import { getAccessExecution } from "../services/accessV2/runtime";
/**
 * Rusty Taco controller — Express request handlers.
 *
 * All endpoints are prefixed with /rusty in the route file.
 * Query-param conventions follow the same pattern as dunn.controller.ts.
 */
import type { Request, Response } from "express";
import {
  getBrandStoreMetadata,
  getUserAccessibleStores,
  updateStoreCompFlags,
} from "../repositories/stores.repo";
import {
  getRustyDashboard,
  getRustyAnnual,
  getRustyKpis,
  getRustyDailyTrend,
  getRustyTimeHorizons,
  getRustyLeaderboard,
  getRustySalesChannels,
  getRustyQuartiles,
  getRustySegments,
  getRustyDaypartSalesWithCoverage,
  getRustyRoyalty,
  getRustyHourlySales,
  getRustyStores,
  getRustyWeeklySummary,
  getRustyWeeklyStores,
  getRustyWeeklyChannelMix,
  getRustyStoreWeeklyHistory,
  getRustyFranchiseeDashboard,
  getRustyFranchiseeTraffic,
} from "../services/rusty/rusty.service";
import type {
  RustyHourlyPeriod,
  RustyRoyaltyPeriod,
} from "../services/rusty/rusty.service";
import {
  DEFAULT_RUSTY_CATERING_AS_OF,
  getRustyCateringCohorts,
  getRustyCateringCustomers,
  getRustyCateringFees,
  getRustyCateringFlow,
  getRustyCateringGeocoded,
  getRustyCateringKpis,
  getRustyCateringValidation,
  type RustyCateringCustomerType,
  type RustyCateringTimeRange,
} from "../services/rusty/rustyCatering.service";
import {
  getRustyFranchiseeScorecard,
  type ScorecardPeerType,
  type ScorecardPeriod,
} from "../services/rusty/rustyFranchiseeScorecard.service";
import { generateDailyFlashPdf } from "../services/reports/dailyFlash.template";
import {
  buildRustyPlumHybridDailyFlashData,
  buildRustyPlumHybridDailyTrafficFlashData,
} from "../services/reports/rustyPlumDailyFlashHybrid.service";
import { getRustyAuthoritativeDailySalesTrafficForDates } from "../repositories/plumIngestion.repo";
import {
  listPosIngestionRunSteps,
  listPosStoreSourceRouting,
} from "../repositories/toastIngestion.repo";
import {
  getActiveRustyPlumStoreIds,
  getRustyPlumSettings,
  resolveEffectiveRustyPlumStoreIds,
  RustyPlumSettingsValidationError,
  saveRustyPlumSettings,
} from "../services/rusty/rustyPlumSettings.service";
import {
  RustyPlumManualSendError,
  listRustyPlumReportRuns,
  refreshRustyPlumScheduler,
  sendRustyPlumManualReportEmail,
} from "../services/rusty/rustyPlumManualSend.service";
import {
  DAILY_SALES_TRAFFIC_EXPORT_COLUMNS,
  buildRustyDailySalesTrafficCsv,
  listRustyDailySalesTrafficExportStores,
  type DailySalesTrafficExportColumn,
} from "../services/rusty/rustyDataExport.service";
import {
  getPlumIngestionSettingsForBrand,
  listPlumLaborIngestionSummariesForBrand,
  listPlumInvoiceIngestionRunsForBrand,
  listPlumIngestionRunsForBrand,
  listPlumIngestionSalesAnomaliesForBrand,
  parsePlumIngestionBrandKey,
  type PlumIngestionBrandKey,
  queuePlumManualIngestion,
  queueRustyPlumManualDryRun,
  resolvePlumIngestionSalesAnomalyForBrand,
  RustyPlumIngestionValidationError,
  savePlumIngestionSettingsForBrand,
} from "../services/rusty/rustyPlumIngestion.service";
import { refreshPlumIngestionScheduler } from "../services/rusty/plumIngestionScheduler.service";
import {
  requireCapability,
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
  type RequestAuthContext,
} from "../services/auth/authorization.service";
import {
  buildPlumDailyLaborReport,
  buildPlumLaborTrend,
  buildPlumLaborTrendBatch,
} from "../services/plum/plumLaborReport.service";

const RUSTY_BRAND_KEY = "rusty_taco";
const RUSTY_EXPORT_MIN_DATE = "2025-01-01";
const SCORECARD_AS_OF_TIMEZONE =
  process.env.SCORECARD_AS_OF_TIMEZONE || "America/Los_Angeles";
const SCORECARD_AS_OF_UNLOCK_HOUR = (() => {
  const parsed = Number.parseInt(
    process.env.SCORECARD_AS_OF_UNLOCK_HOUR || "9",
    10,
  );
  if (!Number.isFinite(parsed)) return 9;
  if (parsed < 0 || parsed > 23) return 9;
  return parsed;
})();

// ── helpers ─────────────────────────────────────────────────────────────────

function isYMD(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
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

function ymdAndHourInTimezone(timeZone: string): { ymd: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(new Date());

  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  const hourRaw = parts.find((p) => p.type === "hour")?.value;
  const hour = Number.parseInt(hourRaw ?? "", 10);

  if (!year || !month || !day || !Number.isFinite(hour)) {
    throw new Error(
      `failed to resolve datetime parts for timezone ${timeZone}`,
    );
  }

  return { ymd: `${year}-${month}-${day}`, hour };
}

function shiftYmdDays(ymd: string, deltaDays: number): string {
  const [year, month, day] = ymd.split("-").map((v) => Number.parseInt(v, 10));
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function maxUnlockedAsOfYmdForScorecard(): string {
  const nowLocal = ymdAndHourInTimezone(SCORECARD_AS_OF_TIMEZONE);
  const shiftDays = nowLocal.hour >= SCORECARD_AS_OF_UNLOCK_HOUR ? -1 : -2;
  return shiftYmdDays(nowLocal.ymd, shiftDays);
}

function requireAsOfNotAfterYesterday(
  req: Request,
  res: Response,
): string | null {
  const asOf = requireAsOf(req, res);
  if (!asOf) return null;

  const maxAsOf = maxUnlockedAsOfYmdForScorecard();
  if (asOf > maxAsOf) {
    res.status(400).json({
      error: "bad_request",
      detail: `asOf cannot be later than ${maxAsOf} (unlocks at ${String(
        SCORECARD_AS_OF_UNLOCK_HOUR,
      ).padStart(2, "0")}:00 ${SCORECARD_AS_OF_TIMEZONE})`,
    });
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

function parseBooleanFlag(raw: unknown): boolean {
  const value = String(Array.isArray(raw) ? raw[0] : (raw ?? ""))
    .trim()
    .toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

async function shouldShowScopedMomosRating(
  req: Request,
  authz: RequestAuthContext,
): Promise<boolean> {
  if (parseBooleanFlag(req.query.showMomosRating)) return true;
  const execution = getAccessExecution();
  if (execution)
    return (
      execution.context?.kind === "organization" ||
      (execution.context?.kind === "account" &&
        execution.context.contexts.some(
          (context) => context.kind === "organization",
        ))
    );

  const activeReportStoreIds = await getActiveRustyPlumStoreIds();
  const accessibleStoreIds =
    authz.accessibleStoreIdNumsByBrand[RUSTY_BRAND_KEY] ?? [];
  const accessibleStoreIdSet = new Set(accessibleStoreIds);
  return activeReportStoreIds.some(
    (storeId) => !accessibleStoreIdSet.has(storeId),
  );
}

function parseSingleStoreId(raw: unknown): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const n = Number.parseInt(String(value ?? "").trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function parseOptionalAsOf(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const value = String(Array.isArray(raw) ? raw[0] : raw).trim();
  if (!isYMD(value)) return null;
  return value;
}

function parseWeeks(raw: unknown, fallback = 12): number | null {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = Number.parseInt(String(Array.isArray(raw) ? raw[0] : raw), 10);
  if (!Number.isFinite(value) || value < 1 || value > 52) return null;
  return value;
}

function parseYear(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const value = Number.parseInt(String(Array.isArray(raw) ? raw[0] : raw), 10);
  if (!Number.isFinite(value) || value < 2000 || value > 2100) return null;
  return value;
}

function parseRustyHourlyPeriod(raw: unknown): RustyHourlyPeriod | null {
  const valueRaw = String(Array.isArray(raw) ? raw[0] : (raw ?? "WTD"))
    .trim()
    .toUpperCase();
  const value = valueRaw === "YD" ? "YTD" : valueRaw;
  if (
    value === "DAY" ||
    value === "WTD" ||
    value === "PTD" ||
    value === "QTD" ||
    value === "YTD"
  ) {
    return value;
  }
  return null;
}

function parseRoyaltyPeriod(raw: unknown): RustyRoyaltyPeriod | null {
  const rawValue = String(Array.isArray(raw) ? raw[0] : (raw ?? "MTD"))
    .trim()
    .toUpperCase();
  const value =
    rawValue === "LAST_WEEK" || rawValue === "LASTWEEK" || rawValue === "LW"
      ? "LAST_WEEK"
      : rawValue;
  if (
    value === "LAST_WEEK" ||
    value === "WTD" ||
    value === "MTD" ||
    value === "QTD" ||
    value === "YTD" ||
    value === "4W" ||
    value === "13W"
  ) {
    return value;
  }
  return null;
}

function parseCateringTimeRange(raw: unknown): RustyCateringTimeRange | null {
  const value = String(Array.isArray(raw) ? raw[0] : (raw ?? "3M"))
    .trim()
    .toUpperCase();
  if (value === "1M" || value === "3M" || value === "6M" || value === "1Y") {
    return value;
  }
  if (value === "30D") return "1M";
  if (value === "90D") return "3M";
  if (value === "180D") return "6M";
  if (value === "ALL") return "1Y";
  return null;
}

function parseCateringCustomerType(
  raw: unknown,
): RustyCateringCustomerType | null {
  const value = String(Array.isArray(raw) ? raw[0] : (raw ?? "all"))
    .trim()
    .toLowerCase();
  if (value === "all" || value === "corporate" || value === "individual") {
    return value;
  }
  return null;
}

function parseCateringAsOf(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_RUSTY_CATERING_AS_OF;
  }
  const value = String(Array.isArray(raw) ? raw[0] : raw).trim();
  if (!isYMD(value)) return null;
  return value;
}

function parseScorecardPeriod(raw: unknown): ScorecardPeriod | null {
  const value = String(Array.isArray(raw) ? raw[0] : (raw ?? "PTD"))
    .trim()
    .toUpperCase();
  if (
    value === "WTD" ||
    value === "PTD" ||
    value === "QTD" ||
    value === "YTD"
  ) {
    return value;
  }
  return null;
}

function parseScorecardPeerType(raw: unknown): ScorecardPeerType | null {
  if (raw === undefined || raw === null || raw === "") {
    return "system_avg";
  }
  const value = String(Array.isArray(raw) ? raw[0] : raw)
    .trim()
    .toLowerCase();
  if (
    value === "system_avg" ||
    value === "all_comp" ||
    value === "similar_sqft" ||
    value === "net_sales_quartile" ||
    value === "labor_hours_quartile" ||
    value === "invoice_quartile" ||
    value === "cogs_quartile"
  ) {
    return value === "invoice_quartile" ? "cogs_quartile" : value;
  }
  return null;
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
    const n = Number.parseInt(String(value).trim(), 10);
    if (!Number.isFinite(n) || n <= 0) {
      return null;
    }
    seen.add(n);
  }
  return [...seen].sort((a, b) => a - b);
}

function parseYmdFromBody(raw: unknown): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  return isYMD(value) ? value : null;
}

function parseDailySalesTrafficExportColumns(
  raw: unknown,
): DailySalesTrafficExportColumn[] | null | undefined {
  if (raw === undefined || raw === null) return undefined;
  const values = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : null;
  if (!values) return null;

  const allowed = new Set<string>(DAILY_SALES_TRAFFIC_EXPORT_COLUMNS);
  const selected: DailySalesTrafficExportColumn[] = [];
  const seen = new Set<string>();

  for (const value of values) {
    const column = String(value ?? "").trim();
    if (!allowed.has(column)) return null;
    if (seen.has(column)) continue;
    seen.add(column);
    selected.push(column as DailySalesTrafficExportColumn);
  }

  return selected;
}

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function parseStoreCompUpdates(
  raw: unknown,
): Array<{ storeIdNum: number; comp: boolean }> | null {
  const body =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const rows = body.stores;
  if (!Array.isArray(rows)) return null;

  const out = new Map<number, boolean>();
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const item = row as Record<string, unknown>;
    const id = Number.parseInt(String(item.storeIdNum ?? ""), 10);
    if (!Number.isFinite(id) || id <= 0) return null;
    if (typeof item.comp !== "boolean") return null;
    out.set(id, item.comp);
  }

  return [...out.entries()]
    .map(([storeIdNum, comp]) => ({ storeIdNum, comp }))
    .sort((a, b) => a.storeIdNum - b.storeIdNum);
}

async function resolveBrandScopedStoreIds(
  req: Request,
  res: Response,
  brandKey: string,
  requestedStoreIds?: number[],
): Promise<{ authz: RequestAuthContext; storeIds: number[] } | null> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;

  const scoped = resolveScopedStoreIdNums(authz, brandKey, requestedStoreIds);
  if (!scoped.ok) {
    res.status(scoped.status).json({
      error: scoped.error,
      detail: scoped.detail,
    });
    return null;
  }

  return { authz, storeIds: scoped.storeIds };
}

function resolveRustyScopedStoreIds(
  req: Request,
  res: Response,
  requestedStoreIds?: number[],
) {
  return resolveBrandScopedStoreIds(
    req,
    res,
    RUSTY_BRAND_KEY,
    requestedStoreIds,
  );
}

function sameStoreIdSet(first: number[], second: number[]): boolean {
  if (first.length !== second.length) return false;
  const secondSet = new Set(second);
  return first.every((storeId) => secondSet.has(storeId));
}

type RustySystemScope = "authorized" | "selected";

function parseRustySystemScope(
  raw: unknown,
  res: Response,
  requestedStoreIds?: number[],
): RustySystemScope | undefined | null {
  if (raw === undefined) return undefined;
  if (raw === "selected" && !requestedStoreIds?.length) {
    res.status(400).json({
      error: "bad_request",
      detail: "selected systemScope requires at least one storeId",
    });
    return null;
  }
  if (raw === "authorized" || raw === "selected") return raw;
  res.status(400).json({
    error: "bad_request",
    detail: "systemScope must be authorized or selected",
  });
  return null;
}

type RustyDailySalesScope = {
  authz: RequestAuthContext;
  detailStoreIds: number[];
  systemStoreIds: number[];
};

/**
 * Keep checklist detail/comp separate from System Sales in both years.
 * Explicit store/franchisee/tag filters narrow the System population; the
 * unfiltered checklist view includes every authorized historical store.
 */
async function resolveRustyDailySalesScope(
  req: Request,
  res: Response,
  requestedStoreIds?: number[],
): Promise<RustyDailySalesScope | null> {
  const systemScope = parseRustySystemScope(
    req.query.systemScope,
    res,
    requestedStoreIds,
  );
  if (systemScope === null) return null;
  const scoped = await resolveRustyScopedStoreIds(req, res, requestedStoreIds);
  if (!scoped) return null;

  return resolveRustyDailySalesPopulations(
    scoped,
    requestedStoreIds,
    systemScope,
  );
}

async function resolveRustyDailySalesPopulations(
  scoped: { authz: RequestAuthContext; storeIds: number[] },
  requestedStoreIds?: number[],
  systemScope?: RustySystemScope,
): Promise<RustyDailySalesScope> {
  const accessibleStoreIds =
    scoped.authz.accessibleStoreIdNumsByBrand[RUSTY_BRAND_KEY] ??
    scoped.storeIds;
  const accessibleStoreIdSet = new Set(accessibleStoreIds);
  const checklistStoreIds = (await getActiveRustyPlumStoreIds()).filter(
    (storeId) => accessibleStoreIdSet.has(storeId),
  );
  const defaultDetailStoreIds =
    checklistStoreIds.length > 0 ? checklistStoreIds : scoped.storeIds;
  const isUnfilteredChecklist =
    !requestedStoreIds ||
    requestedStoreIds.length === 0 ||
    sameStoreIdSet(scoped.storeIds, defaultDetailStoreIds);

  return {
    authz: scoped.authz,
    detailStoreIds: isUnfilteredChecklist
      ? defaultDetailStoreIds
      : scoped.storeIds,
    systemStoreIds:
      systemScope === "authorized" ||
      (systemScope !== "selected" && isUnfilteredChecklist)
        ? accessibleStoreIds
        : scoped.storeIds,
  };
}

async function resolvePlumAdminScope(
  req: Request,
  res: Response,
  brandKey: PlumIngestionBrandKey,
  requestedStoreIds?: number[],
): Promise<{ authz: RequestAuthContext; storeIds: number[] } | null> {
  const scoped = await resolveBrandScopedStoreIds(
    req,
    res,
    brandKey,
    requestedStoreIds,
  );
  if (!scoped) return null;

  const capabilities = {
    rusty_taco: "rusty.plum.admin",
    dunn_brothers: "dunn.plum.admin",
    mooyah: "mooyah.plum.admin",
  } as const;
  const cap = requireCapability(scoped.authz, capabilities[brandKey]);
  if (
    !cap.ok &&
    !(
      brandKey === RUSTY_BRAND_KEY &&
      canReadAccessModule("daily-reports", RUSTY_BRAND_KEY)
    )
  ) {
    res.status(cap.status).json({
      error: cap.error,
      detail: cap.detail,
    });
    return null;
  }

  return scoped;
}

async function authorizePlumIngestionAdmin(
  req: Request,
  res: Response,
  brandKey: PlumIngestionBrandKey,
): Promise<RequestAuthContext | null> {
  if (brandKey === "mooyah") {
    const authz = await requireRequestAuthContext(req, res);
    if (!authz) return null;
    // An assigned platform admin may operate this brand-wide job before the
    // first MOOYAH restaurant is active. Other brand and store routes stay scoped.
    if (
      authz.hasCapability("mooyah.plum.admin") &&
      (authz.accessV2 || !authz.hasBrandAccess(brandKey))
    ) {
      return authz;
    }
  }
  const scoped = await resolvePlumAdminScope(req, res, brandKey);
  return scoped?.authz ?? null;
}

function resolveRustyPlumAdminScope(
  req: Request,
  res: Response,
  requestedStoreIds?: number[],
) {
  return resolvePlumAdminScope(req, res, RUSTY_BRAND_KEY, requestedStoreIds);
}

/** Reporting bootstrap deliberately excludes scheduler and recipient settings. */
export async function getRustyReportOptions(req: Request, res: Response) {
  const scoped = await resolveRustyPlumAdminScope(req, res);
  if (!scoped) return;
  const allowed = new Set(scoped.storeIds);
  const [stores, activeIds] = await Promise.all([
    getBrandStoreMetadata(RUSTY_BRAND_KEY),
    getActiveRustyPlumStoreIds(),
  ]);
  const active = new Set(activeIds);
  return res.json({
    brandKey: RUSTY_BRAND_KEY,
    stores: stores.flatMap((store) => {
      const storeIdNum = normalizeStoreIdNum(store.store_key);
      return storeIdNum !== null &&
        allowed.has(storeIdNum) &&
        active.has(storeIdNum)
        ? [
            {
              storeIdNum,
              storeKey: store.store_key,
              displayName: store.display_name,
            },
          ]
        : [];
    }),
    reportTypes: ["sales", "traffic"],
  });
}

async function resolveRustyPlumReportStoreScope(
  req: Request,
  res: Response,
  requestedStoreIds?: number[],
): Promise<{ authz: RequestAuthContext; storeIds: number[] } | null> {
  const scoped = await resolveRustyScopedStoreIds(req, res, requestedStoreIds);
  if (!scoped) return null;

  const activeReportStoreIds = await getActiveRustyPlumStoreIds();
  const activeReportStoreIdSet = new Set(activeReportStoreIds);
  return {
    authz: scoped.authz,
    storeIds: scoped.storeIds.filter((storeId) =>
      activeReportStoreIdSet.has(storeId),
    ),
  };
}

async function restrictToActiveRustyPlumReportStores(
  storeIds: number[],
): Promise<number[]> {
  const activeReportStoreIds = await getActiveRustyPlumStoreIds();
  const activeReportStoreIdSet = new Set(activeReportStoreIds);
  return storeIds.filter((storeId) => activeReportStoreIdSet.has(storeId));
}

// ── handlers ────────────────────────────────────────────────────────────────

/** GET /rusty/hello — lightweight smoke-test */
export function hello(_req: Request, res: Response) {
  res.status(200).send("hello from rusty taco backend!");
}

/**
 * GET /rusty/dashboard
 *
 * Returns the full daily-sales dashboard payload in a single request.
 *
 * Query params:
 *   asOf        YYYY-MM-DD  (default: yesterday)
 *   storeIds    comma-separated store_id_num values (default: all)
 *   kpiRange    1D | 1W | 1M | 3M (default: 1D)
 *   chartRange  1D | 1W | 1M | 3M | YTD | 1Y (default: 1M)
 *   leaderboardRange  1D | 1W | 1M | 3M (default: 1M)
 */
export async function getDashboard(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const scoped = await resolveRustyDailySalesScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;
    const showMomosRating = await shouldShowScopedMomosRating(
      req,
      scoped.authz,
    );

    const data = await getRustyDashboard({
      asOf,
      storeIds: scoped.detailStoreIds,
      systemStoreIds: scoped.systemStoreIds,
      showMomosRating,
      kpiRange: String(req.query.kpiRange ?? "1D"),
      chartRange: String(req.query.chartRange ?? "1M"),
      leaderboardRange: String(req.query.leaderboardRange ?? "1M"),
    });

    return res.json(data);
  } catch (err) {
    console.error("[rusty/dashboard]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/kpis
 *
 * Query params: asOf, range (1D|1W|1M|3M), storeIds
 */
export async function getKpis(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1D");
    const scoped = await resolveRustyDailySalesScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;
    const showMomosRating = await shouldShowScopedMomosRating(
      req,
      scoped.authz,
    );

    const kpis = await getRustyKpis(
      asOf,
      range,
      scoped.detailStoreIds,
      scoped.systemStoreIds,
      showMomosRating,
    );
    return res.json({ brand: "rusty_taco", asOf, range, kpis });
  } catch (err) {
    console.error("[rusty/kpis]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/daily-trend
 *
 * Query params: asOf, range (1D|1W|1M|3M|YTD|1Y), storeIds
 */
export async function getDailyTrend(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const scoped = await resolveRustyDailySalesScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const dailyTrend = await getRustyDailyTrend(
      asOf,
      range,
      scoped.systemStoreIds,
    );
    return res.json({ brand: "rusty_taco", asOf, range, dailyTrend });
  } catch (err) {
    console.error("[rusty/daily-trend]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/time-horizons
 *
 * Query params: asOf, storeIds
 */
export async function getTimeHorizons(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const scoped = await resolveRustyDailySalesScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const timeHorizons = await getRustyTimeHorizons(
      asOf,
      scoped.detailStoreIds,
      scoped.systemStoreIds,
    );
    return res.json({ brand: "rusty_taco", asOf, timeHorizons });
  } catch (err) {
    console.error("[rusty/time-horizons]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/leaderboard
 *
 * Query params: asOf, range (1D|1W|1M|3M), storeIds
 */
export async function getLeaderboard(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const scoped = await resolveRustyDailySalesScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const data = await getRustyLeaderboard(asOf, range, scoped.detailStoreIds);
    return res.json({ brand: "rusty_taco", asOf, range, ...data });
  } catch (err) {
    console.error("[rusty/leaderboard]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/sales-channels
 *
 * Query params: asOf, storeIds
 */
export async function getSalesChannels(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const scoped = await resolveRustyScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const salesChannels = await getRustySalesChannels(asOf, scoped.storeIds);
    return res.json({ brand: "rusty_taco", asOf, salesChannels });
  } catch (err) {
    console.error("[rusty/sales-channels]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/daypart-sales
 *
 * Query params: asOf, range (1D|1W|1M|3M), storeIds
 */
export async function getDaypartSales(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1D");
    const scoped = await resolveRustyScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const result = await getRustyDaypartSalesWithCoverage(
      asOf,
      range,
      scoped.storeIds,
    );
    return res.json({ brand: "rusty_taco", asOf, range, ...result });
  } catch (err) {
    console.error("[rusty/daypart-sales]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/annual
 *
 * Query params:
 *   year (optional, YYYY)
 *   storeIds (optional, comma-separated store_id_num values)
 */
export async function getAnnual(req: Request, res: Response) {
  try {
    let year: number | undefined;
    if (req.query.year !== undefined) {
      const parsedYear = parseYear(req.query.year);
      if (!parsedYear) {
        return res.status(400).json({
          error: "bad_request",
          detail: "year must be a 4-digit value between 2000 and 2100",
        });
      }
      year = parsedYear;
    }

    const scoped = await resolveRustyScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const data = await getRustyAnnual({
      year,
      storeIds: scoped.storeIds,
    });
    return res.json(data);
  } catch (err) {
    console.error("[rusty/annual]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/quartiles
 *
 * Query params: asOf, storeIds
 * - AUV quartiles are based on current quarter-to-date ending on asOf.
 * - Quartile aggregates use active Rusty stores in the Plum report checklist.
 * - storeIds is used only to identify a focus store for row highlighting.
 */
export async function getQuartiles(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = "QTD";
    const requestedStoreIds = parseStoreIds(req.query.storeIds);
    const scoped = await resolveRustyScopedStoreIds(
      req,
      res,
      requestedStoreIds,
    );
    if (!scoped) return;

    const focusStoreId =
      requestedStoreIds && requestedStoreIds.length === 1
        ? requestedStoreIds[0]
        : scoped.storeIds.length === 1
          ? scoped.storeIds[0]
          : undefined;

    const checklistStoreIds = await getActiveRustyPlumStoreIds();
    const checklistStoreIdSet = new Set(checklistStoreIds);
    const highlightedStoreId =
      focusStoreId !== undefined && checklistStoreIdSet.has(focusStoreId)
        ? focusStoreId
        : undefined;

    const quartiles = await getRustyQuartiles(
      asOf,
      range,
      checklistStoreIds,
      highlightedStoreId,
    );
    return res.json({ brand: "rusty_taco", asOf, range, quartiles });
  } catch (err) {
    console.error("[rusty/quartiles]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/segments
 *
 * Query params: asOf, range (1D|1W|1M|3M), storeIds
 */
export async function getSegments(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const scoped = await resolveRustyScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const segments = await getRustySegments(asOf, range, scoped.storeIds);
    return res.json({ brand: "rusty_taco", asOf, range, segments });
  } catch (err) {
    console.error("[rusty/segments]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/royalty
 *
 * Query params:
 *   period (LAST_WEEK|WTD|MTD|QTD|YTD|4W|13W, optional default MTD)
 *   asOf (optional, YYYY-MM-DD; defaults to latest available business date)
 *   storeIds (optional, comma-separated store_id_num values)
 */
export async function getRoyalty(req: Request, res: Response) {
  try {
    const period = parseRoyaltyPeriod(req.query.period);
    if (!period) {
      return res.status(400).json({
        error: "bad_request",
        detail: "period must be one of: LAST_WEEK, WTD, MTD, QTD, YTD, 4W, 13W",
      });
    }

    const asOf = parseOptionalAsOf(req.query.asOf);
    if (req.query.asOf !== undefined && !asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }

    const scoped = await resolveRustyScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const data = await getRustyRoyalty({
      period,
      asOf: asOf ?? undefined,
      storeIds: scoped.storeIds,
    });
    return res.json(data);
  } catch (err) {
    console.error("[rusty/royalty]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/weekly-summary
 *
 * Query params:
 *   weeks (1..52, default: 12)
 *   asOf (optional, YYYY-MM-DD; defaults to latest available business date)
 */
export async function getWeeklySummary(req: Request, res: Response) {
  try {
    const weeks = parseWeeks(req.query.weeks, 12);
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

    const scoped = await resolveRustyPlumReportStoreScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const data = await getRustyWeeklySummary({
      weeks,
      asOf: asOf ?? undefined,
      storeIds: scoped.storeIds,
    });
    return res.json(data);
  } catch (err) {
    console.error("[rusty/weekly-summary]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/weekly-stores
 *
 * Query params:
 *   asOf (optional, YYYY-MM-DD; defaults to latest available business date)
 */
export async function getWeeklyStores(req: Request, res: Response) {
  try {
    const asOf = parseOptionalAsOf(req.query.asOf);
    if (req.query.asOf !== undefined && !asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }

    const scoped = await resolveRustyPlumReportStoreScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const data = await getRustyWeeklyStores({
      asOf: asOf ?? undefined,
      storeIds: scoped.storeIds,
    });
    return res.json(data);
  } catch (err) {
    console.error("[rusty/weekly-stores]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/weekly-channel-mix
 *
 * Query params:
 *   weeks (1..52, default: 12)
 *   asOf (optional, YYYY-MM-DD; defaults to latest available business date)
 */
export async function getWeeklyChannelMix(req: Request, res: Response) {
  try {
    const weeks = parseWeeks(req.query.weeks, 12);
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

    const scoped = await resolveRustyPlumReportStoreScope(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const data = await getRustyWeeklyChannelMix({
      weeks,
      asOf: asOf ?? undefined,
      storeIds: scoped.storeIds,
    });
    return res.json(data);
  } catch (err) {
    console.error("[rusty/weekly-channel-mix]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/store-weekly-history
 *
 * Query params:
 *   storeId (required, numeric store key)
 *   weeks (1..52, default: 12)
 *   asOf (optional, YYYY-MM-DD; defaults to latest available business date)
 */
export async function getStoreWeeklyHistory(req: Request, res: Response) {
  try {
    const storeId = parseSingleStoreId(req.query.storeId);
    if (!storeId) {
      return res.status(400).json({
        error: "bad_request",
        detail: "storeId is required and must be a positive integer",
      });
    }

    const weeks = parseWeeks(req.query.weeks, 12);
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

    const scoped = await resolveRustyPlumReportStoreScope(req, res);
    if (!scoped) return;
    if (!scoped.storeIds.includes(storeId)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `storeId is outside your active Rusty report store scope: ${storeId}`,
      });
    }

    const data = await getRustyStoreWeeklyHistory({
      storeId,
      weeks,
      asOf: asOf ?? undefined,
      storeIds: scoped.storeIds,
    });
    if (!data) {
      return res.status(404).json({
        error: "not_found",
        detail: `No weekly history found for storeId=${storeId}`,
      });
    }

    return res.json(data);
  } catch (err) {
    console.error("[rusty/store-weekly-history]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/catering/customers
 *
 * Query params:
 *   timeRange (1M|3M|6M|1Y)
 *   customerType (all|corporate|individual)
 */
export async function getCateringCustomers(req: Request, res: Response) {
  try {
    const asOf = parseCateringAsOf(req.query.asOf);
    if (!asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }

    const timeRange = parseCateringTimeRange(req.query.timeRange);
    if (!timeRange) {
      return res.status(400).json({
        error: "bad_request",
        detail: "timeRange must be one of: 1M, 3M, 6M, 1Y",
      });
    }

    const customerType = parseCateringCustomerType(req.query.customerType);
    if (!customerType) {
      return res.status(400).json({
        error: "bad_request",
        detail: "customerType must be one of: all, corporate, individual",
      });
    }

    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    const customers = await getRustyCateringCustomers({
      timeRange,
      customerType,
      asOf,
    });
    return res.json({ asOf, customers });
  } catch (err) {
    console.error("[rusty/catering/customers]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/catering/kpis
 *
 * Query params:
 *   timeRange (1M|3M|6M|1Y)
 */
export async function getCateringKpis(req: Request, res: Response) {
  try {
    const asOf = parseCateringAsOf(req.query.asOf);
    if (!asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }

    const timeRange = parseCateringTimeRange(req.query.timeRange);
    if (!timeRange) {
      return res.status(400).json({
        error: "bad_request",
        detail: "timeRange must be one of: 1M, 3M, 6M, 1Y",
      });
    }

    const customerType = parseCateringCustomerType(req.query.customerType);
    if (!customerType) {
      return res.status(400).json({
        error: "bad_request",
        detail: "customerType must be one of: all, corporate, individual",
      });
    }

    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    const kpis = await getRustyCateringKpis({ timeRange, customerType, asOf });
    return res.json({ asOf, kpis });
  } catch (err) {
    console.error("[rusty/catering/kpis]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/catering/fees
 */
export async function getCateringFees(req: Request, res: Response) {
  try {
    const asOf = parseCateringAsOf(req.query.asOf);
    if (!asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }
    const timeRange = parseCateringTimeRange(req.query.timeRange) ?? "3M";

    const scoped = await resolveRustyScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!scoped) return;

    const fees = await getRustyCateringFees({
      storeIds: scoped.storeIds,
      asOf,
      timeRange,
    });
    return res.json({ asOf, fees });
  } catch (err) {
    console.error("[rusty/catering/fees]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/catering/flow
 */
export async function getCateringFlow(req: Request, res: Response) {
  try {
    const asOf = parseCateringAsOf(req.query.asOf);
    if (!asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }

    const timeRange = parseCateringTimeRange(req.query.timeRange) ?? "3M";
    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    const flow = await getRustyCateringFlow({
      storeIds: scoped.storeIds,
      asOf,
      timeRange,
    });
    return res.json({ asOf, flow });
  } catch (err) {
    console.error("[rusty/catering/flow]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/catering/validation
 */
export async function getCateringValidation(req: Request, res: Response) {
  try {
    const asOf = parseCateringAsOf(req.query.asOf);
    if (!asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }

    const timeRange = parseCateringTimeRange(req.query.timeRange) ?? "3M";
    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    const validation = await getRustyCateringValidation({
      storeIds: scoped.storeIds,
      asOf,
      timeRange,
    });
    return res.json({ asOf, validation });
  } catch (err) {
    console.error("[rusty/catering/validation]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/catering/geocoded
 */
export async function getCateringGeocoded(req: Request, res: Response) {
  try {
    const asOf = parseCateringAsOf(req.query.asOf);
    if (!asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }

    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    const timeRange = parseCateringTimeRange(req.query.timeRange) ?? "3M";
    const deliveries = await getRustyCateringGeocoded({
      storeIds: scoped.storeIds,
      asOf,
      timeRange,
    });
    return res.json({ asOf, deliveries });
  } catch (err) {
    console.error("[rusty/catering/geocoded]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/catering/cohorts
 *
 * Returns 12-month rolling cohort retention from catering_customers.
 */
export async function getCateringCohorts(req: Request, res: Response) {
  try {
    const asOf = parseCateringAsOf(req.query.asOf);
    if (!asOf) {
      return res.status(400).json({
        error: "bad_request",
        detail: "asOf must be YYYY-MM-DD",
      });
    }

    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    const cohorts = await getRustyCateringCohorts({ asOf });
    return res.json({ asOf, cohorts });
  } catch (err) {
    console.error("[rusty/catering/cohorts]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/franchisee-scorecard
 *
 * Query params:
 *   asOf (YYYY-MM-DD)
 *   storeId (store_id_num)
 *   period (WTD|PTD|QTD|YTD)
 *   peerType (system_avg|all_comp|similar_sqft|net_sales_quartile|labor_hours_quartile|cogs_quartile)
 */
export async function getFranchiseeScorecard(req: Request, res: Response) {
  try {
    const asOf = requireAsOfNotAfterYesterday(req, res);
    if (!asOf) return;

    const storeId = parseSingleStoreId(req.query.storeId);
    if (!storeId) {
      return res.status(400).json({
        error: "bad_request",
        detail: "storeId is required and must be a positive integer",
      });
    }

    const period = parseScorecardPeriod(req.query.period);
    if (!period) {
      return res.status(400).json({
        error: "bad_request",
        detail: "period must be one of: WTD, PTD, QTD, YTD",
      });
    }

    const peerType = parseScorecardPeerType(req.query.peerType);
    if (!peerType) {
      return res.status(400).json({
        error: "bad_request",
        detail:
          "peerType must be one of: system_avg, all_comp, similar_sqft, net_sales_quartile, labor_hours_quartile, cogs_quartile",
      });
    }

    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    if (!scoped.storeIds.includes(storeId)) {
      return res.status(403).json({
        error: "forbidden",
        detail: "requested storeId is outside your store scope",
      });
    }

    const brandStores = await getBrandStoreMetadata(RUSTY_BRAND_KEY);
    const brandStoreIds = [
      ...new Set(
        brandStores
          .map((store) => normalizeStoreIdNum(store.store_key))
          .filter((storeIdNum): storeIdNum is number => storeIdNum !== null),
      ),
    ].sort((a, b) => a - b);
    if (brandStoreIds.length === 0) {
      return res.status(400).json({
        error: "bad_request",
        detail: "no active brand stores found for franchisee scorecard peers",
      });
    }
    if (!brandStoreIds.includes(storeId)) {
      return res.status(403).json({
        error: "forbidden",
        detail: "requested storeId is not an active Rusty Taco store",
      });
    }

    const payload = await getRustyFranchiseeScorecard({
      asOf,
      selectedStoreIdNum: storeId,
      selectedPeriod: period,
      peerScopeStoreIdNums: brandStoreIds,
      peerType,
    });
    if (!payload) {
      return res.status(404).json({
        error: "not_found",
        detail: `store not found for storeId=${storeId}`,
      });
    }

    return res.json(payload);
  } catch (err) {
    console.error("[rusty/franchisee-scorecard]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/franchisee-scorecard/stores
 *
 * Returns only stores selectable in Franchisee Score Card:
 * user-accessible Rusty stores intersected with the Plum checklist.
 */
export async function listFranchiseeScorecardStores(
  req: Request,
  res: Response,
) {
  try {
    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    const settings = await getRustyPlumSettings();
    const checklistStoreIds = resolveEffectiveRustyPlumStoreIds({
      availableStoreIds: scoped.storeIds,
      storeMode: settings.storeMode,
      selectedStoreIds: settings.selectedStoreIds,
    });
    if (checklistStoreIds.length === 0) {
      return res.json({ brand: RUSTY_BRAND_KEY, stores: [] });
    }

    const checklistSet = new Set(checklistStoreIds);
    const brandStores = await getBrandStoreMetadata(RUSTY_BRAND_KEY);
    const seen = new Set<number>();
    const stores = brandStores
      .map((store) => {
        const storeIdNum = normalizeStoreIdNum(store.store_key);
        if (storeIdNum === null) return null;
        if (!checklistSet.has(storeIdNum)) return null;
        if (seen.has(storeIdNum)) return null;
        seen.add(storeIdNum);
        return {
          storeIdNum,
          label: `${store.display_name} (#${storeIdNum})`,
        };
      })
      .filter(
        (row): row is { storeIdNum: number; label: string } => row !== null,
      )
      .sort((a, b) => a.storeIdNum - b.storeIdNum);

    return res.json({ brand: RUSTY_BRAND_KEY, stores });
  } catch (err) {
    console.error("[rusty/franchisee-scorecard/stores]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/stores
 *
 * Returns distinct stores that have data in the last 90 days.
 * Query params: asOf
 */
export async function listStores(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;
    const allowedStoreIdSet = new Set(scoped.storeIds);

    const stores = await getRustyStores(asOf);
    const filteredStores = stores.filter((store) =>
      allowedStoreIdSet.has(Number(store.storeIdNum)),
    );
    return res.json({ brand: RUSTY_BRAND_KEY, stores: filteredStores });
  } catch (err) {
    console.error("[rusty/stores]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/hourly-sales
 *
 * Query params:
 *   asOf   (YYYY-MM-DD, required)
 *   store  ("ALL" or store_id_num, optional default ALL)
 *   period (WTD|PTD|QTD|YTD, optional default WTD)
 */
export async function getHourlySales(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;

    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    const rawStore = String(
      Array.isArray(req.query.store)
        ? req.query.store[0]
        : (req.query.store ?? "ALL"),
    )
      .trim()
      .toUpperCase();

    const selectedStoreIdNum =
      rawStore === "ALL" ? null : parseSingleStoreId(rawStore);
    if (rawStore !== "ALL" && selectedStoreIdNum === null) {
      return res.status(400).json({
        error: "bad_request",
        detail: "store must be ALL or a positive integer store id",
      });
    }
    if (
      selectedStoreIdNum !== null &&
      !scoped.storeIds.includes(selectedStoreIdNum)
    ) {
      return res.status(403).json({
        error: "forbidden",
        detail: `unauthorized store selection: ${selectedStoreIdNum}`,
      });
    }

    const period = parseRustyHourlyPeriod(req.query.period);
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
    const payload = await getRustyHourlySales({
      asOf,
      period,
      ...(weekday === undefined ? {} : { weekday: Number(weekday) }),
      allowedStoreIdNums: scoped.storeIds,
      selectedStoreIdNum,
    });

    return res.json({
      ...payload,
      store: selectedStoreIdNum === null ? "ALL" : String(selectedStoreIdNum),
    });
  } catch (err) {
    console.error("[rusty/hourly-sales]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/export/daily-sales-traffic/stores
 *
 * Lists accessible Rusty stores with export selector metadata.
 */
export async function listDailySalesTrafficExportStores(
  req: Request,
  res: Response,
) {
  const rawAsOf = Array.isArray(req.query.asOf)
    ? req.query.asOf[0]
    : req.query.asOf;
  const asOf = typeof rawAsOf === "string" ? rawAsOf.trim() : "";
  if (!isYMD(asOf)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "asOf is required (YYYY-MM-DD)",
    });
  }
  if (asOf < RUSTY_EXPORT_MIN_DATE) {
    return res.status(400).json({
      error: "bad_request",
      detail: `asOf cannot be earlier than ${RUSTY_EXPORT_MIN_DATE}`,
    });
  }

  const scoped = await resolveRustyScopedStoreIds(req, res);
  if (!scoped) return;

  try {
    const stores = await listRustyDailySalesTrafficExportStores({
      asOf,
      allowedStoreIds: scoped.storeIds,
    });
    return res.status(200).json({
      brand: RUSTY_BRAND_KEY,
      asOf,
      activeWindowDays: 14,
      stores,
    });
  } catch (err) {
    console.error("[rusty/export/daily-sales-traffic/stores]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * POST /rusty/export/daily-sales-traffic
 *
 * Exports source-selected daily sales and authoritative traffic as CSV.
 * Verified sales-bearing Plum traffic gaps fall back to serving check counts.
 */
export async function exportDailySalesTrafficCsv(req: Request, res: Response) {
  const canDeliver = createAccessDeliveryGuard(req);
  const body = (req.body || {}) as {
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
  if (startDate < RUSTY_EXPORT_MIN_DATE || endDate < RUSTY_EXPORT_MIN_DATE) {
    return res.status(400).json({
      error: "bad_request",
      detail: `startDate and endDate cannot be earlier than ${RUSTY_EXPORT_MIN_DATE}`,
    });
  }

  const storeIds = parseStoreIdsFromBody(body.storeIds);
  if (storeIds === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds must be an array of positive integers",
    });
  }
  if (body.storeIds !== undefined && storeIds && storeIds.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds resolved to empty selection",
    });
  }

  const columns = parseDailySalesTrafficExportColumns(body.columns);
  if (columns === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: `columns must be one or more of: ${DAILY_SALES_TRAFFIC_EXPORT_COLUMNS.join(", ")}`,
    });
  }
  if (body.columns !== undefined && columns && columns.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "columns resolved to empty selection",
    });
  }

  const scoped = await resolveRustyScopedStoreIds(
    req,
    res,
    storeIds ?? undefined,
  );
  if (!scoped) return;

  try {
    const selectedColumns =
      columns && columns.length > 0
        ? columns
        : [...DAILY_SALES_TRAFFIC_EXPORT_COLUMNS];
    const result = await buildRustyDailySalesTrafficCsv({
      startDate,
      endDate,
      storeIds: scoped.storeIds,
      columns: selectedColumns,
    });
    const filename = `Rusty_Taco_Daily_Sales_Traffic_${startDate}_to_${endDate}.csv`;

    if (!(await canDeliver(res))) return;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("X-Export-Row-Count", String(result.rowCount));
    return res.status(200).send(result.csv);
  } catch (err) {
    console.error("[rusty/export/daily-sales-traffic]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * POST /rusty/plum/daily-sales-report
 *
 * Returns source-selected daily store sales with active audited historical
 * overrides applied per metric.
 */
export async function runPlumDailySalesReport(req: Request, res: Response) {
  const body = (req.body || {}) as { busi_date?: unknown; storeIds?: unknown };
  const raw = typeof body.busi_date === "string" ? body.busi_date.trim() : "";
  if (!raw) {
    return res.status(400).json({
      error: "bad_request",
      detail: "busi_date is required (MM/DD/YYYY or YYYY-MM-DD)",
    });
  }
  // Normalise to YYYY-MM-DD
  let busiDateIso: string;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    busiDateIso = raw;
  } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
    busiDateIso = `${raw.slice(6, 10)}-${raw.slice(0, 2)}-${raw.slice(3, 5)}`;
  } else {
    return res.status(400).json({
      error: "bad_request",
      detail: "invalid busi_date format (use MM/DD/YYYY or YYYY-MM-DD)",
    });
  }

  const storeIds = parseStoreIdsFromBody(body.storeIds);
  if (storeIds === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds must be an array of positive integers",
    });
  }
  if (body.storeIds !== undefined && storeIds && storeIds.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds resolved to empty selection",
    });
  }
  const scoped = await resolveRustyPlumAdminScope(
    req,
    res,
    storeIds ?? undefined,
  );
  if (!scoped) return;

  try {
    const rows = await getRustyAuthoritativeDailySalesTrafficForDates(
      busiDateIso,
      busiDateIso,
      scoped.storeIds,
    );

    const stores = rows.map((r) => ({
      ssPK: r.store_id,
      store_id: r.store_key,
      org: "",
      busiDate: r.business_date,
      status_code: r.no_data ? "no_data" : "200",
      host_used: "neondb",
      action_used: "",
      url_used: "",
      net_sales: r.net_sales,
      gross_sales: r.gross_sales,
      net_sales_source_field: r.net_sales_source,
    }));

    return res.status(200).json({
      busiDate: busiDateIso,
      stores,
      generatedAt: new Date().toISOString(),
      reportType: "plum_daily_store_sales",
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * POST /rusty/plum/daily-flash-report
 *
 * Returns source-selected daily store sales with active audited historical
 * overrides applied (same as daily-sales-report, kept for route compatibility).
 */
export async function runPlumDailyFlashReport(req: Request, res: Response) {
  const body = (req.body || {}) as { busi_date?: unknown; storeIds?: unknown };
  const raw = typeof body.busi_date === "string" ? body.busi_date.trim() : "";
  if (!raw) {
    return res.status(400).json({
      error: "bad_request",
      detail: "busi_date is required (MM/DD/YYYY or YYYY-MM-DD)",
    });
  }
  let busiDateIso: string;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    busiDateIso = raw;
  } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
    busiDateIso = `${raw.slice(6, 10)}-${raw.slice(0, 2)}-${raw.slice(3, 5)}`;
  } else {
    return res.status(400).json({
      error: "bad_request",
      detail: "invalid busi_date format (use MM/DD/YYYY or YYYY-MM-DD)",
    });
  }

  const storeIds = parseStoreIdsFromBody(body.storeIds);
  if (storeIds === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds must be an array of positive integers",
    });
  }
  if (body.storeIds !== undefined && storeIds && storeIds.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds resolved to empty selection",
    });
  }
  const scoped = await resolveRustyPlumAdminScope(
    req,
    res,
    storeIds ?? undefined,
  );
  if (!scoped) return;

  try {
    const rows = await getRustyAuthoritativeDailySalesTrafficForDates(
      busiDateIso,
      busiDateIso,
      scoped.storeIds,
    );

    const stores = rows.map((r) => ({
      ssPK: r.store_id,
      store_id: r.store_key,
      org: "",
      busiDate: r.business_date,
      status_code: r.no_data ? "no_data" : "200",
      host_used: "neondb",
      action_used: "",
      url_used: "",
      net_sales: r.net_sales,
      gross_sales: r.gross_sales,
      net_sales_source_field: r.net_sales_source,
    }));

    return res.status(200).json({
      busiDate: busiDateIso,
      stores,
      generatedAt: new Date().toISOString(),
      reportType: "plum_daily_store_sales",
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * POST /rusty/plum/daily-labor-report
 *
 * Returns Plum daily store labor from the plum_daily_store_labor DB table.
 */
export async function runPlumDailyLaborReport(req: Request, res: Response) {
  const body = (req.body || {}) as { busi_date?: unknown; storeIds?: unknown };
  const raw = typeof body.busi_date === "string" ? body.busi_date.trim() : "";
  if (!raw) {
    return res.status(400).json({
      error: "bad_request",
      detail: "busi_date is required (MM/DD/YYYY or YYYY-MM-DD)",
    });
  }

  let busiDateIso: string;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    busiDateIso = raw;
  } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
    busiDateIso = `${raw.slice(6, 10)}-${raw.slice(0, 2)}-${raw.slice(3, 5)}`;
  } else {
    return res.status(400).json({
      error: "bad_request",
      detail: "invalid busi_date format (use MM/DD/YYYY or YYYY-MM-DD)",
    });
  }

  const storeIds = parseStoreIdsFromBody(body.storeIds);
  if (storeIds === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds must be an array of positive integers",
    });
  }
  if (body.storeIds !== undefined && storeIds && storeIds.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds resolved to empty selection",
    });
  }

  const scoped = await resolveRustyScopedStoreIds(
    req,
    res,
    storeIds ?? undefined,
  );
  if (!scoped) return;

  try {
    const report = await buildPlumDailyLaborReport({
      brandKey: RUSTY_BRAND_KEY,
      businessDate: busiDateIso,
      storeIds: scoped.storeIds,
    });
    return res.status(200).json(report);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * GET /rusty/plum/labor-trend
 *
 * Returns historical daily labor trend + weekday aggregates for one store,
 * filtered to days where sales exists and is > 0.
 */
export async function getPlumLaborTrend(req: Request, res: Response) {
  const rawAsOf = Array.isArray(req.query.asOf)
    ? req.query.asOf[0]
    : req.query.asOf;
  const asOf = typeof rawAsOf === "string" ? rawAsOf.trim() : "";
  if (!asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "asOf is required (YYYY-MM-DD)",
    });
  }

  const storeId = parseSingleStoreId(req.query.storeId);
  if (!storeId) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeId is required (positive integer)",
    });
  }

  const rawWindowDays = Array.isArray(req.query.windowDays)
    ? req.query.windowDays[0]
    : req.query.windowDays;
  const parsedWindowDays =
    rawWindowDays === undefined
      ? 180
      : Number.parseInt(String(rawWindowDays).trim(), 10);
  const windowDays =
    Number.isFinite(parsedWindowDays) &&
    parsedWindowDays >= 7 &&
    parsedWindowDays <= 730
      ? parsedWindowDays
      : null;
  if (!windowDays) {
    return res.status(400).json({
      error: "bad_request",
      detail: "windowDays must be an integer between 7 and 730",
    });
  }

  const scoped = await resolveRustyScopedStoreIds(req, res, [storeId]);
  if (!scoped) return;

  try {
    const report = await buildPlumLaborTrend({
      brandKey: RUSTY_BRAND_KEY,
      storeId,
      asOf,
      windowDays,
    });
    return res.status(200).json(report);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * POST /rusty/plum/labor-trends
 *
 * Batch form of the labor trend endpoint. It preserves the single-store
 * contract while avoiding one HTTP request and two database queries per store.
 */
export async function getPlumLaborTrends(req: Request, res: Response) {
  const body = (req.body || {}) as {
    asOf?: unknown;
    windowDays?: unknown;
    storeIds?: unknown;
  };
  const asOf = typeof body.asOf === "string" ? body.asOf.trim() : "";
  if (!asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "asOf is required (YYYY-MM-DD)",
    });
  }

  const storeIds = parseStoreIdsFromBody(body.storeIds);
  if (storeIds === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds must be an array of positive integers",
    });
  }
  if (body.storeIds !== undefined && storeIds && storeIds.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds resolved to empty selection",
    });
  }

  const parsedWindowDays =
    body.windowDays === undefined
      ? 180
      : Number.parseInt(String(body.windowDays).trim(), 10);
  const windowDays =
    Number.isFinite(parsedWindowDays) &&
    parsedWindowDays >= 7 &&
    parsedWindowDays <= 730
      ? parsedWindowDays
      : null;
  if (!windowDays) {
    return res.status(400).json({
      error: "bad_request",
      detail: "windowDays must be an integer between 7 and 730",
    });
  }

  const scoped = await resolveRustyScopedStoreIds(
    req,
    res,
    storeIds ?? undefined,
  );
  if (!scoped) return;

  try {
    const report = await buildPlumLaborTrendBatch({
      brandKey: RUSTY_BRAND_KEY,
      storeIds: scoped.storeIds,
      asOf,
      windowDays,
    });
    return res.status(200).json(report);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * POST /rusty/plum/daily-flash-pdf
 *
 * Generates the source-selected Daily Sales Report PDF.
 */
export async function runPlumDailyFlashPdf(req: Request, res: Response) {
  const canDeliver = createAccessDeliveryGuard(req);
  const body = (req.body || {}) as {
    asOf?: unknown;
    busi_date?: unknown;
    storeIds?: unknown;
    systemScope?: unknown;
  };
  const rawDate =
    typeof body.asOf === "string" && body.asOf.trim()
      ? body.asOf.trim()
      : typeof body.busi_date === "string"
        ? body.busi_date.trim()
        : "";
  if (!rawDate) {
    return res.status(400).json({
      error: "bad_request",
      detail: "asOf is required (YYYY-MM-DD)",
    });
  }

  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
    ? rawDate
    : /^\d{2}\/\d{2}\/\d{4}$/.test(rawDate)
      ? `${rawDate.slice(6, 10)}-${rawDate.slice(0, 2)}-${rawDate.slice(3, 5)}`
      : "";
  if (!asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "invalid asOf format (use YYYY-MM-DD)",
    });
  }

  const storeIds = parseStoreIdsFromBody(body.storeIds);
  if (storeIds === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds must be an array of positive integers",
    });
  }
  if (body.storeIds !== undefined && storeIds && storeIds.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds resolved to empty selection",
    });
  }
  const systemScope = parseRustySystemScope(
    body.systemScope,
    res,
    storeIds ?? undefined,
  );
  if (systemScope === null) return;
  const scoped = await resolveRustyPlumAdminScope(
    req,
    res,
    storeIds ?? undefined,
  );
  if (!scoped) return;
  const populations = await resolveRustyDailySalesPopulations(
    scoped,
    storeIds ?? undefined,
    systemScope ?? "authorized",
  );
  const reportStoreIds = await restrictToActiveRustyPlumReportStores(
    populations.detailStoreIds,
  );
  if (reportStoreIds.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail:
        "Store filter resolves to zero active Rusty Plum report checklist stores",
    });
  }

  try {
    const data = await buildRustyPlumHybridDailyFlashData(
      asOf,
      reportStoreIds,
      populations.systemStoreIds,
    );
    const pdfBuffer = await generateDailyFlashPdf(data);
    const filename = `Rusty_Taco_Daily_Sales_Report_${asOf}.pdf`;
    if (!(await canDeliver(res))) return;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", pdfBuffer.length);
    return res.send(pdfBuffer);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(502).json({ error: "report_generation_failed", detail });
  }
}

/**
 * POST /rusty/plum/daily-traffic-pdf
 *
 * Generates the source-selected Daily Traffic Report PDF. Canonical POS
 * sales-bearing Plum traffic gaps use serving store-day check counts.
 */
export async function runPlumDailyTrafficPdf(req: Request, res: Response) {
  const canDeliver = createAccessDeliveryGuard(req);
  const body = (req.body || {}) as {
    asOf?: unknown;
    busi_date?: unknown;
    storeIds?: unknown;
    systemScope?: unknown;
  };
  const rawDate =
    typeof body.asOf === "string" && body.asOf.trim()
      ? body.asOf.trim()
      : typeof body.busi_date === "string"
        ? body.busi_date.trim()
        : "";
  if (!rawDate) {
    return res.status(400).json({
      error: "bad_request",
      detail: "asOf is required (YYYY-MM-DD)",
    });
  }

  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
    ? rawDate
    : /^\d{2}\/\d{2}\/\d{4}$/.test(rawDate)
      ? `${rawDate.slice(6, 10)}-${rawDate.slice(0, 2)}-${rawDate.slice(3, 5)}`
      : "";
  if (!asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "invalid asOf format (use YYYY-MM-DD)",
    });
  }

  const storeIds = parseStoreIdsFromBody(body.storeIds);
  if (storeIds === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds must be an array of positive integers",
    });
  }
  if (body.storeIds !== undefined && storeIds && storeIds.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds resolved to empty selection",
    });
  }
  const systemScope = parseRustySystemScope(
    body.systemScope,
    res,
    storeIds ?? undefined,
  );
  if (systemScope === null) return;
  const scoped = await resolveRustyPlumAdminScope(
    req,
    res,
    storeIds ?? undefined,
  );
  if (!scoped) return;
  const populations = await resolveRustyDailySalesPopulations(
    scoped,
    storeIds ?? undefined,
    systemScope ?? "authorized",
  );
  const reportStoreIds = await restrictToActiveRustyPlumReportStores(
    populations.detailStoreIds,
  );
  if (reportStoreIds.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail:
        "Store filter resolves to zero active Rusty Plum report checklist stores",
    });
  }

  try {
    const data = await buildRustyPlumHybridDailyTrafficFlashData(
      asOf,
      reportStoreIds,
      populations.systemStoreIds,
    );
    const pdfBuffer = await generateDailyFlashPdf(data, {
      title: "Rusty Taco Daily Traffic Report",
      valueFormat: "integer",
    });
    const filename = `Rusty_Taco_Daily_Traffic_Report_${asOf}.pdf`;
    if (!(await canDeliver(res))) return;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", pdfBuffer.length);
    return res.send(pdfBuffer);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(502).json({ error: "report_generation_failed", detail });
  }
}

/**
 * GET /rusty/plum/settings
 *
 * Returns global settings for the Rusty Plum daily sales dashboard.
 */
export async function getPlumSettings(req: Request, res: Response) {
  const scoped = await resolveRustyPlumAdminScope(req, res);
  if (!scoped) return;

  try {
    const settings = await getRustyPlumSettings();
    return res.status(200).json(settings);
  } catch (err) {
    console.error("[rusty/plum/settings/get]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * PUT /rusty/plum/settings
 *
 * Upserts global settings for the Rusty Plum daily sales dashboard.
 */
export async function putPlumSettings(req: Request, res: Response) {
  const scoped = await resolveRustyPlumAdminScope(req, res);
  if (!scoped) return;

  try {
    const settings = await saveRustyPlumSettings(req.body ?? {});
    void refreshRustyPlumScheduler("settings_saved");
    return res.status(200).json(settings);
  } catch (err) {
    if (err instanceof RustyPlumSettingsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: err.message,
      });
    }
    console.error("[rusty/plum/settings/put]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * PUT /rusty/plum/store-comp
 *
 * Updates comp flags for Rusty stores accessible to the current user.
 */
export async function putPlumStoreComp(req: Request, res: Response) {
  const scopedAdmin = await resolveRustyPlumAdminScope(req, res);
  if (!scopedAdmin) return;

  const updates = parseStoreCompUpdates(req.body ?? {});
  if (!updates || updates.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "stores must be a non-empty array of { storeIdNum, comp }",
    });
  }

  try {
    if (!scopedAdmin.authz.user.franchisee_id) {
      return res.status(403).json({ error: "forbidden" });
    }

    const accessible = await getUserAccessibleStores(
      scopedAdmin.authz.user.franchisee_id,
      RUSTY_BRAND_KEY,
    );
    const accessibleByIdNum = new Map<
      number,
      { id: number; store_key: string; display_name: string; comp: boolean }
    >();
    for (const store of accessible) {
      const idNum = normalizeStoreIdNum(store.store_key);
      if (idNum == null) continue;
      accessibleByIdNum.set(idNum, {
        id: store.id,
        store_key: store.store_key,
        display_name: store.display_name,
        comp: store.comp,
      });
    }

    const unknownIds = updates
      .map((u) => u.storeIdNum)
      .filter((id) => !accessibleByIdNum.has(id));
    if (unknownIds.length > 0) {
      return res.status(403).json({
        error: "forbidden",
        detail: `unknown or unauthorized storeIdNum values: ${unknownIds.join(", ")}`,
      });
    }

    const dbUpdates = updates.map((u) => ({
      storeId: accessibleByIdNum.get(u.storeIdNum)!.id,
      comp: u.comp,
    }));
    const updatedCount = await updateStoreCompFlags({
      brandKey: RUSTY_BRAND_KEY,
      updates: dbUpdates,
    });

    const refreshed = await getUserAccessibleStores(
      scopedAdmin.authz.user.franchisee_id,
      RUSTY_BRAND_KEY,
    );
    const stores = refreshed
      .map((store) => {
        const storeIdNum = normalizeStoreIdNum(store.store_key);
        if (storeIdNum == null) return null;
        return {
          storeIdNum,
          storeKey: store.store_key,
          displayName: store.display_name,
          comp: store.comp,
        };
      })
      .filter(
        (
          x,
        ): x is {
          storeIdNum: number;
          storeKey: string;
          displayName: string;
          comp: boolean;
        } => x !== null,
      )
      .sort((a, b) => a.storeIdNum - b.storeIdNum);

    return res.status(200).json({
      ok: true,
      updatedCount,
      stores,
    });
  } catch (err) {
    console.error("[rusty/plum/store-comp/put]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * POST /rusty/plum/manual-send
 *
 * Generates Plum-only daily report PDFs and emails configured recipients.
 */
export async function sendPlumManualReport(req: Request, res: Response) {
  const body = (req.body || {}) as {
    asOf?: unknown;
    storeIds?: unknown;
    systemScope?: unknown;
    recipient?: unknown;
  };
  const rawAsOf = typeof body.asOf === "string" ? body.asOf.trim() : "";
  if (!rawAsOf) {
    return res.status(400).json({
      error: "bad_request",
      detail: "asOf is required (YYYY-MM-DD)",
    });
  }

  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(rawAsOf)
    ? rawAsOf
    : /^\d{2}\/\d{2}\/\d{4}$/.test(rawAsOf)
      ? `${rawAsOf.slice(6, 10)}-${rawAsOf.slice(0, 2)}-${rawAsOf.slice(3, 5)}`
      : "";
  if (!asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "invalid asOf format (use YYYY-MM-DD)",
    });
  }

  const storeIds = parseStoreIdsFromBody(body.storeIds);
  if (storeIds === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: "storeIds must be an array of positive integers",
    });
  }
  const systemScope = parseRustySystemScope(
    body.systemScope,
    res,
    storeIds ?? undefined,
  );
  if (systemScope === null) return;
  const scoped = await resolveRustyPlumAdminScope(
    req,
    res,
    storeIds ?? undefined,
  );
  if (!scoped) return;
  const requestedByUserId = auditUser(req, scoped.authz.user).id;

  try {
    const populations = await resolveRustyDailySalesPopulations(
      scoped,
      storeIds ?? undefined,
      systemScope ?? "authorized",
    );
    const payload = await sendRustyPlumManualReportEmail({
      asOf,
      requestedByUserId,
      storeIds: populations.detailStoreIds,
      systemStoreIds: populations.systemStoreIds,
      recipient:
        typeof body.recipient === "string" ? body.recipient.trim() : undefined,
    });
    return res.status(200).json(payload);
  } catch (err) {
    if (err instanceof RustyPlumManualSendError) {
      return res.status(err.statusCode).json({
        error: "manual_send_failed",
        detail: err.message,
      });
    }
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(502).json({ error: "manual_send_failed", detail });
  }
}

/**
 * GET /rusty/plum/runs
 *
 * Returns recent Rusty Plum delivery runs.
 */
export async function getPlumRuns(req: Request, res: Response) {
  const scoped = await resolveRustyPlumAdminScope(req, res);
  if (!scoped) return;

  const rawLimit = req.query.limit;
  const limit =
    typeof rawLimit === "string" ? Number.parseInt(rawLimit, 10) : 10;
  const safeLimit =
    Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : 10;

  try {
    const runs = await listRustyPlumReportRuns(safeLimit);
    return res.status(200).json({ runs });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * GET /rusty/plum/ingestion-settings
 *
 * Returns Plum ingestion scheduler settings for the requested brand.
 */
export async function getPlumIngestionSettings(req: Request, res: Response) {
  try {
    const brandKey = parsePlumIngestionBrandKey(req.query.brandKey);
    const authz = await authorizePlumIngestionAdmin(req, res, brandKey);
    if (!authz) return;
    const settings = await getPlumIngestionSettingsForBrand(brandKey);
    return res.status(200).json(settings);
  } catch (err) {
    if (err instanceof RustyPlumIngestionValidationError) {
      return res
        .status(400)
        .json({ error: "bad_request", detail: err.message });
    }
    console.error("[rusty/plum/ingestion-settings/get]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * PUT /rusty/plum/ingestion-settings
 *
 * Upserts Plum ingestion scheduler settings for the requested brand.
 */
export async function putPlumIngestionSettings(req: Request, res: Response) {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const brandKey = parsePlumIngestionBrandKey(
      req.query.brandKey ?? body.brandKey,
    );
    const authz = await authorizePlumIngestionAdmin(req, res, brandKey);
    if (!authz) return;
    const settings = await savePlumIngestionSettingsForBrand({
      brandKey,
      rawBody: req.body ?? {},
      updatedByUserId: auditUser(req, authz.user).id,
    });
    void refreshPlumIngestionScheduler("settings_saved");
    return res.status(200).json(settings);
  } catch (err) {
    if (err instanceof RustyPlumIngestionValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: err.message,
      });
    }
    console.error("[rusty/plum/ingestion-settings/put]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * GET /rusty/plum/ingestion-runs
 *
 * Returns recent Plum ingestion runs for the requested brand.
 */
export async function getPlumIngestionRuns(req: Request, res: Response) {
  const rawLimit = req.query.limit;
  const limit =
    typeof rawLimit === "string" ? Number.parseInt(rawLimit, 10) : 10;
  const safeLimit =
    Number.isFinite(limit) && limit > 0 ? Math.min(limit, 1000) : 10;
  const rawTriggerType =
    typeof req.query.triggerType === "string"
      ? req.query.triggerType.trim()
      : "";
  const triggerType =
    rawTriggerType === "manual" ||
    rawTriggerType === "scheduled" ||
    rawTriggerType === "dry_run"
      ? rawTriggerType
      : undefined;

  try {
    const brandKey = parsePlumIngestionBrandKey(req.query.brandKey);
    const authz = await authorizePlumIngestionAdmin(req, res, brandKey);
    if (!authz) return;
    const [runs, invoiceRuns, salesAnomalies, laborSummaries] =
      await Promise.all([
        listPlumIngestionRunsForBrand(brandKey, safeLimit, triggerType),
        triggerType
          ? Promise.resolve([])
          : listPlumInvoiceIngestionRunsForBrand(brandKey, safeLimit),
        triggerType
          ? Promise.resolve([])
          : listPlumIngestionSalesAnomaliesForBrand(brandKey, 100),
        triggerType
          ? Promise.resolve([])
          : listPlumLaborIngestionSummariesForBrand(brandKey, safeLimit),
      ]);
    const runIds = runs.map((run) => run.id);
    const [sourceSteps, itemMappingRuns] = await Promise.all([
      listPosIngestionRunSteps(runIds),
      brandKey === "dunn_brothers"
        ? listMappingRuns(safeLimit, runIds)
        : Promise.resolve([]),
    ]);
    return res.status(200).json({
      runs,
      invoiceRuns,
      salesAnomalies,
      laborSummaries,
      sourceSteps,
      itemMappingRuns,
    });
  } catch (err) {
    if (err instanceof RustyPlumIngestionValidationError) {
      return res
        .status(400)
        .json({ error: "bad_request", detail: err.message });
    }
    console.error("[rusty/plum/ingestion-runs/get]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

export async function getDunnItemMappingReview(req: Request, res: Response) {
  try {
    const authz = await authorizePlumIngestionAdmin(req, res, "dunn_brothers");
    if (!authz) return;
    const runId = Number(req.params.id);
    const { code, q = "" } = req.query;
    if (
      !Number.isSafeInteger(runId) ||
      runId < 1 ||
      typeof code !== "string" ||
      !/^\d{1,60}$/.test(code) ||
      typeof q !== "string" ||
      q.length > 300
    ) {
      return res
        .status(400)
        .json({
          error: "bad_request",
          detail: "Invalid mapping review request.",
        });
    }
    const review = await getMappingReviewEvidence(runId, code, q.trim());
    if (!review)
      return res
        .status(404)
        .json({
          error: "not_found",
          detail: "This product is no longer awaiting review in this run.",
        });
    return res.status(200).json(review);
  } catch (error) {
    console.error("[dunn/plum/item-mappings/review/get]", error);
    return res
      .status(500)
      .json({
        error: "internal_error",
        detail: "Could not load the Plum items for review.",
      });
  }
}

function isMappingCandidate(value: unknown): value is Candidate {
  if (!value || typeof value !== "object") return false;
  const { itemId, buttonName } = value as Partial<Candidate>;
  return (
    typeof itemId === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(itemId) &&
    typeof buttonName === "string" &&
    !!buttonName.trim() &&
    buttonName.length <= 300
  );
}

export async function reviewDunnItemMapping(req: Request, res: Response) {
  try {
    const authz = await authorizePlumIngestionAdmin(req, res, "dunn_brothers");
    if (!authz) return;
    const runId = Number(req.params.id);
    const { code, candidates, itemId, buttonName } = req.body ?? {};
    const selections: unknown =
      candidates === undefined ? [{ itemId, buttonName }] : candidates;
    if (
      !Number.isSafeInteger(runId) ||
      runId < 1 ||
      typeof code !== "string" ||
      !/^\d{1,60}$/.test(code) ||
      !Array.isArray(selections) ||
      !selections.length ||
      !selections.every(isMappingCandidate)
    ) {
      return res
        .status(400)
        .json({
          error: "bad_request",
          detail: "Choose at least one Plum item from the review.",
        });
    }
    await approveMapping(
      runId,
      code,
      selections,
      String(auditUser(req, authz.user).id),
    );
    return res.sendStatus(204);
  } catch (error) {
    if (error instanceof MappingReviewError) {
      return res
        .status(409)
        .json({ error: "mapping_conflict", detail: error.message });
    }
    console.error("[dunn/plum/item-mappings/review]", error);
    return res
      .status(500)
      .json({ error: "internal_error", detail: "Could not save the mapping." });
  }
}

/** GET /rusty/plum/source-routing */
export async function getRustyPosSourceRouting(req: Request, res: Response) {
  const scoped = await resolveRustyPlumAdminScope(req, res);
  if (!scoped) return;

  try {
    const routes = await listPosStoreSourceRouting(RUSTY_BRAND_KEY);
    return res.status(200).json({ routes });
  } catch (err) {
    console.error("[rusty/plum/source-routing/get]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * POST /rusty/plum/ingestion-sales-anomalies/:id/resolve
 *
 * Marks a closed-store sales flag as resolved.
 */
export async function resolvePlumIngestionSalesAnomaly(
  req: Request,
  res: Response,
) {
  const anomalyId = Number.parseInt(String(req.params.id ?? ""), 10);

  try {
    const brandKey = parsePlumIngestionBrandKey(req.query.brandKey);
    const scoped = await resolvePlumAdminScope(req, res, brandKey);
    if (!scoped) return;
    const anomaly = await resolvePlumIngestionSalesAnomalyForBrand(
      brandKey,
      anomalyId,
    );
    if (!anomaly) {
      return res.status(404).json({
        error: "not_found",
        detail: "sales anomaly not found",
      });
    }
    return res.status(200).json(anomaly);
  } catch (err) {
    if (err instanceof RustyPlumIngestionValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: err.message,
      });
    }
    console.error("[rusty/plum/ingestion-sales-anomalies/resolve]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * POST /rusty/plum/manual-ingestion
 *
 * Creates a pending manual ingestion run for a specific business date.
 */
export async function runPlumManualIngestion(req: Request, res: Response) {
  const body = (req.body || {}) as {
    brandKey?: unknown;
    targetDate?: unknown;
  };
  const targetDate =
    typeof body.targetDate === "string" ? body.targetDate.trim() : "";

  try {
    const brandKey = parsePlumIngestionBrandKey(
      req.query.brandKey ?? body.brandKey,
    );
    const authz = await authorizePlumIngestionAdmin(req, res, brandKey);
    if (!authz) return;
    const run = await queuePlumManualIngestion({
      brandKey,
      targetDate,
      requestedByUserId: auditUser(req, authz.user).id,
    });
    return res.status(200).json({ ok: true, run });
  } catch (err) {
    if (err instanceof RustyPlumIngestionValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: err.message,
      });
    }
    console.error("[rusty/plum/manual-ingestion/post]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * POST /rusty/plum/manual-dry-ingestion
 *
 * Runs the same Rusty dry-ingestion path used by the scheduler. It does not
 * generate invoices or send the daily report.
 */
export async function runPlumManualDryIngestion(req: Request, res: Response) {
  const scoped = await resolveRustyPlumAdminScope(req, res);
  if (!scoped) return;
  const body = (req.body || {}) as { targetDate?: unknown };
  const targetDate =
    typeof body.targetDate === "string" ? body.targetDate.trim() : "";

  try {
    const run = await queueRustyPlumManualDryRun({
      targetDate,
      requestedByUserId: auditUser(req, scoped.authz.user).id,
    });
    return res.status(200).json({ ok: true, run });
  } catch (err) {
    if (err instanceof RustyPlumIngestionValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: err.message,
      });
    }
    console.error("[rusty/plum/manual-dry-ingestion/post]", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/**
 * GET /rusty/franchisee-dashboard
 *
 * Query params:
 *   asOf   (YYYY-MM-DD, defaults to latest business date)
 *   range  (1W | 1M | 3M | YTD | 1Y, default: 1M)
 *   storeId (optional single store filter)
 */
export async function getFranchiseeDashboard(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;

    const range = String(req.query.range ?? "1M");
    const requestedStoreId = parseSingleStoreId(req.query.storeId);

    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    // If a specific store is requested, verify it's within scope
    let storeIds = scoped.storeIds;
    if (requestedStoreId !== null) {
      if (!storeIds.includes(requestedStoreId)) {
        return res.status(403).json({
          error: "forbidden",
          detail: "requested storeId is outside your store scope",
        });
      }
      storeIds = [requestedStoreId];
    }

    const data = await getRustyFranchiseeDashboard({ asOf, range, storeIds });
    return res.json(data);
  } catch (err) {
    console.error("[rusty/franchisee-dashboard]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/franchisee-traffic
 *
 * Returns INRIX vehicle traffic tiles for a single store so the frontend
 * can render the heatmap and switch between time periods without an extra
 * round-trip.
 *
 * Query params:
 *   storeId  (required — numeric store key)
 */
export async function getFranchiseeTraffic(req: Request, res: Response) {
  try {
    const requestedStoreId = parseSingleStoreId(req.query.storeId);
    if (requestedStoreId === null) {
      return res
        .status(400)
        .json({ error: "bad request", detail: "storeId is required" });
    }

    const scoped = await resolveRustyScopedStoreIds(req, res);
    if (!scoped) return;

    if (!scoped.storeIds.includes(requestedStoreId)) {
      return res.status(403).json({
        error: "forbidden",
        detail: "requested storeId is outside your store scope",
      });
    }

    const tiles = await getRustyFranchiseeTraffic({
      storeId: requestedStoreId,
    });
    return res.json({ storeId: requestedStoreId, tiles });
  } catch (err) {
    console.error("[rusty/franchisee-traffic]", err);
    return res.status(500).json({ error: "internal error" });
  }
}
