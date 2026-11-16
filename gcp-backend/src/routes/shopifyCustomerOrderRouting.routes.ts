import { auditUser, type ActingRequest } from "../services/auth/impersonation";
import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/requireAuth";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import {
  canReadDbacSales,
  canManageDbacSales,
} from "../services/dbacSales/access";
import { ChannelError } from "../repositories/shopifyChannels.repo";
import {
  getCustomerOrderRouting,
  saveCustomerOrderRouting,
  validateCustomerOrderRoutingId,
  validateCustomerOrderRouting,
} from "../repositories/dbacCustomerOrderRouting.repo";

export const shopifyCustomerOrderRoutingRoutes = Router();
const path = "/dbac/channels/customer-order-routing";
shopifyCustomerOrderRoutingRoutes.use(
  path,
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
    res.locals.orderRoutingActor = {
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
    fn: (req: Request, res: Response) => Promise<unknown>,
  ): import("express").RequestHandler =>
  async (req, res) => {
    try {
      res.json(await fn(req, res));
    } catch (error) {
      if (error instanceof ChannelError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      console.error("[shopify-customer-order-routing]", {
        code: (error as { code?: string }).code,
      });
      res
        .status(500)
        .json({ error: "Unable to save this order's destination." });
    }
  };
shopifyCustomerOrderRoutingRoutes.get(
  path,
  endpoint(async (req) =>
    getCustomerOrderRouting(validateCustomerOrderRoutingId(req.query.orderId)),
  ),
);
shopifyCustomerOrderRoutingRoutes.post(
  path,
  endpoint(async (req, res) =>
    saveCustomerOrderRouting(
      validateCustomerOrderRouting(req.body),
      res.locals.orderRoutingActor,
    ),
  ),
);
