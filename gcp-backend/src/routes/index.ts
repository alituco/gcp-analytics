import { Router } from "express";
import { healthRoutes } from "./health.routes";
import { dunnRoutes } from "./dunn.routes";
import { authRoutes } from "./auth.routes";
import { storesRoutes } from "./stores.routes";
import { storeSiteProfilesRoutes } from "./storeSiteProfiles.routes";
import { rustyRoutes } from "./rusty.routes";
import { reportRoutes } from "./reports.routes";
import { cogsRoutes } from "./cogs.routes";
import { dataValidationRoutes } from "./dataValidation.routes";
import { ezcaterPortalRoutes } from "./ezcaterPortal.routes";
import { ezcaterOverviewRoutes } from "./ezcaterOverview.routes";
import { dbacSalesRoutes } from "./dbacSales.routes";

export const routes = Router();

routes.use(healthRoutes);
routes.use(dunnRoutes);
routes.use(authRoutes);
routes.use(storesRoutes);
routes.use(storeSiteProfilesRoutes);
routes.use(rustyRoutes);
routes.use(reportRoutes);
routes.use(cogsRoutes);
routes.use(dataValidationRoutes);
routes.use(ezcaterPortalRoutes);
routes.use(ezcaterOverviewRoutes);
routes.use(dbacSalesRoutes);
