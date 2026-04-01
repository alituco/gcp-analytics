import { Router } from "express";

import {
  getCogsItemsList,
  getCogsMappingsList,
  getCogsReviewCandidateQueue,
  getCogsStoreItemMetrics,
  getCogsStoreDayMetrics,
  getCogsUnmappedQueue,
  postCogsMappingsReset,
  postCogsCost,
  postCogsMapping,
} from "../controllers/cogs.controller";
import { requireAuth } from "../middleware/requireAuth";

export const cogsRoutes = Router();

cogsRoutes.get(
  "/:brand/cogs/unmapped-items",
  requireAuth,
  getCogsUnmappedQueue,
);
cogsRoutes.get("/:brand/cogs/items", requireAuth, getCogsItemsList);
cogsRoutes.get(
  "/:brand/cogs/review-candidates",
  requireAuth,
  getCogsReviewCandidateQueue,
);
cogsRoutes.get("/:brand/cogs/mappings", requireAuth, getCogsMappingsList);
cogsRoutes.post("/:brand/cogs/mappings", requireAuth, postCogsMapping);
cogsRoutes.post(
  "/:brand/cogs/mappings/reset",
  requireAuth,
  postCogsMappingsReset,
);
cogsRoutes.post("/:brand/cogs/costs", requireAuth, postCogsCost);
cogsRoutes.get("/:brand/cogs/store-day", requireAuth, getCogsStoreDayMetrics);
cogsRoutes.get(
  "/:brand/cogs/store-items",
  requireAuth,
  getCogsStoreItemMetrics,
);
