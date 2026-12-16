import { Router } from "express";
import { dashboardSource } from "../services/sales/dashboardSources";
import {
  getMooyahSales,
  mooyahStoreComp,
} from "../controllers/mooyahSales.controller";
import { requireAuth } from "../middleware/requireAuth";

export const mooyahSalesRoutes = Router();
mooyahSalesRoutes.get("/mooyah/plum/store-comp", requireAuth, mooyahStoreComp);
mooyahSalesRoutes.put("/mooyah/plum/store-comp", requireAuth, mooyahStoreComp);
mooyahSalesRoutes.get(
  "/mooyah/sales/daily",
  requireAuth,
  dashboardSource("mooyah", "daily"),
  getMooyahSales("daily"),
);
mooyahSalesRoutes.get(
  "/mooyah/sales/weekly",
  requireAuth,
  dashboardSource("mooyah", "weekly"),
  getMooyahSales("weekly"),
);
mooyahSalesRoutes.get(
  "/mooyah/sales/hourly",
  requireAuth,
  dashboardSource("mooyah", "hourly"),
  getMooyahSales("hourly"),
);
