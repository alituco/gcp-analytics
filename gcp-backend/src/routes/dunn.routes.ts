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
  getQuartiles,
  getSegments,
} from "../controllers/dunn.controller";

export const dunnRoutes = Router();

dunnRoutes.get("/dunn/hello", hello);

dunnRoutes.get("/dunn/stores", listStores);

dunnRoutes.get("/dunn/dashboard", getDashboard);

dunnRoutes.get("/dunn/hourly-sales", getHourlySales);

// Daily Sales (Athena bronze)
dunnRoutes.get("/dunn/kpis", getKpis);
dunnRoutes.get("/dunn/daily-trend", getDailyTrend);
dunnRoutes.get("/dunn/time-horizons", getTimeHorizons);
dunnRoutes.get("/dunn/leaderboard", getLeaderboard);
dunnRoutes.get("/dunn/sales-channels", getSalesChannels);
dunnRoutes.get("/dunn/quartiles", getQuartiles);
dunnRoutes.get("/dunn/segments", getSegments);
