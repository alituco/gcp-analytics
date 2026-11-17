import { accessFetch } from "./client";

const KEY = "dashboard-pending-invitation";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export function pendingInvitation(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.sessionStorage.getItem(KEY);
    return value && TOKEN.test(value) ? value : null;
  } catch {
    return null;
  }
}
export function rememberInvitation(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token === null) window.sessionStorage.removeItem(KEY);
  else if (TOKEN.test(token)) window.sessionStorage.setItem(KEY, token);
  else throw new Error("This invitation link is invalid.");
}
export function invitationFromFragment(fragment: string): string | null {
  const token = new URLSearchParams(fragment.replace(/^#/, "")).get("token");
  return token && TOKEN.test(token) ? token : null;
}
export async function invitationRequest<T>(
  path: string,
  body: Record<string, unknown>,
  options: { signal?: AbortSignal } = {},
): Promise<T> {
  const response = await accessFetch(`/api/access/${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: options.signal,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const messages: Record<string, string> = {
      INVALID_AUTH:
        "That password was not accepted. Enter the password you originally chose.",
      INVALID_TRANSACTION:
        "This invitation or verification attempt is no longer available. Reopen your invitation or contact your administrator.",
      REAUTH_REQUIRED: "Please sign in again, then reopen this invitation.",
      EMAIL_MISMATCH:
        "Sign in using the exact email address that received this invitation.",
      IDENTITY_CONFLICT:
        "This sign-in method could not be connected. Please contact your administrator.",
      NOT_APPROVED:
        "This invitation is not available for this account. Contact your administrator.",
      ACCOUNT_NOT_APPROVED:
        "This invitation is not available for this account. Contact your administrator.",
      INVALID_CODE:
        "That code was not accepted. Check the latest email and try again.",
      PASSWORD_POLICY:
        "Use at least 12 characters, including uppercase, lowercase, a number, and a symbol.",
      RATE_LIMITED: "Too many attempts. Please wait before trying again.",
      AUTH_UNAVAILABLE:
        "Account setup is temporarily unavailable. Please try again later.",
      ENROLLMENT_RECONCILIATION_REQUIRED:
        "Account setup needs an administrator’s help before you can continue. Please contact the person who invited you.",
    };
    throw new Error(
      messages[payload?.code] ??
        "We could not complete this step. Please try again or contact your administrator.",
    );
  }
  return payload as T;
}
