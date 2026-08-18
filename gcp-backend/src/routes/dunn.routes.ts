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
  getStoreWeeklyHistory,
  getWeeklyChannelMix,
  getWeeklyStores,
  getWeeklySummary,
  exportDunnLtoDailyFrequencyCsv,
  getDunnLtoExportReadiness,
} from "../controllers/dunn.controller";
import { requireAuth } from "../middleware/requireAuth";
import {
  downloadDunnSalesReport,
  downloadDunnDailyComparisonReport,
  downloadDunnTrafficReport,
  downloadDunnWtdReport,
  getDunnReportReadiness,
  getDunnReportRuns,
  getDunnReportSettings,
  putDunnReportSettings,
  putDunnReportStoreOptions,
  sendDunnReportManually,
} from "../controllers/dunnDailyReport.controller";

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
dunnRoutes.get("/dunn/weekly-summary", requireAuth, getWeeklySummary);
dunnRoutes.get("/dunn/weekly-stores", requireAuth, getWeeklyStores);
dunnRoutes.get("/dunn/weekly-channel-mix", requireAuth, getWeeklyChannelMix);
dunnRoutes.get(
  "/dunn/store-weekly-history",
  requireAuth,
  getStoreWeeklyHistory,
);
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

dunnRoutes.get(
  "/dunn/plum/report-settings",
  requireAuth,
  getDunnReportSettings,
);
dunnRoutes.put(
  "/dunn/plum/report-settings",
  requireAuth,
  putDunnReportSettings,
);
dunnRoutes.put(
  "/dunn/plum/report-store-options",
  requireAuth,
  putDunnReportStoreOptions,
);
dunnRoutes.get(
  "/dunn/plum/report-readiness",
  requireAuth,
  getDunnReportReadiness,
);
dunnRoutes.post(
  "/dunn/plum/daily-sales-pdf",
  requireAuth,
  downloadDunnSalesReport,
);
dunnRoutes.post(
  "/dunn/plum/daily-traffic-pdf",
  requireAuth,
  downloadDunnTrafficReport,
);
dunnRoutes.post(
  "/dunn/plum/wtd-summary-pdf",
  requireAuth,
  downloadDunnWtdReport,
);
dunnRoutes.post(
  "/dunn/plum/daily-comparison-pdf",
  requireAuth,
  downloadDunnDailyComparisonReport,
);
dunnRoutes.post("/dunn/plum/manual-send", requireAuth, sendDunnReportManually);
dunnRoutes.get("/dunn/plum/report-runs", requireAuth, getDunnReportRuns);
