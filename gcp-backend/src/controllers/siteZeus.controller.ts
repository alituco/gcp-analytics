import type { Request, Response } from "express";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import { canReadAccessModule } from "../services/accessV2/readBoundary";
import { getAccessExecution } from "../services/accessV2/runtime";
import {
  SITEZEUS_LOCATIONS,
  SITEZEUS_REVENUE_STATS,
} from "../services/siteZeus/siteZeusData";

/** The brand dataset includes prospective sites, so only approved corporate readers or platform administrators can receive it. */
export async function getSiteZeus(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;
  const execution = getAccessExecution();
  const permitted = execution
    ? canReadAccessModule("site-zeus", "rusty_taco")
    : authz.role === "admin" && authz.hasBrandAccess("rusty_taco");
  if (!permitted) return res.status(403).json({ error: "forbidden" });
  res.setHeader("Cache-Control", "private, no-store");
  return res.json({
    brandKey: "rusty_taco",
    locations: SITEZEUS_LOCATIONS,
    revenueStats: SITEZEUS_REVENUE_STATS,
  });
}
