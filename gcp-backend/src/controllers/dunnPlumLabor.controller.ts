import type { Request, Response } from "express";

import {
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
} from "../services/auth/authorization.service";
import {
  buildPlumDailyLaborReport,
  buildPlumLaborTrend,
  buildPlumLaborTrendBatch,
} from "../services/plum/plumLaborReport.service";

const DUNN_BRAND_KEY = "dunn_brothers";

function parseStoreIds(raw: unknown): number[] | null | undefined {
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
    const parsed = Number.parseInt(normalized, 10);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
    seen.add(parsed);
  }
  return [...seen].sort((a, b) => a - b);
}

function parseSingleStoreId(raw: unknown): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const normalized = String(value ?? "").trim();
  if (!/^\d+$/.test(normalized)) return null;
  const parsed = Number.parseInt(normalized, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseBusinessDate(raw: unknown): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
    return `${value.slice(6, 10)}-${value.slice(0, 2)}-${value.slice(3, 5)}`;
  }
  return null;
}

function parseWindowDays(raw: unknown): number | null {
  const parsed =
    raw === undefined ? 180 : Number.parseInt(String(raw).trim(), 10);
  return Number.isFinite(parsed) && parsed >= 7 && parsed <= 730
    ? parsed
    : null;
}

async function resolveDunnLaborScope(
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

/** POST /dunn/plum/daily-labor-report */
export async function runDunnPlumDailyLaborReport(req: Request, res: Response) {
  const body = (req.body || {}) as { busi_date?: unknown; storeIds?: unknown };
  const businessDate = parseBusinessDate(body.busi_date);
  if (!businessDate) {
    return res.status(400).json({
      error: "bad_request",
      detail: "busi_date is required (MM/DD/YYYY or YYYY-MM-DD)",
    });
  }

  const storeIds = parseStoreIds(body.storeIds);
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

  const scopedStoreIds = await resolveDunnLaborScope(req, res, storeIds);
  if (!scopedStoreIds) return;

  try {
    return res.status(200).json(
      await buildPlumDailyLaborReport({
        brandKey: DUNN_BRAND_KEY,
        businessDate,
        storeIds: scopedStoreIds,
      }),
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/** GET /dunn/plum/labor-trend */
export async function getDunnPlumLaborTrend(req: Request, res: Response) {
  const rawAsOf = Array.isArray(req.query.asOf)
    ? req.query.asOf[0]
    : req.query.asOf;
  const asOf = typeof rawAsOf === "string" ? rawAsOf.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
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
  const windowDays = parseWindowDays(rawWindowDays);
  if (!windowDays) {
    return res.status(400).json({
      error: "bad_request",
      detail: "windowDays must be an integer between 7 and 730",
    });
  }

  const scopedStoreIds = await resolveDunnLaborScope(req, res, [storeId]);
  if (!scopedStoreIds) return;

  try {
    return res.status(200).json(
      await buildPlumLaborTrend({
        brandKey: DUNN_BRAND_KEY,
        storeId,
        asOf,
        windowDays,
      }),
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

/** POST /dunn/plum/labor-trends */
export async function getDunnPlumLaborTrends(req: Request, res: Response) {
  const body = (req.body || {}) as {
    asOf?: unknown;
    windowDays?: unknown;
    storeIds?: unknown;
  };
  const asOf = typeof body.asOf === "string" ? body.asOf.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "asOf is required (YYYY-MM-DD)",
    });
  }

  const storeIds = parseStoreIds(body.storeIds);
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

  const windowDays = parseWindowDays(body.windowDays);
  if (!windowDays) {
    return res.status(400).json({
      error: "bad_request",
      detail: "windowDays must be an integer between 7 and 730",
    });
  }

  const scopedStoreIds = await resolveDunnLaborScope(req, res, storeIds);
  if (!scopedStoreIds) return;

  try {
    return res.status(200).json(
      await buildPlumLaborTrendBatch({
        brandKey: DUNN_BRAND_KEY,
        storeIds: scopedStoreIds,
        asOf,
        windowDays,
      }),
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}
