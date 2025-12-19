import { Router } from "express";
import { healthRoutes } from "./health.routes";
import { dunnRoutes } from "./dunn.routes";

export const routes = Router();

routes.use(healthRoutes);
routes.use(dunnRoutes);
