import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";

type AuthedRequest = Request & {
  cookies?: Record<string, string | undefined>;
  auth?: { userId: number; email?: string; role?: string };
};

type JwtPayload = { sub?: string | number; email?: string; role?: string };

export function requireAuth(req: Request, res: Response, next: NextFunction) {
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
    return next();
  } catch {
    return res.status(401).json({ error: "unauthorized" });
  }
}
