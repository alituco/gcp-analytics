import { Router } from "express";

import {
  getDunnDataValidationReport,
  getDunnItemReconciliationReport,
  getMetricCoverageReport,
  getOloPipelineValidationReport,
  getOloPosReconciliationReport,
  getRustyDataValidationReport,
} from "../controllers/dataValidation.controller";
import { requireAuth } from "../middleware/requireAuth";

export const dataValidationRoutes = Router();

dataValidationRoutes.get(
  "/admin/data-validation/rusty",
  requireAuth,
  getRustyDataValidationReport,
);

dataValidationRoutes.get(
  "/admin/data-validation/dunn",
  requireAuth,
  getDunnDataValidationReport,
);

dataValidationRoutes.get(
  "/admin/data-validation/metric-coverage",
  requireAuth,
  getMetricCoverageReport,
);

dataValidationRoutes.get(
  "/admin/data-validation/dunn/items",
  requireAuth,
  getDunnItemReconciliationReport,
);

dataValidationRoutes.get(
  "/admin/data-validation/olo",
  requireAuth,
  getOloPipelineValidationReport,
);

dataValidationRoutes.get(
  "/admin/data-validation/olo/pos-reconciliation",
  requireAuth,
  getOloPosReconciliationReport,
);
