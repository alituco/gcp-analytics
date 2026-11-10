import type { Request, Response } from "express";
import { env } from "../config/env";
import {
  AuthError,
  beginGoogleLink,
  beginReauthentication,
  completeLogin,
  getAuthMode,
  isOpaqueSession,
  startLogin,
} from "../services/auth/cognito";
import {
  authCookieOptions,
  clearOAuthBindingCookie,
  oauthBindingCookieName,
  setOAuthBindingCookie,
} from "../services/auth/authHttp";

function single(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function publicError(error: unknown): { code: string; status: number } {
  if (!(error instanceof AuthError))
    return { code: "TEMPORARILY_UNAVAILABLE", status: 503 };
  switch (error.code) {
    case "ACCOUNT_NOT_APPROVED":
      return { code: "NOT_APPROVED", status: 403 };
    case "GOOGLE_VERIFICATION_REQUIRED":
      return { code: "GOOGLE_VERIFICATION_REQUIRED", status: 403 };
    case "INVALID_TRANSACTION":
      return { code: "INVALID_TRANSACTION", status: 400 };
    case "IDENTITY_CONFLICT":
      return { code: "ACCOUNT_MISMATCH", status: 409 };
    case "REAUTH_REQUIRED":
      return { code: "REAUTH_REQUIRED", status: 403 };
    case "AUTH_UNAVAILABLE":
      return { code: "TEMPORARILY_UNAVAILABLE", status: 503 };
    default:
      return { code: "AUTH_FAILED", status: 401 };
  }
}

export function authConfiguration(_req: Request, res: Response) {
  const mode = getAuthMode();
  return res.json({
    mode,
    cognitoEnabled: mode !== "legacy",
    googleEnabled: mode !== "legacy",
  });
}

export async function cognitoLogin(req: Request, res: Response) {
  if (getAuthMode() === "legacy")
    return res.status(404).json({ error: "not_found" });
  try {
    const provider = single(req.query.provider);
    if (provider && provider !== "Google" && provider !== "COGNITO") {
      return res.status(400).json({ error: "invalid_provider" });
    }
    const started =
      req.query.reauth === "1"
        ? await beginReauthentication(
            req.cookies?.[env.COOKIE_NAME] ?? "",
            "/app/account",
          )
        : await startLogin({
            provider: provider === "Google" ? "google" : "cognito",
            returnTo: single(req.query.returnTo),
            rememberMe: req.query.remember === "1",
          });
    setOAuthBindingCookie(res, started.bindingToken);
    return res.redirect(302, started.authorizationUrl);
  } catch (error) {
    return res.redirect(303, `/?auth_error=${publicError(error).code}`);
  }
}

export async function cognitoCallback(req: Request, res: Response) {
  if (getAuthMode() === "legacy")
    return res.status(404).json({ error: "not_found" });
  try {
    const code = single(req.query.code);
    const state = single(req.query.state);
    if (!code || !state || req.query.error)
      throw new AuthError("INVALID_TRANSACTION", 400);
    const result = await completeLogin({
      code,
      state,
      bindingToken: req.cookies?.[oauthBindingCookieName()] ?? "",
      currentSessionToken: req.cookies?.[env.COOKIE_NAME],
    });
    clearOAuthBindingCookie(res);
    res.cookie(env.COOKIE_NAME, result.sessionToken, {
      ...authCookieOptions(),
      ...(result.rememberMe
        ? {
            maxAge: Math.max(0, result.expiresAt.getTime() - Date.now()),
          }
        : {}),
    });
    return res.redirect(303, result.returnTo);
  } catch (error) {
    clearOAuthBindingCookie(res);
    // Never put provider errors, codes, tokens or account details in URLs/logs.
    return res.redirect(303, `/?auth_error=${publicError(error).code}`);
  }
}

export async function googleLink(req: Request, res: Response) {
  if (getAuthMode() === "legacy")
    return res.status(404).json({ error: "not_found" });
  const token = req.cookies?.[env.COOKIE_NAME] ?? "";
  if (!isOpaqueSession(token))
    return res.status(403).json({
      code: "REAUTH_REQUIRED",
      reauthUrl: "/api/auth/cognito/login?returnTo=%2Fapp%2Faccount",
    });
  try {
    const started = await beginGoogleLink(token);
    setOAuthBindingCookie(res, started.bindingToken);
    return res.json({ redirectUrl: started.authorizationUrl });
  } catch (error) {
    const detail = publicError(error);
    if (detail.code === "REAUTH_REQUIRED") {
      return res.status(detail.status).json({
        code: detail.code,
        reauthUrl: "/api/auth/cognito/login?reauth=1",
      });
    }
    return res
      .status(detail.status)
      .json({ error: "Unable to connect Google", code: detail.code });
  }
}
