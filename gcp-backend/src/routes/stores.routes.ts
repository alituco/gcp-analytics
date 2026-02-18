import { Router } from "express";
import { getStores } from "../controllers/stores.controller";
import { requireAuth } from "../middleware/requireAuth";

const router = Router();

router.get("/stores", requireAuth, getStores);

export default router;
