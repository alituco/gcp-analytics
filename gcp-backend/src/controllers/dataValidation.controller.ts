import type { Request, Response } from "express";

import {
  requireCapability,
  requireRequestAuthContext,
} from "../services/auth/authorization.service";
import { getOloPipelineValidation } from "../services/dataValidation/oloPipelineValidation.service";
import { getOloPosReconciliation } from "../services/dataValidation/oloPosReconciliation.service";
import { getRustyDataValidation } from "../services/dataValidation/rustyDataValidation.service";

function isMaterializationNotReady(error: unknown): boolean {
  const detail = error instanceof Error ? error.message : String(error);
  return /rusty_validation_store_day_v\d+|table[_ ]not[_ ]found|does not exist/i.test(
    detail,
  );
}

function isOloPosMaterializationNotReady(error: unknown): boolean {
  const detail = error instanceof Error ? error.message : String(error);
  return /rusty_olo_pos_(order_reconciliation|store_day_channel)_v\d+|table[_ ]not[_ ]found|does not exist/i.test(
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
    const report = await getOloPosReconciliation({ refresh });
    return res.json(report);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[data-validation] Olo/POS reconciliation failed", error);
    const materializationNotReady = isOloPosMaterializationNotReady(error);
    return res.status(materializationNotReady ? 503 : 500).json({
      error: materializationNotReady
        ? "olo_pos_reconciliation_materialization_not_ready"
        : "olo_pos_reconciliation_failed",
      detail,
    });
  }
}
