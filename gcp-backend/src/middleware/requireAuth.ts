import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";

const COOKIE_NAME = process.env.COOKIE_NAME || "gcp_auth";
const JWT_SECRET = process.env.JWT_SECRET || "dev_secret_change_me";

type AuthedRequest = Request & {
  cookies?: Record<string, string | undefined>;
  auth?: { userId: number; email?: string; role?: string };
};

type JwtPayload = { sub?: string | number; email?: string; role?: string };

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const r = req as AuthedRequest;
  const token = r.cookies?.[COOKIE_NAME];
  if (!token) return res.status(401).json({ error: "unauthorized" });

  try {
    const payload = jwt.verify(token, JWT_SECRET) as JwtPayload;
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
