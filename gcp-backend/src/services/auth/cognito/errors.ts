export type AuthErrorCode =
  | "INVALID_AUTH"
  | "ACCOUNT_NOT_APPROVED"
  | "GOOGLE_VERIFICATION_REQUIRED"
  | "INVALID_TRANSACTION"
  | "REAUTH_REQUIRED"
  | "IDENTITY_CONFLICT"
  | "AUTH_UNAVAILABLE";
export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    public readonly status: 400 | 401 | 403 | 409 | 503 = 401,
  ) {
    super(code);
    this.name = "AuthError";
  }
}
