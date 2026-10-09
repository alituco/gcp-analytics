import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/requireAuth";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import { parseFilters, parsePagination } from "../services/dbacSales/filters";
import { canReadDbacSales } from "../services/dbacSales/access";
import {
  getDbacOrders,
  getDbacSales,
  getDbacWorkbookExclusions,
} from "../repositories/dbacSales.repo";
import { getDbacFiscalPeriods } from "../repositories/dbacFiscalPeriods.repo";

export const dbacSalesRoutes = Router();
async function authorize(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  const auth = await requireRequestAuthContext(req, res);
  if (!auth) return false;
  if (!canReadDbacSales(auth)) {
    res.status(403).json({
      error: "Administrator and Dunn Brothers analytics access required.",
    });
    return false;
  }
  return true;
}
function failure(res: Response, error: unknown) {
  const status = (error as { status?: number }).status;
  if (status === 400 || status === 422 || status === 503)
    return res.status(status).json({ error: (error as Error).message });
  console.error("[dbac-sales] read failed", {
    code: (error as { code?: string }).code,
  });
  return res.status(500).json({ error: "Unable to load Shopify sales." });
}
dbacSalesRoutes.get("/dbac/fiscal-periods", requireAuth, async (req, res) => {
  if (!(await authorize(req, res))) return;
  try {
    return res.json(await getDbacFiscalPeriods());
  } catch (error) {
    return failure(res, error);
  }
});
dbacSalesRoutes.get(
  "/dbac/workbook-exclusions",
  requireAuth,
  async (req, res) => {
    if (!(await authorize(req, res))) return;
    const year = req.query.year ?? "all";
    if (typeof year !== "string" || (year !== "all" && !/^20\d{2}$/.test(year)))
      return res
        .status(400)
        .json({ error: "Choose a fiscal year or all years." });
    try {
      return res.json(
        await getDbacWorkbookExclusions(year === "all" ? year : Number(year)),
      );
    } catch (error) {
      return failure(res, error);
    }
  },
);
dbacSalesRoutes.get("/dbac/sales", requireAuth, async (req, res) => {
  if (!(await authorize(req, res))) return;
  let filters;
  try {
    filters = parseFilters(req.query);
  } catch (error) {
    return res.status(400).json({ error: (error as Error).message });
  }
  try {
    return res.json(await getDbacSales(filters));
  } catch (error) {
    return failure(res, error);
  }
});
dbacSalesRoutes.get("/dbac/orders", requireAuth, async (req, res) => {
  if (!(await authorize(req, res))) return;
  let filters, pagination;
  try {
    filters = parseFilters(req.query);
    pagination = parsePagination(req.query);
  } catch (error) {
    return res.status(400).json({ error: (error as Error).message });
  }
  try {
    return res.json(
      await getDbacOrders(
        filters,
        pagination.page,
        pagination.pageSize,
        pagination.q,
      ),
    );
  } catch (error) {
    return failure(res, error);
  }
});
