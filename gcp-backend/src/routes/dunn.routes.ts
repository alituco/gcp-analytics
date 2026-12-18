import { Router } from "express";
import { dashboardSource } from "../services/sales/dashboardSources";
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
  exportDunnDailySalesTrafficCsv,
  listDunnDailySalesTrafficExportStores,
} from "../controllers/dunn.controller";
import { requireAuth } from "../middleware/requireAuth";
import { requireDailyReportAdmin } from "../middleware/requireDailyReportAdmin";
import {
  archiveDunnLtoCampaignController,
  createDunnLtoCampaign,
  discoverDunnLtoCampaignMatches,
  getDunnLtoCampaign,
  listDunnLtoCampaigns,
  listDunnLtoExportCampaigns,
  preflightDunnLtoCampaign,
  publishDunnLtoCampaign,
  saveDunnLtoCampaign,
} from "../controllers/dunnLtoCampaign.controller";
import {
  downloadDunnSalesReport,
  downloadDunnDailyComparisonReport,
  downloadDunnTrafficReport,
  downloadDunnWtdReport,
  getDunnReportReadiness,
  getDunnReportOptions,
  getDunnReportRuns,
  getDunnReportSettings,
  putDunnReportSettings,
  putDunnReportStoreOptions,
  sendDunnReportManually,
} from "../controllers/dunnDailyReport.controller";
import {
  getDunnPlumLaborTrend,
  getDunnPlumLaborTrends,
  runDunnPlumDailyLaborReport,
} from "../controllers/dunnPlumLabor.controller";
import {
  getDunnReciprofityIngredient,
  getDunnReciprofityProduct,
  getDunnReciprofityRecipe,
  getDunnReciprofityRecipeAudit,
  listDunnReciprofityRecipes,
  putDunnReciprofityRecipeTags,
} from "../controllers/reciprofity.controller";
import {
  getDunnHistoricalCheckController,
  listDunnHistoricalCheckStoresController,
  listDunnHistoricalChecksController,
  summarizeDunnHistoricalChecksController,
} from "../controllers/dunnHistoricalChecks.controller";
import {
  getDunnHotColdAnalysisController,
  getDunnHotColdStatusController,
  refreshDunnHotColdAnalysisController,
} from "../controllers/dunnHotCold.controller";

export const dunnRoutes = Router();

dunnRoutes.get("/dunn/hello", requireAuth, hello);

dunnRoutes.get("/dunn/stores", requireAuth, listStores);

dunnRoutes.get(
  "/dunn/hot-cold-analysis",
  requireAuth,
  getDunnHotColdAnalysisController,
);
dunnRoutes.get(
  "/dunn/hot-cold-analysis/status",
  requireAuth,
  getDunnHotColdStatusController,
);
dunnRoutes.post(
  "/dunn/hot-cold-analysis/refresh",
  requireAuth,
  refreshDunnHotColdAnalysisController,
);

dunnRoutes.get("/dunn/dashboard", requireAuth, getDashboard);

dunnRoutes.get(
  "/dunn/hourly-sales",
  requireAuth,
  dashboardSource("dunn_brothers", "hourly"),
  getHourlySales,
);

dunnRoutes.get(
  "/dunn/historical-checks",
  requireAuth,
  listDunnHistoricalChecksController,
);
dunnRoutes.get(
  "/dunn/historical-checks/stores",
  requireAuth,
  listDunnHistoricalCheckStoresController,
);
dunnRoutes.get(
  "/dunn/historical-checks/summary",
  requireAuth,
  summarizeDunnHistoricalChecksController,
);
dunnRoutes.get(
  "/dunn/historical-checks/:historicalCheckId",
  requireAuth,
  getDunnHistoricalCheckController,
);

dunnRoutes.get(
  "/dunn/reciprofity/recipes",
  requireAuth,
  listDunnReciprofityRecipes,
);
dunnRoutes.get(
  "/dunn/reciprofity/recipes/:recipeId",
  requireAuth,
  getDunnReciprofityRecipe,
);
dunnRoutes.get(
  "/dunn/reciprofity/recipes/:recipeId/audit",
  requireAuth,
  getDunnReciprofityRecipeAudit,
);
dunnRoutes.put(
  "/dunn/reciprofity/recipes/:recipeId/tags",
  requireAuth,
  putDunnReciprofityRecipeTags,
);
dunnRoutes.get(
  "/dunn/reciprofity/ingredients/:ingredientId",
  requireAuth,
  getDunnReciprofityIngredient,
);
dunnRoutes.get(
  "/dunn/reciprofity/products/:productId",
  requireAuth,
  getDunnReciprofityProduct,
);

// Daily Sales (finalized daily metrics plus serving-layer dimensions)
dunnRoutes.get(
  "/dunn/kpis",
  requireAuth,
  dashboardSource("dunn_brothers", "daily"),
  getKpis,
);
dunnRoutes.get(
  "/dunn/daily-trend",
  requireAuth,
  dashboardSource("dunn_brothers", "daily"),
  getDailyTrend,
);
dunnRoutes.get(
  "/dunn/time-horizons",
  requireAuth,
  dashboardSource("dunn_brothers", "daily"),
  getTimeHorizons,
);
dunnRoutes.get(
  "/dunn/leaderboard",
  requireAuth,
  dashboardSource("dunn_brothers", "daily"),
  getLeaderboard,
);
dunnRoutes.get("/dunn/sales-channels", requireAuth, getSalesChannels);
dunnRoutes.get(
  "/dunn/daypart-sales",
  requireAuth,
  dashboardSource("dunn_brothers", "daily"),
  getDaypartSales,
);
dunnRoutes.get("/dunn/quartiles", requireAuth, getQuartiles);
dunnRoutes.get(
  "/dunn/segments",
  requireAuth,
  dashboardSource("dunn_brothers", "daily"),
  getSegments,
);
dunnRoutes.get(
  "/dunn/weekly-summary",
  requireAuth,
  dashboardSource("dunn_brothers", "weekly"),
  getWeeklySummary,
);
dunnRoutes.get(
  "/dunn/weekly-stores",
  requireAuth,
  dashboardSource("dunn_brothers", "weekly"),
  getWeeklyStores,
);
dunnRoutes.get(
  "/dunn/weekly-channel-mix",
  requireAuth,
  dashboardSource("dunn_brothers", "weekly"),
  getWeeklyChannelMix,
);
dunnRoutes.get(
  "/dunn/store-weekly-history",
  requireAuth,
  dashboardSource("dunn_brothers", "weekly"),
  getStoreWeeklyHistory,
);
dunnRoutes.get(
  "/dunn/export/daily-sales-traffic/stores",
  requireAuth,
  listDunnDailySalesTrafficExportStores,
);
dunnRoutes.post(
  "/dunn/export/daily-sales-traffic",
  requireAuth,
  exportDunnDailySalesTrafficCsv,
);
dunnRoutes.get(
  "/dunn/export/lto-daily-frequency/readiness",
  requireAuth,
  getDunnLtoExportReadiness,
);
dunnRoutes.get(
  "/dunn/export/lto-campaigns",
  requireAuth,
  listDunnLtoExportCampaigns,
);
dunnRoutes.post(
  "/dunn/export/lto-daily-frequency",
  requireAuth,
  exportDunnLtoDailyFrequencyCsv,
);

dunnRoutes.get("/dunn/admin/lto-campaigns", requireAuth, listDunnLtoCampaigns);
dunnRoutes.post(
  "/dunn/admin/lto-campaigns",
  requireAuth,
  createDunnLtoCampaign,
);
dunnRoutes.get(
  "/dunn/admin/lto-campaigns/:campaignKey",
  requireAuth,
  getDunnLtoCampaign,
);
dunnRoutes.put(
  "/dunn/admin/lto-campaigns/:campaignKey/draft",
  requireAuth,
  saveDunnLtoCampaign,
);
dunnRoutes.post(
  "/dunn/admin/lto-campaigns/:campaignKey/discover",
  requireAuth,
  discoverDunnLtoCampaignMatches,
);
dunnRoutes.post(
  "/dunn/admin/lto-campaigns/:campaignKey/preflight",
  requireAuth,
  preflightDunnLtoCampaign,
);
dunnRoutes.post(
  "/dunn/admin/lto-campaigns/:campaignKey/publish",
  requireAuth,
  publishDunnLtoCampaign,
);
dunnRoutes.post(
  "/dunn/admin/lto-campaigns/:campaignKey/archive",
  requireAuth,
  archiveDunnLtoCampaignController,
);

dunnRoutes.get(
  "/dunn/plum/report-settings",
  requireAuth,
  requireDailyReportAdmin,
  getDunnReportSettings,
);
dunnRoutes.put(
  "/dunn/plum/report-settings",
  requireAuth,
  requireDailyReportAdmin,
  putDunnReportSettings,
);
dunnRoutes.put(
  "/dunn/plum/report-store-options",
  requireAuth,
  requireDailyReportAdmin,
  putDunnReportStoreOptions,
);
dunnRoutes.get(
  "/dunn/plum/report-readiness",
  requireAuth,
  requireDailyReportAdmin,
  getDunnReportReadiness,
);
dunnRoutes.get(
  "/dunn/plum/report-options",
  requireAuth,
  requireDailyReportAdmin,
  getDunnReportOptions,
);
dunnRoutes.post(
  "/dunn/plum/daily-labor-report",
  requireAuth,
  runDunnPlumDailyLaborReport,
);
dunnRoutes.get("/dunn/plum/labor-trend", requireAuth, getDunnPlumLaborTrend);
dunnRoutes.post("/dunn/plum/labor-trends", requireAuth, getDunnPlumLaborTrends);
dunnRoutes.post(
  "/dunn/plum/daily-sales-pdf",
  requireAuth,
  requireDailyReportAdmin,
  downloadDunnSalesReport,
);
dunnRoutes.post(
  "/dunn/plum/daily-traffic-pdf",
  requireAuth,
  requireDailyReportAdmin,
  downloadDunnTrafficReport,
);
dunnRoutes.post(
  "/dunn/plum/wtd-summary-pdf",
  requireAuth,
  requireDailyReportAdmin,
  downloadDunnWtdReport,
);
dunnRoutes.post(
  "/dunn/plum/daily-comparison-pdf",
  requireAuth,
  requireDailyReportAdmin,
  downloadDunnDailyComparisonReport,
);
dunnRoutes.post(
  "/dunn/plum/manual-send",
  requireAuth,
  requireDailyReportAdmin,
  sendDunnReportManually,
);
dunnRoutes.get(
  "/dunn/plum/report-runs",
  requireAuth,
  requireDailyReportAdmin,
  getDunnReportRuns,
);
