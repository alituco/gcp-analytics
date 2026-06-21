import { Router } from "express";
import { getStores } from "../controllers/stores.controller";
import { requireAuth } from "../middleware/requireAuth";

export const storesRoutes = Router();

storesRoutes.get("/stores", requireAuth, getStores);
