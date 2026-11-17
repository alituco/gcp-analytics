import {
  accessFetch,
  storeAccessContext,
  storeActAsUser,
} from "@/src/lib/access/client";
import { withBase } from "../api/client";

export type AuthConfiguration = {
  mode: "legacy" | "hybrid" | "cognito";
  cognitoEnabled: boolean;
  googleEnabled: boolean;
  nativePasswordEnabled?: boolean;
};

export function cognitoLoginPath(
  provider?: "Google",
  remember = false,
): string {
  const params = new URLSearchParams();
  if (provider) params.set("provider", provider);
  if (remember) params.set("remember", "1");
  const query = params.toString();
  return withBase(`/api/auth/cognito/login${query ? `?${query}` : ""}`);
}

export async function loadAuthConfiguration(): Promise<AuthConfiguration> {
  const response = await accessFetch(withBase("/api/auth/config"), {
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok)
    throw new Error("Unable to load sign-in options. Please try again.");
  const config = await response.json();
  if (
    !["legacy", "hybrid", "cognito"].includes(config?.mode) ||
    typeof config?.cognitoEnabled !== "boolean" ||
    typeof config?.googleEnabled !== "boolean" ||
    (config.nativePasswordEnabled !== undefined &&
      typeof config.nativePasswordEnabled !== "boolean")
  ) {
    throw new Error("Unable to load sign-in options. Please try again.");
  }
  return config;
}

/** Provider errors can contain sensitive details. Only display our own messages. */
export function authErrorMessage(code: unknown): string {
  if (Array.isArray(code))
    return "We couldn't complete sign-in. Please try again.";
  if (typeof code !== "string" || !code) return "";
  const normalized = code.toLowerCase();
  if (normalized === "google_verification_required") {
    return "Sign in with your password and email code, then connect Google from your Account page.";
  }
  if (
    [
      "access_denied",
      "account_not_approved",
      "not_authorized",
      "not_approved",
      "disabled",
    ].includes(normalized)
  ) {
    return "This account does not have access. Please contact your administrator.";
  }
  if (
    [
      "identity_conflict",
      "email_mismatch",
      "account_mismatch",
      "link_failed",
    ].includes(normalized)
  ) {
    return "We couldn't connect that Google account. Use the Google account with your approved email address, or contact your administrator.";
  }
  if (["temporarily_unavailable", "service_unavailable"].includes(normalized)) {
    return "Sign-in is temporarily unavailable. Please try again shortly.";
  }
  return "We couldn't complete sign-in. Please try again.";
}

export function shouldRedirectExistingSession(
  status: number,
  callbackError: unknown,
  reauth = false,
): boolean {
  return (
    !reauth &&
    status >= 200 &&
    status < 300 &&
    (callbackError === undefined || callbackError === "")
  );
}

/** Only authentication routes and Cognito's hosted domain are navigation targets. */
export function safeAuthRedirect(value: unknown, origin: string): string {
  if (typeof value !== "string")
    throw new Error("Invalid sign-in response. Please try again.");
  const url = new URL(value, origin);
  const sameOrigin = url.origin === new URL(origin).origin;
  const cognitoDomain =
    /^[a-z0-9-]+\.auth\.[a-z0-9-]+\.amazoncognito\.com$/.test(url.hostname);
  if (
    url.username ||
    url.password ||
    (!sameOrigin && !(url.protocol === "https:" && !url.port && cognitoDomain))
  ) {
    throw new Error("Invalid sign-in response. Please try again.");
  }
  return url.toString();
}

export async function logoutRedirect(origin: string): Promise<string> {
  const response = await accessFetch(withBase("/api/auth/logout"), {
    method: "POST",
    credentials: "include",
  });
  if (!response.ok) throw new Error("Unable to sign out. Please try again.");
  const payload = await response.json().catch(() => ({}));
  storeActAsUser(null);
  storeAccessContext(null);
  return safeAuthRedirect(payload.logoutUrl ?? "/", origin);
}

export function shouldRedirectToSignIn(status: number): boolean {
  return status === 401 || status === 403;
}
