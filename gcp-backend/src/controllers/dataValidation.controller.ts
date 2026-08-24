import type { Request, Response } from "express";

import {
  requireCapability,
  requireRequestAuthContext,
} from "../services/auth/authorization.service";
import { getDunnDataValidation } from "../services/dataValidation/dunnDataValidation.service";
import { getDunnItemCheckReconciliation } from "../services/dataValidation/dunnItemCheckReconciliation.service";
import { getOloPipelineValidation } from "../services/dataValidation/oloPipelineValidation.service";
import { requestOloPosReconciliation } from "../services/dataValidation/oloPosReconciliation.service";
import { getRustyDataValidation } from "../services/dataValidation/rustyDataValidation.service";

function isMaterializationNotReady(error: unknown): boolean {
  const detail = error instanceof Error ? error.message : String(error);
  return /rusty_validation_store_day_v\d+|table[_ ]not[_ ]found|does not exist/i.test(
    detail,
  );
}

export async function getRustyDataValidationReport(
  req: Request,
  res: Response,
) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;

  const capability = requireCapability(authz, "data_validation.admin");
  if (!capability.ok) {
    return res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
  }

  try {
    const refresh = String(req.query.refresh ?? "").toLowerCase() === "true";
    const report = await getRustyDataValidation({ refresh });
    return res.json(report);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[data-validation] Rusty report failed", error);
    const materializationNotReady = isMaterializationNotReady(error);
    return res.status(materializationNotReady ? 503 : 500).json({
      error: materializationNotReady
        ? "data_validation_materialization_not_ready"
        : "data_validation_failed",
      detail,
    });
  }
}

export async function getDunnDataValidationReport(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;

  const capability = requireCapability(authz, "data_validation.admin");
  if (!capability.ok) {
    return res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
  }
  if (!authz.hasBrandAccess("dunn_brothers")) {
    return res.status(403).json({
      error: "forbidden",
      detail: "no access to brand: dunn_brothers",
    });
  }

  try {
    const refresh = String(req.query.refresh ?? "").toLowerCase() === "true";
    const report = await getDunnDataValidation({ refresh });
    return res.json(report);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[data-validation] Dunn report failed", error);
    return res.status(500).json({
      error: "dunn_data_validation_failed",
      detail,
    });
  }
}

export async function getDunnItemCheckReconciliationReport(
  req: Request,
  res: Response,
) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;

  const capability = requireCapability(authz, "data_validation.admin");
  if (!capability.ok) {
    return res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
  }
  if (!authz.hasBrandAccess("dunn_brothers")) {
    return res.status(403).json({
      error: "forbidden",
      detail: "no access to brand: dunn_brothers",
    });
  }

  try {
    const refresh = String(req.query.refresh ?? "").toLowerCase() === "true";
    const report = await getDunnItemCheckReconciliation({ refresh });
    return res.json(report);
  } catch (error) {
    console.error("[data-validation] Dunn item reconciliation failed", error);
    return res.status(503).json({
      error: "dunn_item_check_reconciliation_failed",
      detail: "Dunn item/check reconciliation is temporarily unavailable.",
    });
  }
}

export async function getOloPipelineValidationReport(
  req: Request,
  res: Response,
) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;

  const capability = requireCapability(authz, "data_validation.admin");
  if (!capability.ok) {
    return res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
  }

  try {
    const refresh = String(req.query.refresh ?? "").toLowerCase() === "true";
    const report = await getOloPipelineValidation({ refresh });
    return res.json(report);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[data-validation] Olo pipeline report failed", error);
    return res.status(500).json({
      error: "olo_pipeline_validation_failed",
      detail,
    });
  }
}

export async function getOloPosReconciliationReport(
  req: Request,
  res: Response,
) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;

  const capability = requireCapability(authz, "data_validation.admin");
  if (!capability.ok) {
    return res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
  }

  try {
    const refresh = String(req.query.refresh ?? "").toLowerCase() === "true";
    const request = requestOloPosReconciliation({
      refresh,
      windowDays: Number(req.query.days ?? 7),
    });
    if (request.state === "loading") {
      res.setHeader("Retry-After", "3");
      return res.status(202).json({
        status: "processing",
        detail: "Olo/POS reconciliation is running in Athena.",
      });
    }
    return res.json(request.value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[data-validation] Olo/POS reconciliation failed", error);
    return res.status(500).json({
      error: "olo_pos_reconciliation_failed",
      detail,
    });
  }
}
