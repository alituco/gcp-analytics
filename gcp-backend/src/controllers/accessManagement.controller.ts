import type { Request, Response } from "express";
import { pool } from "../config/db";
import {
  AccessManagementService,
  type ManagementActor,
  type ManagementCommand,
  type ManagementTarget,
} from "../services/accessV2/management.service";
import { AccessManagementError } from "../services/accessV2/managementInput";

export function createAccessManagementController(
  service: AccessManagementService,
) {
  const actor = (req: Request): ManagementActor => ({
    userId: Number(
      (req as Request & { auth?: { userId?: number } }).auth?.userId,
    ),
    contextHeader: req.headers["x-access-context"],
  });
  const respond = async (res: Response, run: () => Promise<unknown>) => {
    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("Referrer-Policy", "no-referrer");
    try {
      return res.json(await run());
    } catch (error) {
      const known = error instanceof AccessManagementError;
      return res
        .status(known ? error.status : 503)
        .json({ error: known ? error.code : "access_management_unavailable" });
    }
  };
  return {
    overview: (req: Request, res: Response) =>
      respond(res, () => service.overview(actor(req))),
    team: (req: Request, res: Response) =>
      respond(res, () =>
        service.team(actor(req), String(req.params.organizationId)),
      ),
    franchiseeTeam: (req: Request, res: Response) =>
      respond(res, () =>
        service.franchiseeTeam(actor(req), String(req.params.franchiseeId)),
      ),
    mutate: (command: ManagementCommand) => (req: Request, res: Response) =>
      respond(res, () => {
        const target: ManagementTarget = {};
        for (const name of [
          "franchiseeId",
          "organizationId",
          "userId",
          "storeId",
          "membershipId",
          "invitationId",
        ] as const) {
          if (req.params[name] !== undefined)
            target[name] = String(req.params[name]);
        }
        return service.mutate(actor(req), command, target, req.body);
      }),
  };
}

export const accessManagementController = createAccessManagementController(
  new AccessManagementService(pool),
);
