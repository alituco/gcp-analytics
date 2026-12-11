import { canReadAccessModule } from "../services/accessV2/readBoundary";
import { Router } from "express";
import { requireAuth } from "../middleware/requireAuth";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import { parseFilters } from "../services/ezcaterOverview/summary";
import { getEzcaterOverview } from "../repositories/ezcaterOverview.repo";

export const ezcaterOverviewRoutes = Router();
ezcaterOverviewRoutes.get(
  "/catering/:brand/overview",
  requireAuth,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const auth = await requireRequestAuthContext(req, res);
    if (!auth) return;
    if (
      auth.role !== "admin" &&
      !canReadAccessModule("ezcater-overview", String(req.params.brand))
    )
      return res.status(403).json({ error: "Administrator access required." });
    const brand = String(req.params.brand);
    if (
      !["rusty_taco", "dunn_brothers"].includes(brand) ||
      !auth.hasBrandAccess(brand) ||
      !auth.hasCapability("analytics.read")
    )
      return res.status(403).json({ error: "Brand access required." });
    const allowed = auth.accessibleStoreIdsByBrand[brand] ?? [];
    let filters;
    try {
      filters = parseFilters(req.query, allowed);
    } catch (error) {
      return res.status(400).json({ error: (error as Error).message });
    }
    try {
      return res.json(await getEzcaterOverview(brand, allowed, filters));
    } catch {
      console.error("[ezcater-overview] read failed", { brand });
      return res
        .status(500)
        .json({ error: "Unable to load catering overview." });
    }
  },
);
