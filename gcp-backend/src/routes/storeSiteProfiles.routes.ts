import { Router } from "express";
import {
  getStoreSiteProfiles,
  putStoreSiteProfile,
} from "../controllers/storeSiteProfiles.controller";
import { requireAuth } from "../middleware/requireAuth";

const router = Router();

router.get("/store-site-profiles", requireAuth, getStoreSiteProfiles);
router.put("/store-site-profiles/:storeId", requireAuth, putStoreSiteProfile);

export default router;
