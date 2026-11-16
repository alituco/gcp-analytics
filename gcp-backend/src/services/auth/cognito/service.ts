import { randomUUID } from "node:crypto";
import {
  CognitoAuthRepository,
  type AuthRepository,
  type IdentityRecord,
  type SessionRecord,
  type TransactionRecord,
  type NewSession,
} from "../../../repositories/cognitoAuth.repo";
import {
  HttpCognitoClient,
  type CognitoClient,
  type Provider,
  type VerifiedTokens,
  type NativeAuthChallenge,
  type NativeAuthResponse,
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
const NATIVE_TRANSACTION_MILLISECONDS = 5 * 60_000;
const RECENT_NATIVE_MILLISECONDS = 5 * 60_000;
export type AuthenticatedSession = {
  userId: number;
  email: string;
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
  // Issued only by the enrollment controller after invitation/browser binding.
  onboardingId?: string;
};

export type NativeLoginInput = {
  email: string;
  password: string;
  rememberMe?: boolean;
  purpose?: "login" | "reauth";
  bindingToken?: string;
  currentSessionToken?: string;
  returnTo?: string;
  onboardingId?: string;
};
export type NativeContinueInput = {
  transactionId: string;
  bindingToken: string;
  code?: string;
  newPassword?: string;
  currentSessionToken?: string;
};
export type NativeChallengeResult = {
  type: "challenge";
  transactionId: string;
  bindingToken: string;
  challenge: NativeAuthChallenge;
  deliveryDestination?: string;
  expiresAt: Date;
};
export type NativeLoginResult = LoginResult & { type: "authenticated" };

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
      email: row.email.trim().toLowerCase(),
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
    if (input.onboardingId) {
      if (
        purpose !== "login" ||
        provider !== "google" ||
        !isRandomToken(input.bindingToken) ||
        !this.repository.prepareEnrollmentLogin
      )
        throw new AuthError("INVALID_TRANSACTION", 400);
      await this.repository.prepareEnrollmentLogin({
        id: input.onboardingId,
        bindingHash: hashToken(input.bindingToken),
        issuer: this.config.issuer,
        clientId: this.config.clientId,
        provider,
      });
    }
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
      ...(input.onboardingId ? { onboarding_id: input.onboardingId } : {}),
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
      ...(provider === "cognito"
        ? { prompt: "login" }
        : input.onboardingId || purpose === "link"
          ? { prompt: "select_account" }
          : {}),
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
      if (
        (tx.purpose !== "login" || tx.onboarding_id) &&
        tokens.provider !== tx.expected_provider
      )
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
      if (tx.onboarding_id) {
        if (
          tx.purpose !== "login" ||
          tokens.provider !== "google" ||
          !this.repository.withEnrolledGoogleIdentity ||
          tokens.authTime.getTime() <
            Math.floor(tx.created_at.getTime() / 1000) * 1000
        )
          throw new AuthError("INVALID_AUTH", 401);
        const authoritative =
          tokens.googleEmailAuthoritative === true ||
          (await this.client.verifyGoogleEmailAuthority?.(tokens)) === true;
        if (!authoritative)
          throw new AuthError("GOOGLE_VERIFICATION_REQUIRED", 403);
        return await this.repository.withEnrolledGoogleIdentity(
          {
            onboardingId: tx.onboarding_id,
            bindingHash: tx.browser_binding_hash,
            issuer: this.config.issuer,
            clientId: this.config.clientId,
            subject: tokens.subject,
            email: tokens.email,
          },
          async (identity, createSession) => {
            this.checkIdentity(identity, tokens);
            const prepared = this.prepareLoginSession(tokens, identity, {
              rememberMe: tx.remember_me === true,
              returnTo: tx.return_to,
            });
            await createSession(prepared.value);
            return prepared.result;
          },
        );
      }
      const identity = await this.repository.findIdentity(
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
        return await this.repository.withApprovedGoogleIdentity(
          {
            issuer: this.config.issuer,
            subject: tokens.subject,
            email: tokens.email,
          },
          async (approved, createSession) => {
            this.checkIdentity(approved, tokens);
            const prepared = this.prepareLoginSession(tokens, approved, {
              rememberMe: tx.remember_me === true,
              returnTo: tx.return_to,
            });
            await createSession(prepared.value);
            return prepared.result;
          },
        );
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
      const prepared = this.prepareLoginSession(tokens, identity, {
        rememberMe:
          tx.purpose === "reauth"
            ? bound!.remember_me === true
            : tx.remember_me === true,
        returnTo: tx.return_to,
        ...(tx.purpose === "reauth" ? { expiresAt: bound!.expires_at } : {}),
      });
      const replaced = await this.repository.createSession(
        prepared.value,
        tx.purpose === "reauth" ? bound!.id : undefined,
      );
      await this.revokeReplacedSession(replaced);
      return prepared.result;
    } catch (error) {
      if (tokens.refreshToken)
        await this.client.revoke(tokens.refreshToken).catch(() => undefined);
      throw error;
    }
  }

  private prepareLoginSession(
    tokens: VerifiedTokens,
    identity: IdentityRecord,
    options: {
      rememberMe: boolean;
      returnTo: string;
      expiresAt?: Date;
    },
  ): { value: NewSession; result: LoginResult } {
    if (!tokens.refreshToken) throw new AuthError("AUTH_UNAVAILABLE", 503);
    const token = `s1.${randomToken()}`;
    const tokenHash = hashToken(token);
    const expiresAt =
      options.expiresAt ??
      new Date(
        this.clock() +
          (options.rememberMe
            ? REMEMBERED_SESSION_MILLISECONDS
            : SESSION_MILLISECONDS),
      );
    return {
      value: {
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
        rememberMe: options.rememberMe,
        nativeAuthenticatedAt:
          tokens.provider === "cognito" ? tokens.authTime : null,
        email: tokens.email,
      },
      result: {
        sessionToken: token,
        expiresAt,
        returnTo: options.returnTo,
        userId: Number(identity.user_id),
        provider: tokens.provider,
        rememberMe: options.rememberMe,
      },
    };
  }

  private async revokeReplacedSession(
    replaced: SessionRecord | null,
  ): Promise<void> {
    if (!replaced) return;
    try {
      await this.client.revoke(
        decryptSecret(
          replaced.refresh_token_enc,
          `session:${replaced.token_hash}`,
          this.config,
        ),
      );
    } catch {
      /* The prior local session is already revoked. */
    }
  }

  async beginNativeLogin(
    input: NativeLoginInput,
  ): Promise<NativeChallengeResult> {
    if (
      !this.client.initiatePassword ||
      typeof input.email !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim()) ||
      input.email.length > 320 ||
      typeof input.password !== "string" ||
      !input.password ||
      input.password.length > 256
    ) {
      throw new AuthError(
        this.client.initiatePassword ? "INVALID_AUTH" : "AUTH_UNAVAILABLE",
        this.client.initiatePassword ? 401 : 503,
      );
    }
    const email = input.email.trim().toLowerCase();
    const purpose = input.purpose ?? "login";
    if (purpose !== "login" && purpose !== "reauth")
      throw new AuthError("INVALID_TRANSACTION", 400);
    if (input.onboardingId) {
      if (
        purpose !== "login" ||
        !isRandomToken(input.bindingToken) ||
        !this.repository.prepareEnrollmentLogin
      )
        throw new AuthError("INVALID_TRANSACTION", 400);
      const enrollment = await this.repository.prepareEnrollmentLogin({
        id: input.onboardingId,
        bindingHash: hashToken(input.bindingToken),
        issuer: this.config.issuer,
        clientId: this.config.clientId,
        provider: "cognito",
      });
      if (enrollment.email !== email) throw new AuthError("INVALID_AUTH", 401);
    }
    let bound: SessionRecord | null = null;
    if (purpose === "reauth") {
      if (!isOpaqueSession(input.currentSessionToken))
        throw new AuthError("REAUTH_REQUIRED", 403);
      await this.authenticateSession(input.currentSessionToken);
      bound = await this.repository.getSession(
        hashToken(input.currentSessionToken),
      );
      if (!this.validSession(bound))
        throw new AuthError("REAUTH_REQUIRED", 403);
      if (bound.email.trim().toLowerCase() !== email)
        throw new AuthError("INVALID_AUTH", 401);
    }
    const createdAt = new Date(this.clock());
    const response = await this.client.initiatePassword(email, input.password);
    if (response.type === "authenticated") {
      // Password-only success must never silently bypass our required email MFA.
      if (response.tokens.refreshToken)
        await this.client
          .revoke(response.tokens.refreshToken)
          .catch(() => undefined);
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    }
    const transactionId = randomToken();
    const transactionHash = hashToken(transactionId);
    const bindingToken = isRandomToken(input.bindingToken)
      ? input.bindingToken
      : randomToken();
    const expiresAt = new Date(
      createdAt.getTime() + NATIVE_TRANSACTION_MILLISECONDS,
    );
    if (expiresAt.getTime() <= this.clock())
      throw new AuthError("CHALLENGE_EXPIRED", 400);
    await this.repository.saveNativeTransaction({
      transaction_hash: transactionHash,
      browser_binding_hash: hashToken(bindingToken),
      challenge: response.challenge,
      challenge_payload_enc: this.encryptNativeChallenge(
        transactionHash,
        response,
        email,
      ),
      delivery_destination: response.deliveryDestination ?? null,
      purpose,
      bound_user_id: bound?.user_id ?? null,
      bound_session_id: bound?.id ?? null,
      remember_me: bound ? bound.remember_me : input.rememberMe === true,
      return_to: safeReturnTo(
        input.returnTo ?? (purpose === "reauth" ? "/app/account" : "/app"),
      ),
      created_at: createdAt,
      expires_at: expiresAt,
      attempts: 0,
      consumed_at: null,
      ...(input.onboardingId ? { onboarding_id: input.onboardingId } : {}),
    });
    return {
      type: "challenge",
      transactionId,
      bindingToken,
      challenge: response.challenge,
      ...(response.deliveryDestination
        ? { deliveryDestination: response.deliveryDestination }
        : {}),
      expiresAt,
    };
  }

  private encryptNativeChallenge(
    transactionHash: string,
    response: Extract<NativeAuthResponse, { type: "challenge" }>,
    email: string,
  ): string {
    if (
      !["EMAIL_OTP", "NEW_PASSWORD_REQUIRED"].includes(response.challenge) ||
      typeof response.username !== "string" ||
      !response.username ||
      response.username.length > 320 ||
      typeof response.session !== "string" ||
      !response.session ||
      response.session.length > 4096
    ) {
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    }
    return encryptSecret(
      JSON.stringify({
        username: response.username,
        session: response.session,
        email,
      }),
      `native:${transactionHash}`,
      this.config,
    );
  }

  async continueNativeLogin(
    input: NativeContinueInput,
  ): Promise<NativeChallengeResult | NativeLoginResult> {
    if (
      !isRandomToken(input.transactionId) ||
      !isRandomToken(input.bindingToken)
    )
      throw new AuthError("INVALID_TRANSACTION", 400);
    if (!this.client.respondNativeChallenge)
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    const transactionHash = hashToken(input.transactionId);
    let issuedTokens: VerifiedTokens | undefined;
    let replaced: SessionRecord | null = null;
    try {
      const outcome = await this.repository.withLockedNativeTransaction<
        | { result: NativeChallengeResult | NativeLoginResult }
        | { error: AuthError }
      >(transactionHash, hashToken(input.bindingToken), async (tx, writer) => {
        if (
          !tx ||
          tx.consumed_at ||
          tx.expires_at.getTime() <= this.clock() ||
          tx.attempts >= 5
        ) {
          return { error: new AuthError("CHALLENGE_EXPIRED", 400) };
        }
        let finalizingMigration = false;
        try {
          let bound: SessionRecord | null = null;
          if (tx.purpose === "reauth") {
            if (!isOpaqueSession(input.currentSessionToken))
              throw new AuthError("REAUTH_REQUIRED", 403);
            bound = await writer.getSession(
              hashToken(input.currentSessionToken),
            );
            if (
              !this.validSession(bound) ||
              bound.user_id !== tx.bound_user_id ||
              bound.id !== tx.bound_session_id
            )
              throw new AuthError("REAUTH_REQUIRED", 403);
          }
          const payload: unknown = JSON.parse(
            decryptSecret(
              tx.challenge_payload_enc,
              `native:${transactionHash}`,
              this.config,
            ),
          );
          if (
            !payload ||
            typeof payload !== "object" ||
            typeof (payload as Record<string, unknown>).username !== "string" ||
            typeof (payload as Record<string, unknown>).session !== "string" ||
            typeof (payload as Record<string, unknown>).email !== "string"
          )
            throw new AuthError("AUTH_UNAVAILABLE", 503);
          const challenge = payload as {
            username: string;
            session: string;
            email: string;
          };
          if (
            tx.challenge === "EMAIL_OTP" &&
            (typeof input.code !== "string" || !/^\d{6}$/.test(input.code))
          )
            throw new AuthError("INVALID_CODE", 400);
          if (
            tx.challenge === "NEW_PASSWORD_REQUIRED" &&
            (typeof input.newPassword !== "string" ||
              !input.newPassword ||
              input.newPassword.length > 256)
          )
            throw new AuthError("PASSWORD_POLICY", 400);
          const response = await this.client.respondNativeChallenge!({
            challenge: tx.challenge,
            ...challenge,
            ...(tx.challenge === "EMAIL_OTP"
              ? { code: input.code }
              : { newPassword: input.newPassword }),
          });
          if (response.type === "authenticated") issuedTokens = response.tokens;
          if (tx.expires_at.getTime() <= this.clock())
            throw new AuthError("CHALLENGE_EXPIRED", 400);
          if (response.type === "challenge") {
            if (
              tx.challenge !== "NEW_PASSWORD_REQUIRED" ||
              response.challenge !== "EMAIL_OTP"
            )
              throw new AuthError("AUTH_UNAVAILABLE", 503);
            await writer.advance(
              response.challenge,
              this.encryptNativeChallenge(
                transactionHash,
                response,
                challenge.email,
              ),
              response.deliveryDestination,
            );
            return {
              result: {
                type: "challenge",
                transactionId: input.transactionId,
                bindingToken: input.bindingToken,
                challenge: response.challenge,
                ...(response.deliveryDestination
                  ? { deliveryDestination: response.deliveryDestination }
                  : {}),
                expiresAt: tx.expires_at,
              },
            };
          }
          // Only completion of this exact server-held email OTP challenge can mint
          // a session; password/new-password results and federated tokens fail closed.
          const tokens = response.tokens;
          if (
            tx.challenge !== "EMAIL_OTP" ||
            tokens.provider !== "cognito" ||
            tokens.email !== challenge.email ||
            tokens.authTime.getTime() <
              Math.floor(tx.created_at.getTime() / 1000) * 1000
          ) {
            await writer.consume();
            return { error: new AuthError("INVALID_AUTH", 401) };
          }
          let identity = await writer.findIdentity(
            this.config.issuer,
            tokens.subject,
          );
          if (tx.onboarding_id) {
            if (
              tokens.legacyMigrationId ||
              !writer.resolveNativeEnrollmentIdentity
            )
              throw new AuthError("INVALID_AUTH", 401);
            finalizingMigration = true;
            identity = await writer.resolveNativeEnrollmentIdentity({
              issuer: this.config.issuer,
              clientId: this.config.clientId,
              subject: tokens.subject,
              email: tokens.email,
            });
          } else if (!identity && tokens.legacyMigrationId) {
            finalizingMigration = true;
            identity = await writer.resolveNativeMigrationIdentity({
              issuer: this.config.issuer,
              subject: tokens.subject,
              email: tokens.email,
              migrationId: tokens.legacyMigrationId,
            });
          }
          this.checkIdentity(identity, tokens);
          if (
            tx.purpose === "reauth" &&
            (!bound || identity.user_id !== bound.user_id)
          )
            throw new AuthError("INVALID_AUTH", 401);
          const prepared = this.prepareLoginSession(tokens, identity, {
            rememberMe: bound ? bound.remember_me : tx.remember_me,
            returnTo: tx.return_to,
            ...(bound ? { expiresAt: bound.expires_at } : {}),
          });
          replaced = await writer.finish(prepared.value, bound?.id);
          return { result: { type: "authenticated", ...prepared.result } };
        } catch (error) {
          // Returning an error value commits invalid-attempt counters. Throwing a
          // transient/provider/database failure rolls back so a retry is possible.
          if (
            finalizingMigration ||
            !(error instanceof AuthError) ||
            error.status === 503 ||
            error.code === "RATE_LIMITED"
          )
            throw error;
          if (
            error.code === "INVALID_CODE" ||
            error.code === "PASSWORD_POLICY"
          ) {
            const attempts = await writer.failAttempt();
            return {
              error:
                attempts >= 5 ? new AuthError("CHALLENGE_EXPIRED", 400) : error,
            };
          }
          await writer.consume();
          return { error };
        }
      });
      if ("error" in outcome) throw outcome.error;
      if (outcome.result.type === "authenticated") {
        issuedTokens = undefined;
        await this.revokeReplacedSession(replaced);
      }
      return outcome.result;
    } catch (error) {
      if (issuedTokens?.refreshToken)
        await this.client
          .revoke(issuedTokens.refreshToken)
          .catch(() => undefined);
      throw error;
    }
  }

  async cancelNativeLogin(input: {
    transactionId: string;
    bindingToken: string;
  }): Promise<void> {
    if (
      !isRandomToken(input.transactionId) ||
      !isRandomToken(input.bindingToken)
    )
      throw new AuthError("INVALID_TRANSACTION", 400);
    await this.repository.withLockedNativeTransaction(
      hashToken(input.transactionId),
      hashToken(input.bindingToken),
      async (tx, writer) => {
        if (tx && !tx.consumed_at) await writer.consume();
      },
    );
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

export const beginNativeLogin = (input: NativeLoginInput) =>
  getAuthService().beginNativeLogin(input);
export const continueNativeLogin = (input: NativeContinueInput) =>
  getAuthService().continueNativeLogin(input);
export const cancelNativeLogin = (
  input: Parameters<AuthService["cancelNativeLogin"]>[0],
) => getAuthService().cancelNativeLogin(input);
