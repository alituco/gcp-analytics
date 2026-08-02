import { Router } from "express";
import {
  hello,
  listStores,
  getDashboard,
  getHourlySales,
  getKpis,
  getDailyTrend,
  getTimeHorizons,
  getLeaderboard,
  getSalesChannels,
  getDaypartSales,
  getQuartiles,
  getSegments,
  exportDunnLtoDailyFrequencyCsv,
  getDunnLtoExportReadiness,
} from "../controllers/dunn.controller";
import { requireAuth } from "../middleware/requireAuth";

export const dunnRoutes = Router();

dunnRoutes.get("/dunn/hello", requireAuth, hello);

dunnRoutes.get("/dunn/stores", requireAuth, listStores);

dunnRoutes.get("/dunn/dashboard", requireAuth, getDashboard);

dunnRoutes.get("/dunn/hourly-sales", requireAuth, getHourlySales);

// Daily Sales (serving layer)
dunnRoutes.get("/dunn/kpis", requireAuth, getKpis);
dunnRoutes.get("/dunn/daily-trend", requireAuth, getDailyTrend);
dunnRoutes.get("/dunn/time-horizons", requireAuth, getTimeHorizons);
dunnRoutes.get("/dunn/leaderboard", requireAuth, getLeaderboard);
dunnRoutes.get("/dunn/sales-channels", requireAuth, getSalesChannels);
dunnRoutes.get("/dunn/daypart-sales", requireAuth, getDaypartSales);
dunnRoutes.get("/dunn/quartiles", requireAuth, getQuartiles);
dunnRoutes.get("/dunn/segments", requireAuth, getSegments);
dunnRoutes.get(
  "/dunn/export/lto-daily-frequency/readiness",
  requireAuth,
  getDunnLtoExportReadiness,
);
dunnRoutes.post(
  "/dunn/export/lto-daily-frequency",
  requireAuth,
  exportDunnLtoDailyFrequencyCsv,
);
