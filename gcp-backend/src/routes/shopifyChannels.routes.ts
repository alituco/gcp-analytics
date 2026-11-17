import { auditUser, type ActingRequest } from "../services/auth/impersonation";
import { Router } from "express";
import { requireAuth } from "../middleware/requireAuth";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import {
  canReadDbacSales,
  canManageDbacSales,
} from "../services/dbacSales/access";
import {
  getChannelAccounts,
  getChannelAudit,
  validateAuditCustomerId,
  getChannelReview,
  lookupChannelOrder,
  previewAssignment,
  saveAssignment,
  validateAssignment,
  ChannelError,
} from "../repositories/shopifyChannels.repo";
import { parseFilters, parsePagination } from "../services/dbacSales/filters";
import { ReportingCutoffError } from "../services/dbacSales/reportingCutoff";
import {
  getMissingPrices,
  saveMissingPrice,
  validatePriceResolution,
} from "../repositories/dbacMissingPrices.repo";
import {
  getOrderPricing,
  getOrderPricingList,
  getOrderPricingOrder,
  validatePricingOrderId,
  validatePricingListOptions,
  saveOrderPricing,
  validateOrderPricing,
} from "../repositories/dbacOrderPricing.repo";
import {
  getWorkbookReview,
  saveWorkbookReview,
  validateWorkbookOrderId,
  validateWorkbookReview,
} from "../repositories/dbacWorkbookReview.repo";
import {
  customerId,
  customerPage,
  getCustomers,
  getCustomerOrders,
} from "../repositories/shopifyCustomers.repo";
import {
  getOngoingReview,
  getOngoingOrderReview,
  saveOngoingOrderReview,
  validateOngoingOrderId,
  validateOngoingReview,
} from "../repositories/dbacOngoingReview.repo";
export const shopifyChannelsRoutes = Router();
shopifyChannelsRoutes.use(
  "/dbac/channels",
  requireAuth,
  async (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const auth = await requireRequestAuthContext(req, res);
    if (!auth) return;
    if (
      !(req.method === "GET" || req.method === "HEAD"
        ? canReadDbacSales(auth)
        : canManageDbacSales(auth))
    ) {
      res.status(403).json({
        error: "Explicit DBAC access required for this operation.",
      });
      return;
    }
    res.locals.channelActor = String(auditUser(req, auth.user).id);
    res.locals.workbookActor = {
      id: String(auditUser(req, auth.user).id),
      name:
        ((req as ActingRequest).impersonation &&
          (req as ActingRequest).authActor?.displayName) ||
        auth.user.full_name?.trim() ||
        auth.user.name?.trim() ||
        [auth.user.first_name, auth.user.last_name]
          .filter(Boolean)
          .join(" ")
          .trim() ||
        null,
      email: auditUser(req, auth.user).email || null,
    };
    next();
  },
);
const endpoint =
  (
    fn: (
      req: import("express").Request,
      res: import("express").Response,
    ) => Promise<unknown>,
  ): import("express").RequestHandler =>
  async (req, res) => {
    try {
      res.json(await fn(req, res));
    } catch (e) {
      if (e instanceof ChannelError || e instanceof ReportingCutoffError) {
        res.status(e.status).json({ error: e.message });
        return;
      }
      console.error("[shopify-channels]", {
        code: (e as { code?: string }).code,
      });
      res.status(500).json({ error: "Unable to process category mapping." });
    }
  };
shopifyChannelsRoutes.get(
  "/dbac/channels/ongoing-review",
  endpoint(async () => getOngoingReview()),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/ongoing-order-review",
  endpoint(async (req) =>
    getOngoingOrderReview(validateOngoingOrderId(req.query.orderId)),
  ),
);
shopifyChannelsRoutes.post(
  "/dbac/channels/ongoing-order-review",
  endpoint(async (req, res) =>
    saveOngoingOrderReview(
      validateOngoingReview(req.body),
      res.locals.workbookActor,
    ),
  ),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/workbook-review",
  endpoint(async (req) =>
    getWorkbookReview(validateWorkbookOrderId(req.query.orderId)),
  ),
);
shopifyChannelsRoutes.post(
  "/dbac/channels/workbook-review",
  endpoint(async (req, res) =>
    saveWorkbookReview(
      validateWorkbookReview(req.body),
      res.locals.workbookActor,
    ),
  ),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/order-pricing-list",
  endpoint(async (req) => {
    let filters;
    try {
      filters = parseFilters(req.query);
    } catch (error) {
      throw new ChannelError((error as Error).message);
    }
    return getOrderPricingList(filters, validatePricingListOptions(req.query));
  }),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/order-pricing-order",
  endpoint(async (req) => {
    let filters;
    try {
      filters = parseFilters(req.query);
    } catch (error) {
      throw new ChannelError((error as Error).message);
    }
    return getOrderPricingOrder(
      filters,
      validatePricingOrderId(req.query.orderId),
    );
  }),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/order-pricing",
  endpoint(async (req) => {
    let filters;
    try {
      filters = parseFilters(req.query);
    } catch (e) {
      throw new ChannelError((e as Error).message);
    }
    return getOrderPricing(filters);
  }),
);
shopifyChannelsRoutes.post(
  "/dbac/channels/order-pricing",
  endpoint(async (req, res) =>
    saveOrderPricing(validateOrderPricing(req.body), res.locals.channelActor),
  ),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/missing-prices",
  endpoint(async (req) => {
    let filters;
    try {
      filters = parseFilters(req.query);
    } catch (e) {
      throw new ChannelError((e as Error).message);
    }
    return getMissingPrices({
      ...filters,
      dateBasis: "sales",
      workbookHistory: true,
    });
  }),
);
shopifyChannelsRoutes.post(
  "/dbac/channels/missing-prices",
  endpoint(async (req, res) =>
    saveMissingPrice(
      validatePriceResolution(req.body),
      res.locals.channelActor,
    ),
  ),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/customers",
  endpoint(async (req) =>
    getCustomers(
      req.query.q,
      customerPage(req.query),
      req.query.filter,
      req.query.accountId,
    ),
  ),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/customer-orders",
  endpoint(async (req) =>
    getCustomerOrders(
      customerId(req.query.customerId),
      customerPage(req.query),
    ),
  ),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/accounts",
  endpoint(async () => getChannelAccounts()),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/audit",
  endpoint(async (req) => ({
    events: await getChannelAudit(
      validateAuditCustomerId(req.query.customerId),
    ),
  })),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/lookup",
  endpoint(async (req) =>
    lookupChannelOrder(
      String(req.query.q ?? ""),
      String(req.query.kind ?? "number"),
    ),
  ),
);
shopifyChannelsRoutes.get(
  "/dbac/channels/review",
  endpoint(async (req) => {
    let p;
    try {
      p = parsePagination(req.query);
    } catch (e) {
      throw new ChannelError((e as Error).message);
    }
    const status = String(req.query.status ?? "pending");
    if (!["pending", "all"].includes(status))
      throw new ChannelError("Choose a valid review status.");
    return getChannelReview(p.page, p.pageSize, p.q, status);
  }),
);
shopifyChannelsRoutes.post(
  "/dbac/channels/preview",
  endpoint(async (req) => previewAssignment(validateAssignment(req.body))),
);
shopifyChannelsRoutes.post(
  "/dbac/channels/assignments",
  endpoint(async (req, res) =>
    saveAssignment(
      validateAssignment(req.body),
      req.body.expectedRevision,
      req.body.previewToken,
      res.locals.channelActor,
    ),
  ),
);
