import type { Request, Response } from "express";
import { env } from "../config/env";
import {
  AuthError,
  beginGoogleLink,
  beginReauthentication,
  beginNativeLogin,
  continueNativeLogin,
  cancelNativeLogin,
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
  clearNativeBindingCookie,
  nativeBindingCookieName,
  setNativeBindingCookie,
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
    case "INVALID_AUTH":
      return { code: "INVALID_AUTH", status: 401 };
    case "INVALID_CODE":
    case "PASSWORD_POLICY":
    case "CHALLENGE_EXPIRED":
      return { code: error.code, status: 400 };
    case "RATE_LIMITED":
      return { code: "RATE_LIMITED", status: 429 };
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
    nativePasswordEnabled: mode !== "legacy",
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
      reauthUrl: "/?reauth=1",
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
        reauthUrl: "/?reauth=1",
      });
    }
    return res
      .status(detail.status)
      .json({ error: "Unable to connect Google", code: detail.code });
  }
}

function nativeError(res: Response, error: unknown) {
  const detail = publicError(error);
  if (detail.code === "INVALID_TRANSACTION") detail.code = "CHALLENGE_EXPIRED";
  if (["CHALLENGE_EXPIRED", "INVALID_TRANSACTION"].includes(detail.code))
    clearNativeBindingCookie(res);
  if (detail.status === 429) res.setHeader("Retry-After", "60");
  return res.status(detail.status).json({ code: detail.code });
}

function nativeChallengeResponse(
  res: Response,
  result: {
    transactionId: string;
    bindingToken: string;
    challenge: string;
    expiresAt: Date;
    deliveryDestination?: string;
  },
) {
  setNativeBindingCookie(res, result.bindingToken, result.expiresAt);
  return res.json({
    status: "challenge",
    transactionId: result.transactionId,
    challenge: result.challenge,
    expiresAt: result.expiresAt.toISOString(),
    ...(result.deliveryDestination
      ? { deliveryDestination: result.deliveryDestination }
      : {}),
  });
}

export async function nativePasswordLogin(req: Request, res: Response) {
  if (getAuthMode() === "legacy")
    return res.status(404).json({ error: "not_found" });
  try {
    const email = single(req.body?.email);
    const password = single(req.body?.password);
    if (
      !email ||
      !password ||
      email.length > 320 ||
      password.length > 256 ||
      (req.body.rememberMe !== undefined &&
        typeof req.body.rememberMe !== "boolean") ||
      (req.body.reauth !== undefined && typeof req.body.reauth !== "boolean")
    )
      throw new AuthError("INVALID_AUTH", 401);
    const result = await beginNativeLogin({
      email,
      password,
      rememberMe: req.body.rememberMe === true,
      purpose: req.body.reauth === true ? "reauth" : "login",
      bindingToken: req.cookies?.[nativeBindingCookieName()],
      currentSessionToken: req.cookies?.[env.COOKIE_NAME],
    });
    return nativeChallengeResponse(res, result);
  } catch (error) {
    return nativeError(res, error);
  }
}

export async function nativeChallenge(req: Request, res: Response) {
  if (getAuthMode() === "legacy")
    return res.status(404).json({ error: "not_found" });
  try {
    const transactionId = single(req.body?.transactionId);
    if (!transactionId) throw new AuthError("INVALID_TRANSACTION", 400);
    const result = await continueNativeLogin({
      transactionId,
      bindingToken: req.cookies?.[nativeBindingCookieName()] ?? "",
      currentSessionToken: req.cookies?.[env.COOKIE_NAME],
      code: single(req.body?.code),
      newPassword: single(req.body?.newPassword),
    });
    if (result.type === "challenge")
      return nativeChallengeResponse(res, result);
    clearNativeBindingCookie(res);
    res.cookie(env.COOKIE_NAME, result.sessionToken, {
      ...authCookieOptions(),
      ...(result.rememberMe
        ? { maxAge: Math.max(0, result.expiresAt.getTime() - Date.now()) }
        : {}),
    });
    return res.json({ status: "authenticated", returnTo: result.returnTo });
  } catch (error) {
    return nativeError(res, error);
  }
}

export async function nativeCancel(req: Request, res: Response) {
  if (getAuthMode() === "legacy")
    return res.status(404).json({ error: "not_found" });
  try {
    await cancelNativeLogin({
      transactionId: single(req.body?.transactionId) ?? "",
      bindingToken: req.cookies?.[nativeBindingCookieName()] ?? "",
    });
    clearNativeBindingCookie(res);
    return res.status(204).end();
  } catch (error) {
    return nativeError(res, error);
  }
}
