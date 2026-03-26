import { Router } from "express";
import {
  getDailyFlashPdf,
  getDailyFlashData,
} from "../controllers/reports.controller";
import { requireAuth } from "../middleware/requireAuth";

export const reportRoutes = Router();

// Download PDF
reportRoutes.get("/reports/daily-flash", requireAuth, getDailyFlashPdf);

// JSON data (for debugging / preview)
reportRoutes.get("/reports/daily-flash/data", requireAuth, getDailyFlashData);
