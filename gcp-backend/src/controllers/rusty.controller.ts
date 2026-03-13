/**
 * Rusty Taco controller — Express request handlers.
 *
 * All endpoints are prefixed with /rusty in the route file.
 * Query-param conventions follow the same pattern as dunn.controller.ts.
 */
import type { Request, Response } from "express";
import {
  getRustyDashboard,
  getRustyKpis,
  getRustyDailyTrend,
  getRustyTimeHorizons,
  getRustyLeaderboard,
  getRustySalesChannels,
  getRustyQuartiles,
  getRustySegments,
  getRustyStores,
} from "../services/rusty/rusty.service";
import {
  PlumProxyError,
  runRustyPlumDailySalesReport,
  runRustyPlumDailyFlashReport,
} from "../services/plum/rustyPlumProxy.service";
import { generateDailyFlashPdf } from "../services/reports/dailyFlash.template";
import { buildRustyPlumHybridDailyFlashData } from "../services/reports/rustyPlumDailyFlashHybrid.service";
import {
  getRustyPlumSettings,
  RustyPlumSettingsValidationError,
  saveRustyPlumSettings,
} from "../services/rusty/rustyPlumSettings.service";
import {
  RustyPlumManualSendError,
  listRustyPlumReportRuns,
  sendRustyPlumManualReportEmail,
} from "../services/rusty/rustyPlumManualSend.service";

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

function parseStoreIds(raw: unknown): number[] | undefined {
  if (!raw) return undefined;
  const str = Array.isArray(raw) ? raw.join(",") : String(raw);
  const ids = str
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !isNaN(n) && n > 0);
  return ids.length > 0 ? ids : undefined;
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

type AuthedRequest = Request & {
  auth?: {
    userId: number;
  };
};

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

    const data = await getRustyDashboard({
      asOf,
      storeIds: parseStoreIds(req.query.storeIds),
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
    const storeIds = parseStoreIds(req.query.storeIds);

    const kpis = await getRustyKpis(asOf, range, storeIds);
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
    const storeIds = parseStoreIds(req.query.storeIds);

    const dailyTrend = await getRustyDailyTrend(asOf, range, storeIds);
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
    const storeIds = parseStoreIds(req.query.storeIds);

    const timeHorizons = await getRustyTimeHorizons(asOf, storeIds);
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
    const storeIds = parseStoreIds(req.query.storeIds);

    const data = await getRustyLeaderboard(asOf, range, storeIds);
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
    const storeIds = parseStoreIds(req.query.storeIds);

    const salesChannels = await getRustySalesChannels(asOf, storeIds);
    return res.json({ brand: "rusty_taco", asOf, salesChannels });
  } catch (err) {
    console.error("[rusty/sales-channels]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /rusty/quartiles
 *
 * Query params: asOf, range (1D|1W|1M|3M), storeIds
 */
export async function getQuartiles(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const storeIds = parseStoreIds(req.query.storeIds);

    const quartiles = await getRustyQuartiles(asOf, range, storeIds);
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
    const storeIds = parseStoreIds(req.query.storeIds);

    const segments = await getRustySegments(asOf, range, storeIds);
    return res.json({ brand: "rusty_taco", asOf, range, segments });
  } catch (err) {
    console.error("[rusty/segments]", err);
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

    const stores = await getRustyStores(asOf);
    return res.json({ brand: "rusty_taco", stores });
  } catch (err) {
    console.error("[rusty/stores]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * POST /rusty/plum/daily-sales-report
 *
 * Runs host-side Plum session helper and returns fresh cookies/headers JSON.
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
  const busiDate = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? `${raw.slice(5, 7)}/${raw.slice(8, 10)}/${raw.slice(0, 4)}`
    : raw;
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(busiDate)) {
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

  try {
    const payload = await runRustyPlumDailySalesReport(busiDate, storeIds);
    return res.status(200).json(payload);
  } catch (err) {
    if (err instanceof PlumProxyError) {
      return res.status(err.statusCode).json({
        error: "plum_service_failed",
        detail: err.detail ?? err.message,
      });
    }
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(502).json({ error: "plum_service_failed", detail });
  }
}

/**
 * POST /rusty/plum/daily-flash-report
 *
 * Runs host-side Plum Daily Flash scraper flow and returns per-store scraped values.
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
  const busiDate = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? `${raw.slice(5, 7)}/${raw.slice(8, 10)}/${raw.slice(0, 4)}`
    : raw;
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(busiDate)) {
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

  try {
    const payload = await runRustyPlumDailyFlashReport(busiDate, storeIds);
    return res.status(200).json(payload);
  } catch (err) {
    if (err instanceof PlumProxyError) {
      return res.status(err.statusCode).json({
        error: "plum_service_failed",
        detail: err.detail ?? err.message,
      });
    }
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(502).json({ error: "plum_service_failed", detail });
  }
}

/**
 * POST /rusty/plum/daily-flash-pdf
 *
 * Generates a hybrid Daily Flash PDF:
 * - current week days + WTD sales from Plum scraper flow
 * - LY / PTD / QTD / YTD from serving-layer Daily Flash service
 */
export async function runPlumDailyFlashPdf(req: Request, res: Response) {
  const body = (req.body || {}) as {
    asOf?: unknown;
    busi_date?: unknown;
    storeIds?: unknown;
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

  try {
    const data = await buildRustyPlumHybridDailyFlashData(asOf, storeIds);
    const pdfBuffer = await generateDailyFlashPdf(data);
    const filename = `Rusty_Taco_Daily_Flash_Plumbased_${asOf}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", pdfBuffer.length);
    return res.send(pdfBuffer);
  } catch (err) {
    if (err instanceof PlumProxyError) {
      return res.status(err.statusCode).json({
        error: "plum_service_failed",
        detail: err.detail ?? err.message,
      });
    }
    const detail = err instanceof Error ? err.message : "unknown error";
    return res.status(502).json({ error: "plum_service_failed", detail });
  }
}

/**
 * GET /rusty/plum/settings
 *
 * Returns global settings for the Rusty Plum daily sales dashboard.
 */
export async function getPlumSettings(_req: Request, res: Response) {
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
  try {
    const settings = await saveRustyPlumSettings(req.body ?? {});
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
 * POST /rusty/plum/manual-send
 *
 * Generates Plum-hybrid daily flash PDF and emails configured recipients.
 */
export async function sendPlumManualReport(req: Request, res: Response) {
  const body = (req.body || {}) as { asOf?: unknown; storeIds?: unknown };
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

  const authed = req as AuthedRequest;
  const requestedByUserId =
    typeof authed.auth?.userId === "number" ? authed.auth.userId : null;

  try {
    const payload = await sendRustyPlumManualReportEmail({
      asOf,
      requestedByUserId,
      storeIds,
    });
    return res.status(200).json(payload);
  } catch (err) {
    if (err instanceof RustyPlumManualSendError) {
      return res.status(err.statusCode).json({
        error: "manual_send_failed",
        detail: err.message,
      });
    }
    if (err instanceof PlumProxyError) {
      return res.status(err.statusCode).json({
        error: "plum_service_failed",
        detail: err.detail ?? err.message,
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
