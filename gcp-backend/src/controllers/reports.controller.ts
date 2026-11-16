import { createAccessDeliveryGuard } from "../services/accessV2/delivery";
/**
 * Reports controller — generates downloadable PDF reports.
 */
import type { Request, Response } from "express";
import { buildDailyFlashData } from "../services/reports/dailyFlash.service";
import { generateDailyFlashPdf } from "../services/reports/dailyFlash.template";
import {
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
} from "../services/auth/authorization.service";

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

const RUSTY_BRAND_KEY = "rusty_taco";

async function resolveRustyScopedStoreIds(
  req: Request,
  res: Response,
  requestedStoreIds?: number[],
): Promise<number[] | null> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;

  const scoped = resolveScopedStoreIdNums(
    authz,
    RUSTY_BRAND_KEY,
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

// ── handlers ────────────────────────────────────────────────────────────────

/**
 * GET /reports/daily-flash
 *
 * Generates and returns a Daily Sales Flash PDF.
 *
 * Query params:
 *   asOf       YYYY-MM-DD (default: 2 days ago)
 *   storeIds   comma-separated store_id_num values (default: all)
 *
 * Returns: application/pdf
 */
export async function getDailyFlashPdf(req: Request, res: Response) {
  const canDeliver = createAccessDeliveryGuard(req);
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const storeIds = await resolveRustyScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    // 1. Fetch & shape data from Athena
    const data = await buildDailyFlashData(asOf, storeIds);

    // 2. Generate PDF buffer
    const pdfBuffer = await generateDailyFlashPdf(data);

    // 3. Return as downloadable PDF
    const filename = `Rusty_Taco_Daily_Flash_${asOf}.pdf`;
    if (!(await canDeliver(res))) return;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", pdfBuffer.length);
    return res.send(pdfBuffer);
  } catch (err) {
    console.error("[reports/daily-flash]", err);
    return res.status(500).json({ error: "Failed to generate report" });
  }
}

/**
 * GET /reports/daily-flash/data
 *
 * Returns the raw JSON data that would feed the PDF (useful for debugging).
 */
export async function getDailyFlashData(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const storeIds = await resolveRustyScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const data = await buildDailyFlashData(asOf, storeIds);
    return res.json(data);
  } catch (err) {
    console.error("[reports/daily-flash/data]", err);
    return res.status(500).json({ error: "Failed to build report data" });
  }
}
