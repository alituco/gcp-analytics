import { Router } from "express";

import {
  getOloPipelineValidationReport,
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
  "/admin/data-validation/olo",
  requireAuth,
  getOloPipelineValidationReport,
);
