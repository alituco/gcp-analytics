import { Router } from "express";
import { healthRoutes } from "./health.routes";
import { dunnRoutes } from "./dunn.routes";
import { authRoutes } from "./auth.routes";
import storesRoutes from "./stores.routes";

export const routes = Router();

routes.use(healthRoutes);
routes.use(dunnRoutes);
routes.use(authRoutes);
routes.use(storesRoutes);
