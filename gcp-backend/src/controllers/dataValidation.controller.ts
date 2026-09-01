import type { Request, Response } from "express";

import {
  requireCapability,
  requireRequestAuthContext,
} from "../services/auth/authorization.service";
import { getDunnDataValidation } from "../services/dataValidation/dunnDataValidation.service";
import { getDunnItemReconciliation } from "../services/dataValidation/dunnItemReconciliation.service";
import { getOloPipelineValidation } from "../services/dataValidation/oloPipelineValidation.service";
import { requestOloPosReconciliation } from "../services/dataValidation/oloPosReconciliation.service";
import {
  dataValidationEndDate,
  getRustyDataValidation,
} from "../services/dataValidation/rustyDataValidation.service";
import { getMetricCoverage } from "../services/dataQuality/metricEligibility.service";

const METRIC_COVERAGE_BRANDS = new Set(["rusty_taco", "dunn_brothers"]);

function shiftYmd(ymd: string, deltaDays: number): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return date.toISOString().slice(0, 10);
}

function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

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

/**
 * GET /admin/data-validation/metric-coverage
 *
 * Operational labor and invoice-purchase reliability is served separately
 * from the Athena reconciliation reports. A delayed Athena materialization
 * must not hide a current source outage or alter this endpoint's cache life.
 */
export async function getMetricCoverageReport(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;

  const capability = requireCapability(authz, "data_validation.admin");
  if (!capability.ok) {
    return res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
  }

  const brandKey = String(req.query.brandKey ?? "")
    .trim()
    .toLowerCase();
  if (!METRIC_COVERAGE_BRANDS.has(brandKey)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "brandKey must be rusty_taco or dunn_brothers",
    });
  }
  if (!authz.hasBrandAccess(brandKey)) {
    return res.status(403).json({
      error: "forbidden",
      detail: `no access to brand: ${brandKey}`,
    });
  }

  const asOfRaw = String(req.query.asOf ?? "").trim();
  const asOf = asOfRaw || dataValidationEndDate();
  if (!isValidYmd(asOf)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "asOf must be YYYY-MM-DD",
    });
  }
  const latestCompletedDate = dataValidationEndDate();
  if (asOf > latestCompletedDate) {
    return res.status(400).json({
      error: "bad_request",
      detail: `asOf cannot be after the latest completed business date (${latestCompletedDate})`,
    });
  }

  const rawWindowDaysText = String(req.query.windowDays ?? "28").trim();
  const rawWindowDays = /^\d+$/.test(rawWindowDaysText)
    ? Number(rawWindowDaysText)
    : Number.NaN;
  if (
    !Number.isFinite(rawWindowDays) ||
    rawWindowDays < 1 ||
    rawWindowDays > 366
  ) {
    return res.status(400).json({
      error: "bad_request",
      detail: "windowDays must be an integer from 1 through 366",
    });
  }

  const startDate = shiftYmd(asOf, -(rawWindowDays - 1));
  try {
    const report = await getMetricCoverage({
      brandKey: brandKey as "rusty_taco" | "dunn_brothers",
      startDate,
      endDate: asOf,
    });
    return res.json(report);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[data-validation] metric coverage failed", error);
    return res.status(500).json({
      error: "metric_coverage_failed",
      detail,
    });
  }
}

export async function getDunnItemReconciliationReport(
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
    const report = await getDunnItemReconciliation({ refresh });
    return res.json(report);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[data-validation] Dunn item reconciliation failed", error);
    return res.status(500).json({
      error: "dunn_item_reconciliation_failed",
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
