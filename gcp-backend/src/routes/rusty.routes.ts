import { Router } from "express";
import { dashboardSource } from "../services/sales/dashboardSources";
import {
  hello,
  getDashboard,
  getAnnual,
  getKpis,
  getHourlySales,
  getDailyTrend,
  getTimeHorizons,
  getLeaderboard,
  getSalesChannels,
  getQuartiles,
  getSegments,
  getDaypartSales,
  getRoyalty,
  getWeeklySummary,
  getWeeklyStores,
  getWeeklyChannelMix,
  getStoreWeeklyHistory,
  getCateringCohorts,
  getCateringCustomers,
  getCateringKpis,
  getCateringFees,
  getCateringFlow,
  getCateringValidation,
  getCateringGeocoded,
  getFranchiseeDashboard,
  getFranchiseeTraffic,
  getFranchiseeScorecard,
  listFranchiseeScorecardStores,
  listStores,
  listDailySalesTrafficExportStores,
  exportDailySalesTrafficCsv,
  getPlumSettings,
  getRustyReportOptions,
  putPlumSettings,
  putPlumStoreComp,
  getPlumRuns,
  getPlumIngestionSettings,
  putPlumIngestionSettings,
  getPlumIngestionRuns,
  getDunnItemMappingReview,
  reviewDunnItemMapping,
  getRustyPosSourceRouting,
  resolvePlumIngestionSalesAnomaly,
  runPlumManualDryIngestion,
  runPlumManualIngestion,
  sendPlumManualReport,
  runPlumDailySalesReport,
  runPlumDailyLaborReport,
  getPlumLaborTrend,
  getPlumLaborTrends,
  runPlumDailyFlashReport,
  runPlumDailyFlashPdf,
  runPlumDailyTrafficPdf,
} from "../controllers/rusty.controller";
import {
  getRustyCopilotSessionById,
  getRustyCopilotScopedStores,
  getRustyCopilotSessions,
  patchRustyCopilotSession,
  postRustyCopilotQuery,
} from "../controllers/rustyCopilot.controller";
import {
  getFranchiseeInvoiceAdmin,
  getFranchiseeInvoiceAdminInvoice,
  getFranchiseeInvoiceAdminSettings,
  getFranchiseeInvoiceAccountingExport,
  getFranchiseeInvoiceAccountingExportSettings,
  getFranchiseeInvoiceAdminStore,
  getFranchiseeInvoiceAdminTestEmailStatus,
  postFranchiseeInvoiceAdminGenerateRun,
  postFranchiseeInvoiceAdminTestEmail,
  postFranchiseeInvoiceAdminStoreInvoiceSend,
  postFranchiseeInvoiceAdminStoreRate,
  putFranchiseeInvoiceAdminSettings,
  putFranchiseeInvoiceAccountingExportSettings,
  putFranchiseeInvoiceAdminStoreRate,
  putFranchiseeInvoiceAdminStoreConfig,
} from "../controllers/franchiseeInvoiceAdmin.controller";
import { requireAuth } from "../middleware/requireAuth";
import { requireDailyReportAdmin } from "../middleware/requireDailyReportAdmin";
import { getSiteZeus } from "../controllers/siteZeus.controller";

export const rustyRoutes = Router();
rustyRoutes.get("/rusty/site-zeus", requireAuth, getSiteZeus);
rustyRoutes.get(
  "/rusty/plum/report-options",
  requireAuth,
  requireDailyReportAdmin,
  getRustyReportOptions,
);

// Smoke test
rustyRoutes.get("/rusty/hello", requireAuth, hello);

// Full dashboard (single request – used by the main page)
rustyRoutes.get("/rusty/dashboard", requireAuth, getDashboard);
rustyRoutes.get("/rusty/annual", requireAuth, getAnnual);

// Granular endpoints (for partial refreshes when a filter changes)
rustyRoutes.get(
  "/rusty/kpis",
  requireAuth,
  dashboardSource("rusty_taco", "daily"),
  getKpis,
);
rustyRoutes.get(
  "/rusty/hourly-sales",
  requireAuth,
  dashboardSource("rusty_taco", "hourly"),
  getHourlySales,
);
rustyRoutes.get(
  "/rusty/daily-trend",
  requireAuth,
  dashboardSource("rusty_taco", "daily"),
  getDailyTrend,
);
rustyRoutes.get(
  "/rusty/time-horizons",
  requireAuth,
  dashboardSource("rusty_taco", "daily"),
  getTimeHorizons,
);
rustyRoutes.get(
  "/rusty/leaderboard",
  requireAuth,
  dashboardSource("rusty_taco", "daily"),
  getLeaderboard,
);
rustyRoutes.get("/rusty/sales-channels", requireAuth, getSalesChannels);
rustyRoutes.get(
  "/rusty/daypart-sales",
  requireAuth,
  dashboardSource("rusty_taco", "daily"),
  getDaypartSales,
);
rustyRoutes.get("/rusty/quartiles", requireAuth, getQuartiles);
rustyRoutes.get("/rusty/segments", requireAuth, getSegments);
rustyRoutes.get("/rusty/royalty", requireAuth, getRoyalty);
rustyRoutes.get(
  "/rusty/weekly-summary",
  requireAuth,
  dashboardSource("rusty_taco", "weekly"),
  getWeeklySummary,
);
rustyRoutes.get(
  "/rusty/weekly-stores",
  requireAuth,
  dashboardSource("rusty_taco", "weekly"),
  getWeeklyStores,
);
rustyRoutes.get(
  "/rusty/weekly-channel-mix",
  requireAuth,
  dashboardSource("rusty_taco", "weekly"),
  getWeeklyChannelMix,
);
rustyRoutes.get(
  "/rusty/store-weekly-history",
  requireAuth,
  dashboardSource("rusty_taco", "weekly"),
  getStoreWeeklyHistory,
);
rustyRoutes.get("/rusty/catering/customers", requireAuth, getCateringCustomers);
rustyRoutes.get("/rusty/catering/kpis", requireAuth, getCateringKpis);
rustyRoutes.get("/rusty/catering/fees", requireAuth, getCateringFees);
rustyRoutes.get("/rusty/catering/flow", requireAuth, getCateringFlow);
rustyRoutes.get(
  "/rusty/catering/validation",
  requireAuth,
  getCateringValidation,
);
rustyRoutes.get("/rusty/catering/geocoded", requireAuth, getCateringGeocoded);
rustyRoutes.get("/rusty/catering/cohorts", requireAuth, getCateringCohorts);
rustyRoutes.get(
  "/rusty/franchisee-dashboard",
  requireAuth,
  getFranchiseeDashboard,
);
rustyRoutes.get("/rusty/franchisee-traffic", requireAuth, getFranchiseeTraffic);
rustyRoutes.get(
  "/rusty/franchisee-scorecard",
  requireAuth,
  getFranchiseeScorecard,
);
rustyRoutes.get(
  "/rusty/franchisee-scorecard/stores",
  requireAuth,
  listFranchiseeScorecardStores,
);

// Store list from serving-layer data
rustyRoutes.get("/rusty/stores", requireAuth, listStores);
rustyRoutes.get(
  "/rusty/export/daily-sales-traffic/stores",
  requireAuth,
  listDailySalesTrafficExportStores,
);
rustyRoutes.post(
  "/rusty/export/daily-sales-traffic",
  requireAuth,
  exportDailySalesTrafficCsv,
);

// Rusty Plum dashboard settings
rustyRoutes.get(
  "/rusty/plum/settings",
  requireAuth,
  requireDailyReportAdmin,
  getPlumSettings,
);
rustyRoutes.put(
  "/rusty/plum/settings",
  requireAuth,
  requireDailyReportAdmin,
  putPlumSettings,
);
rustyRoutes.put(
  "/rusty/plum/store-comp",
  requireAuth,
  requireDailyReportAdmin,
  putPlumStoreComp,
);
rustyRoutes.get(
  "/rusty/plum/runs",
  requireAuth,
  requireDailyReportAdmin,
  getPlumRuns,
);
rustyRoutes.get(
  "/rusty/plum/ingestion-settings",
  requireAuth,
  getPlumIngestionSettings,
);
rustyRoutes.put(
  "/rusty/plum/ingestion-settings",
  requireAuth,
  putPlumIngestionSettings,
);
rustyRoutes.get(
  "/rusty/plum/ingestion-runs",
  requireAuth,
  getPlumIngestionRuns,
);
rustyRoutes.get(
  "/dunn/plum/item-mappings/:id/review",
  requireAuth,
  getDunnItemMappingReview,
);
rustyRoutes.post(
  "/dunn/plum/item-mappings/:id/review",
  requireAuth,
  reviewDunnItemMapping,
);
rustyRoutes.get(
  "/rusty/plum/source-routing",
  requireAuth,
  getRustyPosSourceRouting,
);
rustyRoutes.post(
  "/rusty/plum/ingestion-sales-anomalies/:id/resolve",
  requireAuth,
  resolvePlumIngestionSalesAnomaly,
);
rustyRoutes.post(
  "/rusty/plum/manual-ingestion",
  requireAuth,
  runPlumManualIngestion,
);
rustyRoutes.post(
  "/rusty/plum/manual-dry-ingestion",
  requireAuth,
  runPlumManualDryIngestion,
);

// Plum session helper proxy
rustyRoutes.post(
  "/rusty/plum/daily-sales-report",
  requireAuth,
  requireDailyReportAdmin,
  runPlumDailySalesReport,
);
rustyRoutes.post(
  "/rusty/plum/daily-labor-report",
  requireAuth,
  runPlumDailyLaborReport,
);
rustyRoutes.get("/rusty/plum/labor-trend", requireAuth, getPlumLaborTrend);
rustyRoutes.post("/rusty/plum/labor-trends", requireAuth, getPlumLaborTrends);
rustyRoutes.post(
  "/rusty/plum/daily-flash-report",
  requireAuth,
  requireDailyReportAdmin,
  runPlumDailyFlashReport,
);
rustyRoutes.post(
  "/rusty/plum/daily-flash-pdf",
  requireAuth,
  requireDailyReportAdmin,
  runPlumDailyFlashPdf,
);
rustyRoutes.post(
  "/rusty/plum/daily-traffic-pdf",
  requireAuth,
  requireDailyReportAdmin,
  runPlumDailyTrafficPdf,
);
rustyRoutes.post(
  "/rusty/plum/manual-send",
  requireAuth,
  requireDailyReportAdmin,
  sendPlumManualReport,
);

// Franchisee invoice admin
rustyRoutes.get(
  "/rusty/franchisee-invoices/admin",
  requireAuth,
  getFranchiseeInvoiceAdmin,
);
rustyRoutes.get(
  "/rusty/franchisee-invoices/admin/settings",
  requireAuth,
  getFranchiseeInvoiceAdminSettings,
);
rustyRoutes.put(
  "/rusty/franchisee-invoices/admin/settings",
  requireAuth,
  putFranchiseeInvoiceAdminSettings,
);
rustyRoutes.get(
  "/rusty/franchisee-invoices/admin/accounting-export/settings",
  requireAuth,
  getFranchiseeInvoiceAccountingExportSettings,
);
rustyRoutes.put(
  "/rusty/franchisee-invoices/admin/accounting-export/settings",
  requireAuth,
  putFranchiseeInvoiceAccountingExportSettings,
);
rustyRoutes.get(
  "/rusty/franchisee-invoices/admin/accounting-export",
  requireAuth,
  getFranchiseeInvoiceAccountingExport,
);
rustyRoutes.post(
  "/rusty/franchisee-invoices/admin/runs/generate",
  requireAuth,
  postFranchiseeInvoiceAdminGenerateRun,
);
rustyRoutes.post(
  "/rusty/franchisee-invoices/admin/runs/test-email",
  requireAuth,
  postFranchiseeInvoiceAdminTestEmail,
);
rustyRoutes.get(
  "/rusty/franchisee-invoices/admin/runs/test-email/:testRunId",
  requireAuth,
  getFranchiseeInvoiceAdminTestEmailStatus,
);
rustyRoutes.get(
  "/rusty/franchisee-invoices/admin/invoices/:invoiceId",
  requireAuth,
  getFranchiseeInvoiceAdminInvoice,
);
rustyRoutes.get(
  "/rusty/franchisee-invoices/admin/stores/:storeId",
  requireAuth,
  getFranchiseeInvoiceAdminStore,
);
rustyRoutes.post(
  "/rusty/franchisee-invoices/admin/stores/:storeId/invoices/send",
  requireAuth,
  postFranchiseeInvoiceAdminStoreInvoiceSend,
);
rustyRoutes.put(
  "/rusty/franchisee-invoices/admin/stores/:storeId/config",
  requireAuth,
  putFranchiseeInvoiceAdminStoreConfig,
);
rustyRoutes.post(
  "/rusty/franchisee-invoices/admin/stores/:storeId/rates",
  requireAuth,
  postFranchiseeInvoiceAdminStoreRate,
);
rustyRoutes.put(
  "/rusty/franchisee-invoices/admin/stores/:storeId/rates/:kind/:rateId",
  requireAuth,
  putFranchiseeInvoiceAdminStoreRate,
);

// AI Copilot
rustyRoutes.post("/rusty/copilot/query", requireAuth, postRustyCopilotQuery);
rustyRoutes.get(
  "/rusty/copilot/scoped-stores",
  requireAuth,
  getRustyCopilotScopedStores,
);
rustyRoutes.get(
  "/rusty/copilot/sessions",
  requireAuth,
  getRustyCopilotSessions,
);
rustyRoutes.get(
  "/rusty/copilot/sessions/:sessionId",
  requireAuth,
  getRustyCopilotSessionById,
);
rustyRoutes.patch(
  "/rusty/copilot/sessions/:sessionId",
  requireAuth,
  patchRustyCopilotSession,
);
