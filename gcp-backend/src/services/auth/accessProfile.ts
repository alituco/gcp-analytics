import type { Request } from "express";
import type { RequestAuthContext } from "./authorization.service";

const REPORTING_READ_PATHS = new Set([
  "/auth/me",
  "/auth/brands",
  "/stores",
  "/dunn/kpis",
  "/dunn/daily-trend",
  "/dunn/time-horizons",
  "/dunn/leaderboard",
  "/dunn/sales-channels",
  "/dunn/daypart-sales",
  "/dunn/segments",
  "/dunn/hourly-sales",
  "/dunn/weekly-summary",
  "/dunn/weekly-stores",
  "/dunn/weekly-channel-mix",
  "/dunn/store-weekly-history",
]);

/** Restrict every authenticated API, including legacy controllers, centrally. */
export function canAccessProfileRoute(
  authz: RequestAuthContext,
  req: Pick<Request, "method" | "baseUrl" | "path" | "query">,
): boolean {
  if (authz.accessProfile !== "dbac_reporting") return true;

  // baseUrl also includes router.use mounts (e.g. /api/dbac/channels).
  const path = `${req.baseUrl}${req.path}`
    .replace(/^\/api(?=\/|$)/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  // DBAC routes separately enforce read vs. manage, with no admin override.
  if (path.startsWith("/dbac/")) return true;
  // These exact lifecycle endpoints manage only the caller's own identity.
  // Their handlers still enforce Origin, fresh authentication and account binding.
  if (
    req.method === "POST" &&
    (path === "/auth/google/link" || path === "/auth/logout")
  )
    return true;
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  if (!REPORTING_READ_PATHS.has(path)) return false;

  // Preserve the existing Dunn store ACL; a reporting grant adds no stores and
  // must not open another restaurant brand through the shared store endpoint.
  if (path === "/stores") {
    const brands = (
      Array.isArray(req.query.brand) ? req.query.brand : [req.query.brand]
    ).flatMap((value) => String(value ?? "").split(","));
    return brands.every((brand) => brand.trim() === "dunn_brothers");
  }
  return true;
}
