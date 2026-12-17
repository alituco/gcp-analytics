import { scheduleRecipePrices } from "../repositories/recipePriceSnapshots.repo";
import { Router } from "express";
import { blockImpersonatedSecurityActions } from "../services/auth/impersonation";
import { accessManagementRoutes } from "./access.routes";
import { enrollmentRoutes } from "./enrollment.routes";
import { healthRoutes } from "./health.routes";
import { mooyahSalesRoutes } from "./mooyahSales.routes";
import { recipeCatalogRoutes } from "./recipeCatalog.routes";
import { itradeRoutes } from "./itrade.routes";
import { dunnRoutes } from "./dunn.routes";
import { dunnItemSalesRoutes } from "./dunnItemSales.routes";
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
import { shopifyChannelsRoutes } from "./shopifyChannels.routes";
import { shopifyCustomerOrderReviewRoutes } from "./shopifyCustomerOrderReview.routes";
import { shopifyCustomerOrderRoutingRoutes } from "./shopifyCustomerOrderRouting.routes";
import { shopifyOrderShippingRoutes } from "./shopifyOrderShipping.routes";

export const routes = Router();
routes.use(blockImpersonatedSecurityActions);

routes.use(enrollmentRoutes);
routes.use(accessManagementRoutes);

routes.use(healthRoutes);
routes.use(mooyahSalesRoutes);
routes.use(["/admin/itrade", "/recipe-catalog/mooyah"], (req, res, next) => {
  if (["POST", "PATCH", "PUT", "DELETE"].includes(req.method)) {
    res.once("finish", () => {
      if (res.statusCode >= 200 && res.statusCode < 300) scheduleRecipePrices();
    });
  }
  next();
});
routes.use("/admin/itrade", itradeRoutes);
routes.use(recipeCatalogRoutes);
routes.use(dunnRoutes);
routes.use(dunnItemSalesRoutes);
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
routes.use(shopifyChannelsRoutes);
routes.use(shopifyCustomerOrderReviewRoutes);
routes.use(shopifyCustomerOrderRoutingRoutes);
routes.use(shopifyOrderShippingRoutes);
