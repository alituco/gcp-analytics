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
} from "../services/plum/rustyPlumProxy.service";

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
export async function runPlumDailySalesReport(_req: Request, res: Response) {
  try {
    const payload = await runRustyPlumDailySalesReport();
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
