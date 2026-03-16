import { Router } from "express";
import {
  hello,
  getDashboard,
  getKpis,
  getDailyTrend,
  getTimeHorizons,
  getLeaderboard,
  getSalesChannels,
  getQuartiles,
  getSegments,
  listStores,
  getPlumSettings,
  putPlumSettings,
  putPlumStoreComp,
  getPlumRuns,
  getPlumIngestionSettings,
  putPlumIngestionSettings,
  getPlumIngestionRuns,
  runPlumManualIngestion,
  sendPlumManualReport,
  runPlumDailySalesReport,
  runPlumDailyFlashReport,
  runPlumDailyFlashPdf,
} from "../controllers/rusty.controller";
import { requireAuth } from "../middleware/requireAuth";

export const rustyRoutes = Router();

// Smoke test
rustyRoutes.get("/rusty/hello", hello);

// Full dashboard (single request – used by the main page)
rustyRoutes.get("/rusty/dashboard", getDashboard);

// Granular endpoints (for partial refreshes when a filter changes)
rustyRoutes.get("/rusty/kpis", getKpis);
rustyRoutes.get("/rusty/daily-trend", getDailyTrend);
rustyRoutes.get("/rusty/time-horizons", getTimeHorizons);
rustyRoutes.get("/rusty/leaderboard", getLeaderboard);
rustyRoutes.get("/rusty/sales-channels", getSalesChannels);
rustyRoutes.get("/rusty/quartiles", getQuartiles);
rustyRoutes.get("/rusty/segments", getSegments);

// Store list from serving-layer data
rustyRoutes.get("/rusty/stores", listStores);

// Rusty Plum dashboard settings
rustyRoutes.get("/rusty/plum/settings", requireAuth, getPlumSettings);
rustyRoutes.put("/rusty/plum/settings", requireAuth, putPlumSettings);
rustyRoutes.put("/rusty/plum/store-comp", requireAuth, putPlumStoreComp);
rustyRoutes.get("/rusty/plum/runs", requireAuth, getPlumRuns);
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
rustyRoutes.post(
  "/rusty/plum/manual-ingestion",
  requireAuth,
  runPlumManualIngestion,
);

// Plum session helper proxy
rustyRoutes.post(
  "/rusty/plum/daily-sales-report",
  requireAuth,
  runPlumDailySalesReport,
);
rustyRoutes.post(
  "/rusty/plum/daily-flash-report",
  requireAuth,
  runPlumDailyFlashReport,
);
rustyRoutes.post(
  "/rusty/plum/daily-flash-pdf",
  requireAuth,
  runPlumDailyFlashPdf,
);
rustyRoutes.post("/rusty/plum/manual-send", requireAuth, sendPlumManualReport);
