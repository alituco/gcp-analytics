import type { Request, Response } from "express";

import {
  requireCapability,
  requireRequestAuthContext,
  type RequestAuthContext,
} from "../services/auth/authorization.service";
import {
  DunnHistoricalChecksForbiddenError,
  DunnHistoricalChecksValidationError,
  getDunnHistoricalCheck,
  listDunnHistoricalCheckStores,
  listDunnHistoricalChecks,
  summarizeDunnHistoricalChecks,
} from "../services/dunn/dunnHistoricalChecks.service";

const DUNN_BRAND_KEY = "dunn_brothers";

async function requireDunnHistoricalCheckAccess(
  req: Request,
  res: Response,
): Promise<RequestAuthContext | null> {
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
  if (!authz.hasBrandAccess(DUNN_BRAND_KEY)) {
    res.status(403).json({
      error: "forbidden",
      detail: "Dunn Brothers brand access is required",
    });
    return null;
  }
  if ((authz.accessibleStoreIdsByBrand[DUNN_BRAND_KEY] ?? []).length === 0) {
    res.status(403).json({
      error: "forbidden",
      detail: "No Dunn Brothers stores are available to this account",
    });
    return null;
  }
  return authz;
}

function param(value: unknown): string {
  return Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
}

function requestError(res: Response, error: unknown) {
  if (error instanceof DunnHistoricalChecksValidationError) {
    return res.status(400).json({
      error: "bad_request",
      detail: error.message,
    });
  }
  if (error instanceof DunnHistoricalChecksForbiddenError) {
    return res.status(403).json({
      error: "forbidden",
      detail: error.message,
    });
  }
  console.error("[dunn/historical-checks] request failed", error);
  return res.status(500).json({
    error: "internal_error",
    detail: "Unable to load Dunn Brothers historical checks.",
  });
}

/** GET /api/dunn/historical-checks */
export async function listDunnHistoricalChecksController(
  req: Request,
  res: Response,
) {
  const authz = await requireDunnHistoricalCheckAccess(req, res);
  if (!authz) return;

  try {
    const result = await listDunnHistoricalChecks({
      query: req.query as Record<string, unknown>,
      allowedStoreIds: authz.accessibleStoreIdsByBrand[DUNN_BRAND_KEY] ?? [],
    });
    return res.status(200).json(result);
  } catch (error) {
    return requestError(res, error);
  }
}

/** GET /api/dunn/historical-checks/stores */
export async function listDunnHistoricalCheckStoresController(
  req: Request,
  res: Response,
) {
  const authz = await requireDunnHistoricalCheckAccess(req, res);
  if (!authz) return;

  try {
    const result = await listDunnHistoricalCheckStores({
      allowedStoreIds: authz.accessibleStoreIdsByBrand[DUNN_BRAND_KEY] ?? [],
    });
    return res.status(200).json(result);
  } catch (error) {
    return requestError(res, error);
  }
}

/** GET /api/dunn/historical-checks/summary */
export async function summarizeDunnHistoricalChecksController(
  req: Request,
  res: Response,
) {
  const authz = await requireDunnHistoricalCheckAccess(req, res);
  if (!authz) return;

  try {
    const result = await summarizeDunnHistoricalChecks({
      query: req.query as Record<string, unknown>,
      allowedStoreIds: authz.accessibleStoreIdsByBrand[DUNN_BRAND_KEY] ?? [],
    });
    return res.status(200).json(result);
  } catch (error) {
    return requestError(res, error);
  }
}

/** GET /api/dunn/historical-checks/:historicalCheckId */
export async function getDunnHistoricalCheckController(
  req: Request,
  res: Response,
) {
  const authz = await requireDunnHistoricalCheckAccess(req, res);
  if (!authz) return;

  try {
    const result = await getDunnHistoricalCheck({
      historicalCheckId: param(req.params.historicalCheckId).trim(),
      allowedStoreIds: authz.accessibleStoreIdsByBrand[DUNN_BRAND_KEY] ?? [],
    });
    if (!result) {
      return res.status(404).json({
        error: "not_found",
        detail: "Historical check not found.",
      });
    }
    return res.status(200).json(result);
  } catch (error) {
    return requestError(res, error);
  }
}
