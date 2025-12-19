import { Router } from "express";
import { hello, listStores, dashboard } from "../controllers/dunn.controller";

export const dunnRoutes = Router();

dunnRoutes.get("/dunn/hello", hello);

dunnRoutes.get("/dunn/stores", listStores);

dunnRoutes.get("/dunn/dashboard", dashboard);
