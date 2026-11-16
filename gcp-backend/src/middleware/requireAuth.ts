import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import {
  buildRequestAuthContext,
  requireRequestAuthContext,
} from "../services/auth/authorization.service";
import { canAccessProfileRoute } from "../services/auth/accessProfile";
import {
  authenticateSession,
  getAuthMode,
  isOpaqueSession,
  AuthError,
} from "../services/auth/cognito";
import {
  enforceAuthOrigin,
  legacyCredentialsAllowed,
} from "../services/auth/authHttp";
import { AccessHttpError } from "../services/accessV2/http";
import { runWithAccessExecution } from "../services/accessV2/runtime";
import { pool } from "../config/db";
import { hashToken } from "../services/auth/cognito/crypto";
import {
  ACT_AS_HEADER,
  actAsUserId,
  beginImpersonationAudit,
  displayName,
  impersonationMetadata,
  impersonationSecurityOperation,
  isImpersonationControl,
  requireImpersonationActor,
  runWithActingIdentity,
  type ActingRequest,
} from "../services/auth/impersonation";

type AuthedRequest = ActingRequest & {
  cookies?: Record<string, string | undefined>;
  auth?: { userId: number; email?: string; role?: string };
  authSession?: NonNullable<Awaited<ReturnType<typeof authenticateSession>>>;
};

type JwtPayload = {
  sub?: string | number;
  email?: string;
  role?: string;
  iat?: number;
  exp?: number;
};

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const r = req as AuthedRequest;
  const token = r.cookies?.[env.COOKIE_NAME];
  if (!token) return res.status(401).json({ error: "unauthorized" });
  if (!enforceAuthOrigin(req, res)) return;

  let legacyIssuedAt: number | undefined;
  let legacyExpiresAt: number | undefined;
  try {
    if (isOpaqueSession(token)) {
      if (getAuthMode() === "legacy")
        return res.status(401).json({ error: "unauthorized" });
      const session = await authenticateSession(token);
      if (!session) return res.status(401).json({ error: "unauthorized" });
      r.authSession = session;
      r.auth = { userId: session.userId };
    } else {
      if (getAuthMode() === "cognito")
        return res.status(401).json({ error: "unauthorized" });
      const payload = jwt.verify(token, env.JWT_SECRET, {
        algorithms: ["HS256"],
      }) as JwtPayload;
      const userId = Number(payload.sub);
      if (!Number.isSafeInteger(userId) || userId <= 0)
        return res.status(401).json({ error: "unauthorized" });
      legacyIssuedAt = payload.iat ?? Number.NaN;
      legacyExpiresAt = payload.exp;
      r.auth = { userId, email: payload.email, role: payload.role };
    }
  } catch (error) {
    if (
      isOpaqueSession(token) &&
      (!(error instanceof AuthError) || error.status >= 500)
    ) {
      return res.status(503).json({
        error: "Authentication temporarily unavailable",
        code: "TEMPORARILY_UNAVAILABLE",
      });
    }
    return res.status(401).json({ error: "unauthorized" });
  }

  // Always resolve the current active user and explicit grants, including for
  // older controllers that only used the JWT. Context is reused downstream.
  try {
    const targetId = actAsUserId(req.headers[ACT_AS_HEADER]);
    if (targetId !== undefined && impersonationSecurityOperation(req))
      throw new AccessHttpError("EXIT_IMPERSONATION_REQUIRED");
    const control = isImpersonationControl(req);
    const actorUserId = r.auth!.userId;
    const actorProbe = {
      method: "GET",
      baseUrl: "/api",
      path: "/auth/me",
      query: {},
      headers: {},
    } as Request;
    const actorAuthz =
      targetId !== undefined || control
        ? await buildRequestAuthContext(actorUserId, actorProbe)
        : await requireRequestAuthContext(req, res);
    if (!actorAuthz) {
      if (!res.headersSent) res.status(403).json({ error: "forbidden" });
      return;
    }
    if (
      !r.authSession &&
      !legacyCredentialsAllowed(actorAuthz.user, legacyIssuedAt)
    ) {
      return res.status(401).json({ error: "unauthorized" });
    }
    r.authActor = Object.freeze({
      userId: actorAuthz.user.id,
      email: actorAuthz.user.email,
      displayName: displayName(actorAuthz.user),
      role: actorAuthz.role,
      legacyIssuedAt,
      legacyExpiresAt,
      sessionId: r.authSession?.sessionId,
      sessionProvider: r.authSession?.provider,
      sessionTokenHash: r.authSession ? hashToken(token) : undefined,
    });
    r.canSwitchAccounts = actorAuthz.accessView?.canManagePlatform === true;
    let authz = actorAuthz;
    if (targetId !== undefined || control) {
      await requireImpersonationActor(pool, r.authActor);
      if (
        getAuthMode() === "legacy" &&
        !["GET", "HEAD", "OPTIONS"].includes(req.method)
      ) {
        const origin = process.env.AUTH_PUBLIC_ORIGIN;
        if (!origin) throw new AccessHttpError("TEMPORARILY_UNAVAILABLE", 503);
        if (req.get("origin") !== origin)
          throw new AccessHttpError("INVALID_ORIGIN");
      }
      if (!control) {
        if (targetId === actorUserId) throw new AccessHttpError("ACT_AS_SELF");
        const effective = await buildRequestAuthContext(targetId!, req);
        if (!effective) throw new AccessHttpError("ACT_AS_TARGET_UNAVAILABLE");
        authz = effective;
        r.impersonation = impersonationMetadata(r.authActor, targetId!);
      }
    }
    r.authz = authz;
    // Legacy controllers must use the current database identity too, rather
    // than a JWT role/email issued before an account change.
    r.auth = {
      userId: authz.user.id,
      email: authz.user.email,
      role: authz.role,
    };
    if (!canAccessProfileRoute(authz, req)) {
      return res.status(403).json({
        error: "forbidden",
        detail: "This API is unavailable for the DBAC reporting profile.",
      });
    }
    if (r.impersonation) {
      res.setHeader("Cache-Control", "private, no-store");
      res.vary("Cookie");
      res.vary("X-Act-As-User");
      await beginImpersonationAudit(req, res);
    }
    if (authz.accessV2) {
      res.setHeader("Cache-Control", "private, no-store");
      res.vary("Cookie");
      res.vary("X-Access-Context");
      // A staged v2 account can still hold an old session. Its mutations have
      // the same origin boundary before and after the Cognito cutover.
      if (
        getAuthMode() === "legacy" &&
        !["GET", "HEAD", "OPTIONS"].includes(req.method)
      ) {
        const origin = process.env.AUTH_PUBLIC_ORIGIN;
        if (!origin)
          return res
            .status(503)
            .json({ error: "unavailable", code: "TEMPORARILY_UNAVAILABLE" });
        if (req.get("origin") !== origin)
          return res
            .status(403)
            .json({ error: "forbidden", code: "INVALID_ORIGIN" });
      }
      return runWithActingIdentity(r.authActor, authz.user.id, () =>
        runWithAccessExecution(authz.accessV2!, next),
      );
    }
    return runWithActingIdentity(r.authActor, authz.user.id, next);
  } catch (error) {
    if (error instanceof AccessHttpError)
      return res
        .status(error.status)
        .json({ error: "forbidden", code: error.code });
    return res.status(503).json({
      error: "Authentication temporarily unavailable",
      code: "TEMPORARILY_UNAVAILABLE",
    });
  }
  return next();
}
