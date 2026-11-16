import type { Request, Response } from "express";
import { pool } from "../config/db";
import { AccessHttpError } from "../services/accessV2/http";
import { buildRequestAuthContext } from "../services/auth/authorization.service";
import {
  ACT_AS_HEADER,
  actAsUserId,
  auditImpersonation,
  impersonationMetadata,
  requireImpersonationActor,
  type ActingRequest,
} from "../services/auth/impersonation";

async function respond(
  req: Request,
  res: Response,
  work: (request: ActingRequest) => Promise<unknown>,
) {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const request = req as ActingRequest;
    if (!request.authActor)
      throw new AccessHttpError("ACTOR_PLATFORM_REQUIRED");
    await requireImpersonationActor(pool, request.authActor);
    return res.json(await work(request));
  } catch (error) {
    return res
      .status(error instanceof AccessHttpError ? error.status : 503)
      .json({
        error: "forbidden",
        code:
          error instanceof AccessHttpError
            ? error.code
            : "TEMPORARILY_UNAVAILABLE",
      });
  }
}
export function searchAccounts(req: Request, res: Response) {
  return respond(req, res, async (request) => {
    const q = req.query.q ?? "",
      limitRaw = req.query.limit ?? "25",
      cursorRaw = req.query.cursor;
    if (
      typeof q !== "string" ||
      q.length > 200 ||
      typeof limitRaw !== "string" ||
      !/^[1-9][0-9]?$/.test(limitRaw) ||
      Number(limitRaw) > 50
    )
      throw new AccessHttpError("INVALID_ACCOUNT_SEARCH");
    const cursor = actAsUserId(cursorRaw) ?? 0,
      limit = Number(limitRaw);
    const pattern = `%${q.trim().replace(/[\\%_]/g, "\\$&")}%`;
    const result = await pool.query(
      `SELECT u.id,u.email,u.is_active,u.authorization_version,r.state,
       COALESCE(NULLIF(to_jsonb(u)->>'full_name',''),NULLIF(to_jsonb(u)->>'name',''),
         NULLIF(concat_ws(' ',to_jsonb(u)->>'first_name',to_jsonb(u)->>'last_name'),''),u.email) AS display_name
       FROM public.users u LEFT JOIN public.authorization_rollout_state r ON r.user_id=u.id
       WHERE u.id>$1 AND (u.email ILIKE $2 OR concat_ws(' ',to_jsonb(u)->>'full_name',to_jsonb(u)->>'name',to_jsonb(u)->>'first_name',to_jsonb(u)->>'last_name') ILIKE $2)
       ORDER BY u.id LIMIT $3`,
      [cursor, pattern, limit + 1],
    );
    const rows = result.rows.slice(0, limit);
    return {
      accounts: rows.map((row) => {
        const self = Number(row.id) === request.authActor!.userId;
        const canSwitch =
          !self &&
          row.is_active &&
          (row.authorization_version === 1 ||
            (row.authorization_version === 2 && row.state === "v2_enforced"));
        return {
          id: Number(row.id),
          email: row.email,
          displayName: row.display_name,
          isActive: row.is_active,
          authorizationVersion: row.authorization_version,
          canSwitch,
          ...(!canSwitch
            ? {
                unavailableReason: self
                  ? "self"
                  : !row.is_active
                    ? "inactive"
                    : "access_unavailable",
              }
            : {}),
        };
      }),
      nextCursor:
        result.rows.length > limit ? String(rows[rows.length - 1].id) : null,
    };
  });
}
export function startImpersonation(req: Request, res: Response) {
  return respond(req, res, async (request) => {
    if (
      !req.body ||
      typeof req.body !== "object" ||
      Array.isArray(req.body) ||
      Object.keys(req.body).some((key) => key !== "targetUserId") ||
      !["number", "string"].includes(typeof req.body.targetUserId)
    )
      throw new AccessHttpError("INVALID_ACT_AS_USER");
    const targetUserId = actAsUserId(String(req.body.targetUserId))!;
    if (targetUserId === request.authActor!.userId)
      throw new AccessHttpError("ACT_AS_SELF");
    const target = await buildRequestAuthContext(targetUserId, {
      method: "GET",
      baseUrl: "/api",
      path: "/auth/me",
      query: {},
      headers: {},
    } as Request);
    if (!target) throw new AccessHttpError("ACT_AS_TARGET_UNAVAILABLE");
    await auditImpersonation(
      request.authActor!,
      targetUserId,
      "impersonation.started",
      { effectiveUserId: targetUserId },
    );
    return {
      impersonation: impersonationMetadata(request.authActor!, targetUserId),
    };
  });
}
export function stopImpersonation(req: Request, res: Response) {
  return respond(req, res, async (request) => {
    const targetUserId = actAsUserId(req.headers[ACT_AS_HEADER]);
    if (targetUserId !== undefined)
      await auditImpersonation(
        request.authActor!,
        targetUserId,
        "impersonation.stopped",
        { effectiveUserId: targetUserId },
      );
    return { ok: true };
  });
}
