import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { PoolClient } from "pg";
import { pool } from "../../config/db";
import { AccessHttpError } from "../accessV2/http";
import { classifyAccessOperation } from "../accessV2/operations";
import { legacyCredentialsAllowed } from "./authHttp";
import { getCognitoConfig } from "./cognito/config";
import type { RequestAuthContext } from "./authorization.service";

export const ACT_AS_HEADER = "x-act-as-user";
export type AuthActor = Readonly<{
  userId: number;
  email: string;
  displayName?: string;
  role: string;
  legacyIssuedAt?: number;
  legacyExpiresAt?: number;
  sessionId?: string;
  sessionTokenHash?: string;
  sessionProvider?: string;
}>;
export type Impersonation = Readonly<{
  active: true;
  mode: "full";
  actor: Readonly<{ id: number; email: string; displayName: string }>;
  targetUserId: number;
}>;
export type ActingRequest = Request & {
  authActor?: AuthActor;
  impersonation?: Impersonation;
  canSwitchAccounts?: boolean;
  authz?: RequestAuthContext;
  auth?: { userId: number; email?: string; role?: string };
};
const acting = new AsyncLocalStorage<{
  actor: AuthActor;
  effectiveUserId: number;
}>();
export const getActingIdentity = () => acting.getStore();
export function runWithActingIdentity<T>(
  actor: AuthActor,
  effectiveUserId: number,
  work: () => T,
): T {
  return acting.run({ actor, effectiveUserId }, work);
}
export function auditActor(req: Request) {
  const request = req as ActingRequest;
  const actor = request.authActor;
  return actor
    ? { userId: actor.userId, email: actor.email, role: actor.role }
    : request.auth;
}
export function auditUser(
  req: Request,
  effective: { id: number; email: string },
) {
  const actor = (req as ActingRequest).authActor;
  return actor ? { id: actor.userId, email: actor.email } : effective;
}
export function actAsUserId(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[1-9][0-9]{0,15}$/.test(value))
    throw new AccessHttpError("INVALID_ACT_AS_USER");
  const id = Number(value);
  if (!Number.isSafeInteger(id))
    throw new AccessHttpError("INVALID_ACT_AS_USER");
  return id;
}
export function requestPath(req: Pick<Request, "baseUrl" | "path">): string {
  return `${req.baseUrl}${req.path}`
    .replace(/^\/api(?=\/|$)/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}
export function isImpersonationControl(req: Request): boolean {
  return [
    "/access/admin/accounts",
    "/access/impersonation/start",
    "/access/impersonation/stop",
  ].includes(requestPath(req));
}
export function impersonationSecurityOperation(
  req: Pick<Request, "baseUrl" | "path">,
) {
  const path = requestPath(req);
  return (
    (path.startsWith("/auth/") &&
      !["/auth/me", "/auth/brands", "/auth/config"].includes(path)) ||
    path.startsWith("/access/enrollment/") ||
    path === "/access/invitations/accept"
  );
}
/** Credential flows always act on a real login. A target selector must never be
 * combined with their real-cookie/provider logic, including unauthenticated routes. */
export function blockImpersonatedSecurityActions(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (req.headers[ACT_AS_HEADER] !== undefined) {
    if (impersonationSecurityOperation(req)) {
      return res
        .status(403)
        .json({ error: "forbidden", code: "EXIT_IMPERSONATION_REQUIRED" });
    }
  }
  next();
}
export function displayName(user: {
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  full_name?: string | null;
  name?: string | null;
}) {
  return (
    user.full_name?.trim() ||
    user.name?.trim() ||
    [user.first_name, user.last_name].filter(Boolean).join(" ").trim() ||
    user.email
  );
}

/** Reused inside management and delivery transactions. Real platform authority
 * and the original credential remain mandatory even when the target is an admin. */
export async function requireImpersonationActor(
  client: Pick<PoolClient, "query">,
  actor: AuthActor,
  lock = false,
) {
  const result = await client.query(
    `SELECT u.id,u.email,u.auth_policy,u.legacy_auth_valid_after
     FROM public.users u JOIN public.authorization_rollout_state r ON r.user_id=u.id
     JOIN public.platform_admin_assignments p ON p.user_id=u.id
     WHERE u.id=$1 AND u.is_active AND u.authorization_version=2 AND r.state='v2_enforced' AND p.is_active
     ${lock ? "FOR UPDATE OF u,r,p" : ""}`,
    [actor.userId],
  );
  if (result.rowCount !== 1)
    throw new AccessHttpError("ACTOR_PLATFORM_REQUIRED");
  if (actor.sessionId) {
    const config = getCognitoConfig();
    if (!config) throw new AccessHttpError("ACTOR_SESSION_REQUIRED");
    const session = await client.query(
      `SELECT 1 FROM public.auth_sessions s JOIN public.user_auth_identities i ON i.id=s.identity_id AND i.user_id=s.user_id
       WHERE s.id=$1 AND s.user_id=$2 AND s.token_hash=$3 AND s.revoked_at IS NULL
       AND s.expires_at>clock_timestamp() AND i.provider=$4 AND i.issuer=$5`,
      [
        actor.sessionId,
        actor.userId,
        actor.sessionTokenHash,
        actor.sessionProvider,
        config.issuer,
      ],
    );
    if (session.rowCount !== 1 || result.rows[0].auth_policy !== "cognito")
      throw new AccessHttpError("ACTOR_SESSION_REQUIRED");
  } else if (
    !Number.isFinite(actor.legacyIssuedAt) ||
    (actor.legacyExpiresAt !== undefined &&
      (!Number.isFinite(actor.legacyExpiresAt) ||
        actor.legacyExpiresAt * 1000 <= Date.now())) ||
    !legacyCredentialsAllowed(
      result.rows[0],
      actor.legacyIssuedAt ?? Number.NaN,
    )
  ) {
    throw new AccessHttpError("ACTOR_SESSION_REQUIRED");
  }
}

export async function auditImpersonation(
  actor: AuthActor,
  targetUserId: number,
  action: string,
  details: Record<string, unknown>,
) {
  await pool.query(
    `INSERT INTO public.access_audit_events(actor_user_id,actor_context_kind,actor_context_id,action,target_type,target_id,reason,details)
     VALUES($1,'platform','platform',$2,'user',$3,'Platform administrator account switching',$4)`,
    [actor.userId, action, String(targetUserId), details],
  );
}

/** Durable attempt precedes controller execution; append-only outcome records
 * carry only classified route/status metadata, never request payloads or secrets. */
export async function beginImpersonationAudit(req: Request, res: Response) {
  const request = req as ActingRequest;
  if (!request.impersonation || !request.authActor) return;
  const operation = classifyAccessOperation(req);
  if (!operation) throw new AccessHttpError("OPERATION_FORBIDDEN");
  const actor = request.authActor,
    targetUserId = request.impersonation.targetUserId;
  const details = {
    requestId: randomUUID(),
    effectiveUserId: targetUserId,
    operationId: operation.operationId,
    method: req.method,
  };
  await auditImpersonation(
    actor,
    targetUserId,
    "impersonation.request.started",
    details,
  );
  let recorded = false;
  const finish = (aborted: boolean) => {
    if (recorded) return;
    recorded = true;
    void auditImpersonation(
      actor,
      targetUserId,
      "impersonation.request.finished",
      { ...details, status: res.statusCode, aborted },
    ).catch(() => {
      console.error(
        "[impersonation] Outcome audit unavailable; durable attempt remains recorded",
      );
    });
  };
  res.once("finish", () => finish(false));
  res.once("close", () => finish(!res.writableFinished));
}

export function impersonationMetadata(
  actor: AuthActor,
  targetUserId: number,
): Impersonation {
  return Object.freeze({
    active: true,
    mode: "full",
    actor: Object.freeze({
      id: actor.userId,
      email: actor.email,
      displayName: actor.displayName ?? actor.email,
    }),
    targetUserId,
  });
}
