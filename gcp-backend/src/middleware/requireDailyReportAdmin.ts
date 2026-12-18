import type { RequestHandler } from "express";
import { hasPlatformAccess } from "../services/accessV2/policy";
import { getAccessExecution } from "../services/accessV2/runtime";

// Run after requireAuth. Only the effective identity in the selected context
// may open reports, including legacy Flash routes and acting-as sessions.
// Account-wide role labels and legacy Plum capabilities don't prove that.
export const requireDailyReportAdmin: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (!hasPlatformAccess(getAccessExecution()?.context)) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  next();
};
