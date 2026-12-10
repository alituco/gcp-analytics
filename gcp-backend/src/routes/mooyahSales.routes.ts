import { Router } from "express";
import { getMooyahSales } from "../controllers/mooyahSales.controller";
import { requireAuth } from "../middleware/requireAuth";

export const mooyahSalesRoutes = Router();
mooyahSalesRoutes.get(
  "/mooyah/sales/daily",
  requireAuth,
  getMooyahSales("daily"),
);
mooyahSalesRoutes.get(
  "/mooyah/sales/weekly",
  requireAuth,
  getMooyahSales("weekly"),
);
mooyahSalesRoutes.get(
  "/mooyah/sales/hourly",
  requireAuth,
  getMooyahSales("hourly"),
);
