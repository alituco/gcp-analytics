import type { CookieOptions, NextFunction, Request, Response } from "express";
import { createHash } from "node:crypto";
import { env } from "../../config/env";
import { getAuthMode, getCognitoConfig } from "./cognito";

export function authCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure:
      getAuthMode() === "legacy"
        ? env.COOKIE_SECURE
        : new URL(getCognitoConfig()!.publicOrigin).protocol === "https:",
    path: "/",
  };
}

export const oauthBindingCookieName = () => `${env.COOKIE_NAME}_oauth`;
export const nativeBindingCookieName = () => `${env.COOKIE_NAME}_native`;

export function setNativeBindingCookie(
  res: Response,
  token: string,
  expiresAt: Date,
): void {
  res.cookie(nativeBindingCookieName(), token, {
    ...authCookieOptions(),
    path: "/api/auth/cognito",
    maxAge: Math.max(0, expiresAt.getTime() - Date.now()),
  });
}

export function clearNativeBindingCookie(res: Response): void {
  res.clearCookie(nativeBindingCookieName(), {
    ...authCookieOptions(),
    path: "/api/auth/cognito",
  });
}

export function setOAuthBindingCookie(res: Response, token: string): void {
  res.cookie(oauthBindingCookieName(), token, {
    ...authCookieOptions(),
    path: "/api/auth/cognito/callback",
    maxAge: 10 * 60 * 1000,
  });
}

export function clearOAuthBindingCookie(res: Response): void {
  res.clearCookie(oauthBindingCookieName(), {
    ...authCookieOptions(),
    path: "/api/auth/cognito/callback",
  });
}

export function privateAuthResponse(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}

/** Cookie-authenticated mutations must originate from the configured website.
 * Forward Origin unchanged through trusted app proxies; never infer it from Host.
 */
export function enforceAuthOrigin(req: Request, res: Response): boolean {
  if (
    getAuthMode() === "legacy" ||
    ["GET", "HEAD", "OPTIONS"].includes(req.method)
  )
    return true;
  if (req.get("origin") !== getCognitoConfig()!.publicOrigin) {
    res.status(403).json({ error: "forbidden", code: "INVALID_ORIGIN" });
    return false;
  }
  return true;
}

export function requireAuthOrigin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (enforceAuthOrigin(req, res)) next();
}

/** Bounded, process-local abuse guard. Edge limits can supplement this at rollout.
 * Use Express' socket IP unless an explicitly trusted proxy is configured.
 */
export function createAuthRateLimit(
  limit = 300,
  windowMs = 5 * 60 * 1000,
  keyForRequest: (req: Request) => string = (req) =>
    req.ip || req.socket.remoteAddress || "unknown",
) {
  const requests = new Map<string, { count: number; until: number }>();
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = keyForRequest(req);
    for (const [ip, entry] of requests)
      if (entry.until <= now) requests.delete(ip);
    let entry = requests.get(key);
    if (!entry) {
      if (requests.size >= 10_000) {
        res.status(429).setHeader("Retry-After", "60");
        res.json({
          error: "Too many sign-in requests. Please try again later.",
        });
        return;
      }
      entry = { count: 0, until: now + windowMs };
      requests.set(key, entry);
    }
    entry.count++;
    if (entry.count > limit) {
      res
        .status(429)
        .setHeader(
          "Retry-After",
          String(Math.ceil((entry.until - now) / 1000)),
        );
      res.json({ error: "Too many sign-in requests. Please try again later." });
      return;
    }
    next();
  };
}

export function loginAccountRateKey(req: Request): string {
  return createHash("sha256")
    .update(
      String(req.body?.email ?? "")
        .trim()
        .toLowerCase(),
    )
    .digest("hex");
}

export function authenticatedRateKey(req: Request): string {
  return String(
    (
      req as Request & {
        authActor?: { userId: number };
        auth?: { userId?: number };
      }
    ).authActor?.userId ??
      (req as Request & { auth?: { userId?: number } }).auth?.userId ??
      "unknown",
  );
}

export function legacyCredentialsAllowed(
  user: {
    auth_policy?: string;
    legacy_auth_valid_after?: Date | string | null;
  },
  issuedAt?: number,
): boolean {
  if (getAuthMode() === "cognito" || user.auth_policy === "cognito")
    return false;
  if (issuedAt !== undefined && user.legacy_auth_valid_after) {
    const cutoff = new Date(user.legacy_auth_valid_after).getTime();
    if (!Number.isFinite(issuedAt) || issuedAt * 1000 <= cutoff) return false;
  }
  return true;
}
