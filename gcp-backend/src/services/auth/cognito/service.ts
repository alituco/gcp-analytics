import { randomUUID } from "node:crypto";
import {
  CognitoAuthRepository,
  type AuthRepository,
  type IdentityRecord,
  type SessionRecord,
  type TransactionRecord,
} from "../../../repositories/cognitoAuth.repo";
import {
  HttpCognitoClient,
  type CognitoClient,
  type Provider,
  type VerifiedTokens,
} from "./client";
import { getCognitoConfig, type CognitoConfig } from "./config";
import {
  decryptSecret,
  encryptSecret,
  hashToken,
  isOpaqueSession,
  isRandomToken,
  pkceChallenge,
  randomToken,
  safeReturnTo,
} from "./crypto";
import { AuthError } from "./errors";

const SESSION_MILLISECONDS = 7 * 24 * 60 * 60_000;
const REMEMBERED_SESSION_MILLISECONDS = 30 * 24 * 60 * 60_000;
const TRANSACTION_MILLISECONDS = 10 * 60_000;
const RECENT_NATIVE_MILLISECONDS = 5 * 60_000;
export type AuthenticatedSession = {
  userId: number;
  provider: Provider;
  sessionId: string;
  googleLinked: boolean;
  nativeAuthenticatedAt: Date | null;
  expiresAt: Date;
  rememberMe: boolean;
};
export type LoginStart = {
  authorizationUrl: string;
  state: string;
  bindingToken: string;
};
export type LoginResult = {
  sessionToken: string;
  expiresAt: Date;
  returnTo: string;
  userId: number;
  provider: Provider;
  rememberMe: boolean;
};
export type StartLoginInput = {
  provider?: "Google" | "COGNITO" | Provider;
  returnTo?: string;
  purpose?: "login" | "link" | "reauth";
  sessionToken?: string;
  bindingToken?: string;
  rememberMe?: boolean;
};

export class AuthService {
  constructor(
    readonly config: CognitoConfig,
    private readonly repository: AuthRepository = new CognitoAuthRepository(),
    private readonly client: CognitoClient = new HttpCognitoClient(config),
    private readonly clock: () => number = Date.now,
  ) {}

  private validSession(row: SessionRecord | null): row is SessionRecord {
    return (
      !!row &&
      !row.revoked_at &&
      row.expires_at.getTime() > this.clock() &&
      row.is_active &&
      row.auth_policy === "cognito" &&
      row.issuer === this.config.issuer &&
      Number.isSafeInteger(Number(row.user_id)) &&
      Number(row.user_id) > 0
    );
  }
  private recentNative(row: SessionRecord): boolean {
    return (
      !!row.native_authenticated_at &&
      row.native_authenticated_at.getTime() >=
        this.clock() - RECENT_NATIVE_MILLISECONDS &&
      row.native_authenticated_at.getTime() <= this.clock() + 5000
    );
  }
  private sessionSummary(row: SessionRecord): AuthenticatedSession {
    return {
      userId: Number(row.user_id),
      provider: row.provider,
      sessionId: row.id,
      googleLinked: row.google_linked,
      nativeAuthenticatedAt: row.native_authenticated_at,
      expiresAt: row.expires_at,
      rememberMe: row.remember_me === true,
    };
  }
  private checkIdentity(
    identity: IdentityRecord | null,
    tokens: VerifiedTokens,
  ): asserts identity is IdentityRecord {
    if (
      !identity ||
      !identity.is_active ||
      identity.auth_policy !== "cognito" ||
      identity.provider !== tokens.provider ||
      identity.issuer !== this.config.issuer ||
      identity.subject !== tokens.subject ||
      identity.email.trim().toLowerCase() !== tokens.email ||
      !Number.isSafeInteger(Number(identity.user_id)) ||
      Number(identity.user_id) <= 0
    ) {
      throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    }
  }

  async startLogin(input: StartLoginInput = {}): Promise<LoginStart> {
    const purpose = input.purpose ?? "login";
    const provider: Provider =
      input.provider === "Google" || input.provider === "google"
        ? "google"
        : "cognito";
    if (
      (purpose === "link" && provider !== "google") ||
      (purpose === "reauth" && provider !== "cognito")
    )
      throw new AuthError("INVALID_TRANSACTION", 400);
    let bound: SessionRecord | null = null;
    if (purpose !== "login") {
      if (!input.sessionToken || !isOpaqueSession(input.sessionToken))
        throw new AuthError("INVALID_AUTH", 401);
      await this.authenticateSession(input.sessionToken);
      bound = await this.repository.getSession(hashToken(input.sessionToken));
      if (!this.validSession(bound)) throw new AuthError("INVALID_AUTH", 401);
      if (purpose === "link" && !this.recentNative(bound))
        throw new AuthError("REAUTH_REQUIRED", 403);
    }
    const state = randomToken();
    const bindingToken = isRandomToken(input.bindingToken)
      ? input.bindingToken
      : randomToken();
    const nonce = randomToken();
    const verifier = randomToken();
    const createdAt = new Date(this.clock());
    const transaction: TransactionRecord = {
      state_hash: hashToken(state),
      browser_binding_hash: hashToken(bindingToken),
      verifier_enc: encryptSecret(
        verifier,
        `transaction:${hashToken(state)}`,
        this.config,
      ),
      nonce,
      purpose,
      expected_provider: provider,
      remember_me: bound
        ? bound.remember_me === true
        : input.rememberMe === true,
      bound_user_id: bound?.user_id ?? null,
      bound_session_id: bound?.id ?? null,
      return_to: safeReturnTo(input.returnTo),
      created_at: createdAt,
      expires_at: new Date(createdAt.getTime() + TRANSACTION_MILLISECONDS),
    };
    await this.repository.saveTransaction(transaction);
    const url = new URL(`${this.config.domain}/oauth2/authorize`);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: this.config.clientId,
      redirect_uri: this.config.callbackUrl,
      scope: "openid email profile",
      state,
      nonce,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: "S256",
      identity_provider: provider === "google" ? "Google" : "COGNITO",
      // A native login must actually re-enter credentials, not reuse Cognito's hour-long browser cookie.
      ...(provider === "cognito" ? { prompt: "login" } : {}),
    }).toString();
    return { authorizationUrl: url.toString(), state, bindingToken };
  }
  async beginGoogleLink(
    sessionToken: string,
    bindingToken?: string,
  ): Promise<LoginStart> {
    return this.startLogin({
      sessionToken,
      bindingToken,
      purpose: "link",
      provider: "Google",
      returnTo: "/app/account",
    });
  }
  async beginReauthentication(
    sessionToken: string,
    returnTo = "/app/account",
    bindingToken?: string,
  ): Promise<LoginStart> {
    return this.startLogin({
      sessionToken,
      bindingToken,
      purpose: "reauth",
      provider: "COGNITO",
      returnTo,
    });
  }

  async completeLogin(input: {
    code: string;
    state: string;
    bindingToken: string;
    currentSessionToken?: string;
  }): Promise<LoginResult> {
    if (
      !isRandomToken(input.state) ||
      !isRandomToken(input.bindingToken) ||
      typeof input.code !== "string" ||
      !input.code ||
      input.code.length > 4096
    ) {
      throw new AuthError("INVALID_TRANSACTION", 400);
    }
    const tx = await this.repository.consumeTransaction(
      hashToken(input.state),
      hashToken(input.bindingToken),
    );
    if (!tx) throw new AuthError("INVALID_TRANSACTION", 400);
    let bound: SessionRecord | null = null;
    if (tx.purpose !== "login") {
      if (!isOpaqueSession(input.currentSessionToken))
        throw new AuthError("INVALID_TRANSACTION", 400);
      bound = await this.repository.getSession(
        hashToken(input.currentSessionToken),
      );
      if (
        !this.validSession(bound) ||
        bound.id !== tx.bound_session_id ||
        bound.user_id !== tx.bound_user_id
      ) {
        throw new AuthError("INVALID_TRANSACTION", 400);
      }
      if (tx.purpose === "link" && !this.recentNative(bound))
        throw new AuthError("REAUTH_REQUIRED", 403);
    }
    const tokens = await this.client.exchange(
      input.code,
      decryptSecret(
        tx.verifier_enc,
        `transaction:${tx.state_hash}`,
        this.config,
      ),
      tx.nonce,
    );
    try {
      // Managed login can display both approved providers even when launched with COGNITO.
      // Linking and native reauthentication must use the exact provider bound into
      // the transaction. Ordinary Google login may resolve an approved existing user.
      if (tx.purpose !== "login" && tokens.provider !== tx.expected_provider)
        throw new AuthError("INVALID_AUTH", 401);
      if (tx.purpose === "link") {
        if (!bound || tokens.email !== bound.email.trim().toLowerCase())
          throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
        await this.repository.linkGoogleIdentity({
          issuer: this.config.issuer,
          subject: tokens.subject,
          email: tokens.email,
          userId: bound.user_id,
          sessionId: bound.id,
        });
        // Linking retains the existing native app session. The unneeded Google grant is revoked.
        if (tokens.refreshToken)
          await this.client.revoke(tokens.refreshToken).catch(() => undefined);
        return {
          sessionToken: input.currentSessionToken!,
          expiresAt: bound.expires_at,
          returnTo: tx.return_to,
          userId: Number(bound.user_id),
          provider: bound.provider,
          rememberMe: bound.remember_me === true,
        };
      }
      let identity = await this.repository.findIdentity(
        this.config.issuer,
        tokens.subject,
      );
      // Already-linked subjects remain authoritative for identity lookup. Only a
      // missing Google mapping can use email, and only with fresh trusted proof
      // that Google controls that mailbox. An email_verified flag alone is not enough.
      if (!identity && tx.purpose === "login" && tokens.provider === "google") {
        const authoritative =
          tokens.googleEmailAuthoritative === true ||
          (await this.client.verifyGoogleEmailAuthority?.(tokens)) === true;
        if (!authoritative) {
          // Do not reveal whether an email matches a registered account before
          // mailbox authority has been proved; manual connection remains available.
          throw new AuthError("GOOGLE_VERIFICATION_REQUIRED", 403);
        }
        identity = await this.repository.resolveApprovedGoogleIdentity({
          issuer: this.config.issuer,
          subject: tokens.subject,
          email: tokens.email,
        });
      }
      this.checkIdentity(identity, tokens);
      if (
        tx.purpose === "reauth" &&
        (!bound ||
          identity.user_id !== bound.user_id ||
          tokens.provider !== "cognito" ||
          tokens.authTime.getTime() <
            Math.floor(tx.created_at.getTime() / 1000) * 1000)
      ) {
        throw new AuthError("INVALID_AUTH", 401);
      }
      if (!tokens.refreshToken) throw new AuthError("AUTH_UNAVAILABLE", 503);
      const token = `s1.${randomToken()}`;
      const tokenHash = hashToken(token);
      // The choice is bound to server-side state at login start, never read from
      // callback parameters. Step-up reauthentication preserves the old deadline.
      const rememberMe =
        tx.purpose === "reauth"
          ? bound!.remember_me === true
          : tx.remember_me === true;
      const expiresAt =
        tx.purpose === "reauth"
          ? bound!.expires_at
          : new Date(
              this.clock() +
                (rememberMe
                  ? REMEMBERED_SESSION_MILLISECONDS
                  : SESSION_MILLISECONDS),
            );
      const replaced = await this.repository.createSession(
        {
          id: randomUUID(),
          tokenHash,
          userId: identity.user_id,
          identityId: identity.id,
          refreshTokenEnc: encryptSecret(
            tokens.refreshToken,
            `session:${tokenHash}`,
            this.config,
          ),
          accessExpiresAt: tokens.accessExpiresAt,
          expiresAt,
          rememberMe,
          nativeAuthenticatedAt:
            tokens.provider === "cognito" ? tokens.authTime : null,
          email: tokens.email,
        },
        tx.purpose === "reauth" ? bound!.id : undefined,
      );
      // Reauthentication rotates the app token and invalidates the old app session atomically.
      if (replaced) {
        try {
          await this.client.revoke(
            decryptSecret(
              replaced.refresh_token_enc,
              `session:${replaced.token_hash}`,
              this.config,
            ),
          );
        } catch {
          /* Old local session is already revoked. */
        }
      }
      return {
        sessionToken: token,
        expiresAt,
        returnTo: tx.return_to,
        userId: Number(identity.user_id),
        provider: tokens.provider,
        rememberMe,
      };
    } catch (error) {
      if (tokens.refreshToken)
        await this.client.revoke(tokens.refreshToken).catch(() => undefined);
      throw error;
    }
  }

  async authenticateSession(
    token: string,
  ): Promise<AuthenticatedSession | null> {
    if (!isOpaqueSession(token)) return null;
    const tokenHash = hashToken(token);
    const current = await this.repository.getSession(tokenHash);
    if (!this.validSession(current)) return null;
    if (current.access_expires_at.getTime() > this.clock() + 30_000)
      return this.sessionSummary(current);
    return this.repository.withLockedSession(
      tokenHash,
      async (session, writer) => {
        if (!this.validSession(session)) return null;
        // Another request may already have refreshed while this request waited for the row lock.
        if (session.access_expires_at.getTime() > this.clock() + 30_000)
          return this.sessionSummary(session);
        let refreshed: VerifiedTokens;
        const oldRefresh = decryptSecret(
          session.refresh_token_enc,
          `session:${tokenHash}`,
          this.config,
        );
        try {
          refreshed = await this.client.refresh(oldRefresh);
          if (
            refreshed.subject !== session.subject ||
            refreshed.provider !== session.provider ||
            refreshed.email !== session.email.trim().toLowerCase()
          ) {
            throw new AuthError("INVALID_AUTH", 401);
          }
        } catch (error) {
          if (error instanceof AuthError && error.status === 401) {
            // Return, do not throw: the transaction must commit the local revocation.
            await writer.revoke();
            return null;
          }
          throw error; // Transient failures roll back without clearing the app session.
        }
        const refreshToken = refreshed.refreshToken ?? oldRefresh;
        await writer.refresh(
          encryptSecret(refreshToken, `session:${tokenHash}`, this.config),
          refreshed.accessExpiresAt,
        );
        return this.sessionSummary(session);
      },
    );
  }

  async revokeSession(
    token: string,
  ): Promise<{ logoutUrl: string; providerRevocationPending: boolean }> {
    let providerRevocationPending = false;
    if (isOpaqueSession(token)) {
      const revoked = await this.repository.revokeSession(hashToken(token));
      if (revoked) {
        try {
          await this.client.revoke(
            decryptSecret(
              revoked.refresh_token_enc,
              `session:${revoked.token_hash}`,
              this.config,
            ),
          );
        } catch {
          providerRevocationPending = true;
        }
      }
    }
    const logout = new URL(`${this.config.domain}/logout`);
    logout.search = new URLSearchParams({
      client_id: this.config.clientId,
      logout_uri: this.config.logoutUrl,
    }).toString();
    return { logoutUrl: logout.toString(), providerRevocationPending };
  }
}

let instance: AuthService | undefined;
export function getAuthService(): AuthService {
  if (!instance) {
    const config = getCognitoConfig();
    if (!config) throw new AuthError("AUTH_UNAVAILABLE", 503);
    instance = new AuthService(config);
  }
  return instance;
}
export const startLogin = (input?: StartLoginInput) =>
  getAuthService().startLogin(input);
export const completeLogin = (
  input: Parameters<AuthService["completeLogin"]>[0],
) => getAuthService().completeLogin(input);
export const authenticateSession = (token: string) =>
  getAuthService().authenticateSession(token);
export const beginGoogleLink = (token: string, binding?: string) =>
  getAuthService().beginGoogleLink(token, binding);
export const beginReauthentication = (
  token: string,
  returnTo?: string,
  binding?: string,
) => getAuthService().beginReauthentication(token, returnTo, binding);
export const revokeSession = (token: string) =>
  getAuthService().revokeSession(token);
