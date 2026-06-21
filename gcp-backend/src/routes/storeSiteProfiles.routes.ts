import { Router } from "express";
import {
  getStoreSiteProfiles,
  putStoreSiteProfile,
} from "../controllers/storeSiteProfiles.controller";
import { requireAuth } from "../middleware/requireAuth";

export const storeSiteProfilesRoutes = Router();

storeSiteProfilesRoutes.get(
  "/store-site-profiles",
  requireAuth,
  getStoreSiteProfiles,
);
storeSiteProfilesRoutes.put(
  "/store-site-profiles/:storeId",
  requireAuth,
  putStoreSiteProfile,
);
