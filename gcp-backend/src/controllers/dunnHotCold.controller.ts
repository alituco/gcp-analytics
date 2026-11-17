import { auditUser } from "../services/auth/impersonation";
import { HotColdScopeUnavailableError } from "../services/accessV2/hotColdScope";
import type { Request, Response } from "express";

import {
  requireCapability,
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
} from "../services/auth/authorization.service";
import {
  DunnHotColdError,
  getDunnHotColdDataStatus,
  getDunnHotColdAnalysis,
  refreshDunnHotColdWeek,
} from "../services/dunn/hotCold/analysis.service";

const BRAND_KEY = "dunn_brothers";

function first(value: unknown): string {
  return Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
}

function parseWeeks(value: unknown): 4 | 8 | 12 {
  const parsed = Number(first(value) || "12");
  if (parsed !== 4 && parsed !== 8 && parsed !== 12) {
    throw new Error("weeks must be 4, 8, or 12");
  }
  return parsed;
}

function parseStoreId(value: unknown): number[] | undefined {
  const text = first(value).trim();
  if (!text || text.toLowerCase() === "all") return undefined;
  if (!/^\d+$/.test(text)) {
    throw new Error("storeId must be a positive integer or ALL");
  }
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error("storeId must be a positive integer or ALL");
  }
  return [parsed];
}

function parseView(value: unknown): "week" | "period" | undefined {
  const parsed = first(value).trim().toLowerCase();
  if (!parsed) return undefined;
  if (parsed !== "week" && parsed !== "period") {
    throw new Error("view must be week or period");
  }
  return parsed;
}

async function authorizeAnalysisRead(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;
  const capability = requireCapability(authz, "analytics.read");
  if (!capability.ok) {
    res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
    return null;
  }
  if (!authz.hasBrandAccess(BRAND_KEY)) {
    res.status(403).json({
      error: "forbidden",
      detail: "Dunn Brothers brand access is required",
    });
    return null;
  }
  return authz;
}

async function authorizeAnalysisAdmin(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;
  if (
    String(authz.user.role ?? "")
      .trim()
      .toLowerCase() !== "admin"
  ) {
    res.status(403).json({
      error: "forbidden",
      detail: "Administrator access is required",
    });
    return null;
  }
  const capability = requireCapability(authz, "dunn.plum.admin");
  if (!capability.ok) {
    res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
    return null;
  }
  if (!authz.hasBrandAccess(BRAND_KEY)) {
    res.status(403).json({
      error: "forbidden",
      detail: "Dunn Brothers brand access is required",
    });
    return null;
  }
  return authz;
}

function handleError(res: Response, error: unknown): Response {
  if (error instanceof HotColdScopeUnavailableError)
    return res.status(403).json({
      error: "scope_unavailable",
      detail: error.message,
      accessCoverage: error.accessCoverage,
    });
  if (error instanceof DunnHotColdError) {
    const status = error.code === "not_published" ? 404 : 400;
    return res
      .status(status)
      .json({ error: error.code, detail: error.message });
  }
  if (error instanceof Error && error.message.includes("must")) {
    return res
      .status(400)
      .json({ error: "bad_request", detail: error.message });
  }
  console.error("[dunn/hot-cold-analysis] request failed", error);
  return res.status(500).json({
    error: "internal_error",
    detail: "Unable to load the Dunn hot/cold analysis.",
  });
}

export async function getDunnHotColdAnalysisController(
  req: Request,
  res: Response,
) {
  try {
    const authz = await authorizeAnalysisRead(req, res);
    if (!authz) return;
    const requestedStoreIds = parseStoreId(req.query.storeId);
    const scope = resolveScopedStoreIdNums(authz, BRAND_KEY, requestedStoreIds);
    if (!scope.ok) {
      return res.status(scope.status).json({
        error: scope.error,
        detail: scope.detail,
      });
    }
    const weekStart = first(req.query.weekStart).trim() || undefined;
    const periodStart = first(req.query.periodStart).trim() || undefined;
    const view = parseView(req.query.view);
    const payload = await getDunnHotColdAnalysis({
      storeIds: scope.storeIds,
      availableStoreIds:
        authz.accessibleStoreIdNumsByBrand[BRAND_KEY] ?? scope.storeIds,
      weeks: parseWeeks(req.query.weeks),
      weekStart,
      ...(periodStart ? { periodStart } : {}),
      ...(view ? { view } : {}),
    });
    return res.json(payload);
  } catch (error) {
    return handleError(res, error);
  }
}

export async function getDunnHotColdStatusController(
  req: Request,
  res: Response,
) {
  try {
    const authz = await authorizeAnalysisAdmin(req, res);
    if (!authz) return;
    return res.json(await getDunnHotColdDataStatus());
  } catch (error) {
    return handleError(res, error);
  }
}

export async function refreshDunnHotColdAnalysisController(
  req: Request,
  res: Response,
) {
  try {
    const authz = await authorizeAnalysisAdmin(req, res);
    if (!authz) return;
    const weekStart = String(req.body?.weekStart ?? "").trim();
    const result = await refreshDunnHotColdWeek({
      weekStart,
      triggerType: "manual",
      requestedByUserId: auditUser(req, authz.user).id,
    });
    return res.status(202).json(result);
  } catch (error) {
    return handleError(res, error);
  }
}
