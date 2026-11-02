import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import { canAccessProfileRoute } from "../services/auth/accessProfile";

type AuthedRequest = Request & {
  cookies?: Record<string, string | undefined>;
  auth?: { userId: number; email?: string; role?: string };
};

type JwtPayload = { sub?: string | number; email?: string; role?: string };

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const r = req as AuthedRequest;
  const token = r.cookies?.[env.COOKIE_NAME];
  if (!token) return res.status(401).json({ error: "unauthorized" });

  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as JwtPayload;
    r.auth = {
      userId: Number(payload.sub),
      email: payload.email,
      role: payload.role,
    };
  } catch {
    return res.status(401).json({ error: "unauthorized" });
  }

  // Always resolve the current active user and explicit grants, including for
  // older controllers that only used the JWT. Context is reused downstream.
  try {
    const authz = await requireRequestAuthContext(req, res);
    if (!authz) return;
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
  } catch (error) {
    return next(error);
  }
  return next();
}
