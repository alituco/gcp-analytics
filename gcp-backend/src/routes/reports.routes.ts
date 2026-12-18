import { Router } from "express";
import {
  getDailyFlashPdf,
  getDailyFlashData,
} from "../controllers/reports.controller";
import { requireAuth } from "../middleware/requireAuth";
import { requireDailyReportAdmin } from "../middleware/requireDailyReportAdmin";

export const reportRoutes = Router();

// Download PDF
reportRoutes.get(
  "/reports/daily-flash",
  requireAuth,
  requireDailyReportAdmin,
  getDailyFlashPdf,
);

// JSON data (for debugging / preview)
reportRoutes.get(
  "/reports/daily-flash/data",
  requireAuth,
  requireDailyReportAdmin,
  getDailyFlashData,
);
