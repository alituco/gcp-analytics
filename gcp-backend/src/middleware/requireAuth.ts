import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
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

type AuthedRequest = Request & {
  cookies?: Record<string, string | undefined>;
  auth?: { userId: number; email?: string; role?: string };
  authSession?: NonNullable<Awaited<ReturnType<typeof authenticateSession>>>;
};

type JwtPayload = {
  sub?: string | number;
  email?: string;
  role?: string;
  iat?: number;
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
    const authz = await requireRequestAuthContext(req, res);
    if (!authz) return;
    if (
      !r.authSession &&
      !legacyCredentialsAllowed(authz.user, legacyIssuedAt)
    ) {
      return res.status(401).json({ error: "unauthorized" });
    }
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
      return runWithAccessExecution(authz.accessV2, next);
    }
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
