import { Router } from "express";
import { requireAuth } from "../middleware/requireAuth";
import {
  deleteDunnItemSalesGroup,
  getDunnItemSalesBootstrap,
  getDunnItemSalesGroupAudit,
  getDunnItemSalesGroups,
  postDunnItemSalesCatalog,
  postDunnItemSalesExport,
  postDunnItemSalesGroup,
  putDunnItemSalesGroup,
} from "../controllers/dunnItemSales.controller";

export const dunnItemSalesRoutes = Router();
const root = "/dunn/item-sales";
dunnItemSalesRoutes.get(
  `${root}/bootstrap`,
  requireAuth,
  getDunnItemSalesBootstrap,
);
dunnItemSalesRoutes.get(`${root}/groups`, requireAuth, getDunnItemSalesGroups);
dunnItemSalesRoutes.post(`${root}/groups`, requireAuth, postDunnItemSalesGroup);
dunnItemSalesRoutes.put(
  `${root}/groups/:id`,
  requireAuth,
  putDunnItemSalesGroup,
);
dunnItemSalesRoutes.delete(
  `${root}/groups/:id`,
  requireAuth,
  deleteDunnItemSalesGroup,
);
dunnItemSalesRoutes.get(
  `${root}/audit`,
  requireAuth,
  getDunnItemSalesGroupAudit,
);
dunnItemSalesRoutes.get(
  `${root}/groups/:id/audit`,
  requireAuth,
  getDunnItemSalesGroupAudit,
);
dunnItemSalesRoutes.post(
  `${root}/catalog`,
  requireAuth,
  postDunnItemSalesCatalog,
);
dunnItemSalesRoutes.post(
  `${root}/export`,
  requireAuth,
  postDunnItemSalesExport,
);
