import { Router } from "express";

import {
  deleteCogsComboParentEntry,
  deleteCogsAttributionExclusionEntry,
  getCogsAttributionExclusionsList,
  getCogsComboParentsList,
  getCogsComboItemReceiptExamples,
  getCogsItemsList,
  getCogsMappingNotesList,
  getCogsMappingReceiptExamples,
  getCogsMappingsList,
  getCogsItemSummaryMetrics,
  getCogsReceiptDetails,
  getCogsReviewCandidateQueue,
  getCogsStoreItemMetrics,
  getCogsStoreDayMetrics,
  getCogsSalesSyncAdmin,
  getCogsUnmappedQueue,
  postCogsComboParent,
  postCogsAttributionExclusion,
  postCogsLinkItems,
  postCogsMappingsReset,
  postCogsMappingNote,
  postCogsCost,
  postCogsMapping,
  postCogsSalesSyncRun,
  putCogsSalesSyncAdmin,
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
cogsRoutes.get(
  "/:brand/cogs/mapping-notes",
  requireAuth,
  getCogsMappingNotesList,
);
cogsRoutes.get(
  "/:brand/cogs/attribution-exclusions",
  requireAuth,
  getCogsAttributionExclusionsList,
);
cogsRoutes.get(
  "/:brand/cogs/combo-parents",
  requireAuth,
  getCogsComboParentsList,
);
cogsRoutes.get(
  "/:brand/cogs/mapping-receipts",
  requireAuth,
  getCogsMappingReceiptExamples,
);
cogsRoutes.get(
  "/:brand/cogs/combo-item-receipts",
  requireAuth,
  getCogsComboItemReceiptExamples,
);
cogsRoutes.get(
  "/:brand/cogs/receipt-details",
  requireAuth,
  getCogsReceiptDetails,
);
cogsRoutes.post("/:brand/cogs/mappings", requireAuth, postCogsMapping);
cogsRoutes.post(
  "/:brand/cogs/mappings/link-items",
  requireAuth,
  postCogsLinkItems,
);
cogsRoutes.post("/:brand/cogs/mapping-notes", requireAuth, postCogsMappingNote);
cogsRoutes.post(
  "/:brand/cogs/attribution-exclusions",
  requireAuth,
  postCogsAttributionExclusion,
);
cogsRoutes.post("/:brand/cogs/combo-parents", requireAuth, postCogsComboParent);
cogsRoutes.delete(
  "/:brand/cogs/attribution-exclusions",
  requireAuth,
  deleteCogsAttributionExclusionEntry,
);
cogsRoutes.delete(
  "/:brand/cogs/combo-parents",
  requireAuth,
  deleteCogsComboParentEntry,
);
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
cogsRoutes.get(
  "/:brand/cogs/item-summary",
  requireAuth,
  getCogsItemSummaryMetrics,
);
cogsRoutes.get("/:brand/cogs/sync-admin", requireAuth, getCogsSalesSyncAdmin);
cogsRoutes.put("/:brand/cogs/sync-admin", requireAuth, putCogsSalesSyncAdmin);
cogsRoutes.post(
  "/:brand/cogs/sync-admin/runs",
  requireAuth,
  postCogsSalesSyncRun,
);
