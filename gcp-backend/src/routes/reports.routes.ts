import { Router } from "express";
import {
  getDailyFlashPdf,
  getDailyFlashData,
} from "../controllers/reports.controller";

export const reportRoutes = Router();

// Download PDF
reportRoutes.get("/reports/daily-flash", getDailyFlashPdf);

// JSON data (for debugging / preview)
reportRoutes.get("/reports/daily-flash/data", getDailyFlashData);
