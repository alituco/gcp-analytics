import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "../api/client";

export type PasswordChallenge = {
  status: "challenge";
  challenge: "EMAIL_OTP" | "NEW_PASSWORD_REQUIRED";
  transactionId: string;
  deliveryDestination?: string;
  expiresAt: string;
};
export type PasswordAuthResult =
  | PasswordChallenge
  | {
      status: "authenticated";
      returnTo: "/app" | "/app/account";
    };

export type PasswordAuthErrorCode =
  | "INVALID_AUTH"
  | "INVALID_CODE"
  | "PASSWORD_POLICY"
  | "CHALLENGE_EXPIRED"
  | "RATE_LIMITED"
  | "REAUTH_REQUIRED"
  | "NOT_APPROVED"
  | "TEMPORARILY_UNAVAILABLE";

const errorMessages: Record<PasswordAuthErrorCode, string> = {
  INVALID_AUTH: "We couldn't sign you in. Check your email and password.",
  INVALID_CODE: "That code wasn't accepted. Check the email and try again.",
  PASSWORD_POLICY:
    "Use at least 12 characters, including an uppercase letter, a lowercase letter, a number and a symbol.",
  CHALLENGE_EXPIRED:
    "This sign-in attempt has expired. Start over to continue.",
  RATE_LIMITED: "Too many attempts. Please wait a moment before trying again.",
  REAUTH_REQUIRED: "Please sign in again to confirm access to your account.",
  NOT_APPROVED:
    "This account does not have access. Please contact your administrator.",
  TEMPORARILY_UNAVAILABLE:
    "Sign-in is temporarily unavailable. Please try again shortly.",
};

export class PasswordAuthError extends Error {
  constructor(readonly code: PasswordAuthErrorCode) {
    super(errorMessages[code]);
    this.name = "PasswordAuthError";
  }
}

export function passwordAuthError(error: unknown): PasswordAuthError {
  return error instanceof PasswordAuthError
    ? error
    : new PasswordAuthError("TEMPORARILY_UNAVAILABLE");
}

export function newPasswordRequirements(password: string) {
  return [
    { label: "12+ characters", met: password.length >= 12 },
    {
      label: "Upper & lowercase",
      met: /[A-Z]/.test(password) && /[a-z]/.test(password),
    },
    { label: "A number", met: /[0-9]/.test(password) },
    { label: "A symbol", met: /[^A-Za-z0-9\s]/.test(password) },
  ];
}

export function newPasswordError(
  password: string,
  confirmation?: string,
): string | null {
  if (newPasswordRequirements(password).some((rule) => !rule.met))
    return errorMessages.PASSWORD_POLICY;
  if (confirmation !== undefined && password !== confirmation)
    return "The passwords don't match. Enter the same password in both fields.";
  return null;
}

export const isEmailVerificationCode = (code: string) =>
  /^[0-9]{6}$/.test(code.trim());

export function parsePasswordAuthResult(value: unknown): PasswordAuthResult {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new PasswordAuthError("TEMPORARILY_UNAVAILABLE");
  const result = value as Record<string, unknown>;
  if (
    result.status === "authenticated" &&
    (result.returnTo === "/app" || result.returnTo === "/app/account")
  ) {
    return { status: "authenticated", returnTo: result.returnTo };
  }
  if (
    result.status === "challenge" &&
    typeof result.challenge === "string" &&
    ["EMAIL_OTP", "NEW_PASSWORD_REQUIRED"].includes(result.challenge) &&
    typeof result.transactionId === "string" &&
    result.transactionId.length > 0 &&
    result.transactionId.length <= 256 &&
    typeof result.expiresAt === "string" &&
    Number.isFinite(Date.parse(result.expiresAt))
  ) {
    return {
      status: "challenge",
      challenge: result.challenge as PasswordChallenge["challenge"],
      transactionId: result.transactionId,
      expiresAt: result.expiresAt,
      ...(typeof result.deliveryDestination === "string" &&
      result.deliveryDestination.length <= 256
        ? { deliveryDestination: result.deliveryDestination }
        : {}),
    };
  }
  throw new PasswordAuthError("TEMPORARILY_UNAVAILABLE");
}

async function request(
  path: string,
  body: Record<string, unknown>,
): Promise<PasswordAuthResult> {
  try {
    const response = await accessFetch(withBase(path), {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code =
        payload && typeof payload === "object"
          ? (payload as Record<string, unknown>).code
          : undefined;
      const known =
        typeof code === "string" &&
        Object.prototype.hasOwnProperty.call(errorMessages, code);
      throw new PasswordAuthError(
        known
          ? (code as PasswordAuthErrorCode)
          : response.status === 429
            ? "RATE_LIMITED"
            : "TEMPORARILY_UNAVAILABLE",
      );
    }
    return parsePasswordAuthResult(payload);
  } catch (error) {
    throw passwordAuthError(error);
  }
}

export function startPasswordSignIn(input: {
  email: string;
  password: string;
  rememberMe: boolean;
  reauth?: boolean;
}): Promise<PasswordAuthResult> {
  return request("/api/auth/cognito/password", {
    email: input.email.trim().toLowerCase(),
    password: input.password,
    rememberMe: input.rememberMe === true,
    ...(input.reauth === true ? { reauth: true } : {}),
  });
}

export function answerPasswordChallenge(input: {
  transactionId: string;
  code?: string;
  newPassword?: string;
}): Promise<PasswordAuthResult> {
  return request("/api/auth/cognito/challenge", {
    transactionId: input.transactionId,
    ...(input.code !== undefined ? { code: input.code.trim() } : {}),
    ...(input.newPassword !== undefined
      ? { newPassword: input.newPassword }
      : {}),
  });
}

export async function cancelPasswordChallenge(
  transactionId: string,
): Promise<void> {
  try {
    await accessFetch(withBase("/api/auth/cognito/cancel"), {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transactionId }),
    });
  } catch {
    /* Starting over remains available when the network is unavailable. */
  }
}
