import {
  createHash,
  createHmac,
  createPublicKey,
  type KeyObject,
} from "node:crypto";
import jwt, { type JwtPayload } from "jsonwebtoken";
import type { CognitoConfig } from "./config";
import { AuthError } from "./errors";
import { secureEqual } from "./crypto";

export type Provider = "cognito" | "google";

/** OIDC subjects are opaque, case-sensitive provider identifiers, not app UUIDs. */
export function isProviderSubject(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 255 &&
    /^[\x21-\x7e]+$/.test(value)
  );
}
export type VerifiedTokens = {
  subject: string;
  email: string;
  provider: Provider;
  googleEmailAuthoritative: boolean;
  // Immutable, app-client read-only provenance issued by the migration trigger.
  // Only a verified native ID token may carry this account-migration authority.
  legacyMigrationId?: string;
  // Ephemeral in our app; Cognito stores the mapped upstream credential.
  // Never persist in PostgreSQL, log, or expose in an app response.
  googleProof?: { subject: string; accessToken: string };
  authTime: Date;
  accessExpiresAt: Date;
  refreshToken?: string;
};
export type TokenSet = {
  id_token: string;
  access_token: string;
  refresh_token?: string;
  token_type: string;
  expires_in: number;
};
export type NativeAuthChallenge = "EMAIL_OTP" | "NEW_PASSWORD_REQUIRED";
export type NativeAuthResponse =
  | {
      type: "challenge";
      challenge: NativeAuthChallenge;
      username: string;
      session: string;
      deliveryDestination?: string;
    }
  | { type: "authenticated"; tokens: VerifiedTokens };
export type NativeChallengeInput = {
  challenge: NativeAuthChallenge;
  username: string;
  session: string;
  // Supplied only from the server's encrypted challenge, never request-body email.
  email?: string;
  code?: string;
  newPassword?: string;
};
export type NativeSignUpResult = {
  subject: string;
  deliveryDestination?: string;
};
export interface CognitoClient {
  exchange(
    code: string,
    verifier: string,
    nonce: string,
  ): Promise<VerifiedTokens>;
  refresh(refreshToken: string): Promise<VerifiedTokens>;
  revoke(refreshToken: string): Promise<void>;
  verifyGoogleEmailAuthority?(tokens: VerifiedTokens): Promise<boolean>;
  initiatePassword?(
    email: string,
    password: string,
  ): Promise<NativeAuthResponse>;
  respondNativeChallenge?(
    input: NativeChallengeInput,
  ): Promise<NativeAuthResponse>;
  signUp?(input: {
    email: string;
    password: string;
    enrollmentProof: string;
  }): Promise<NativeSignUpResult>;
  confirmSignUp?(input: { email: string; code: string }): Promise<void>;
}

function invalid(): never {
  throw new AuthError("INVALID_AUTH", 401);
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

export class HttpCognitoClient implements CognitoClient {
  private keys = new Map<string, KeyObject>();
  private keysFetchedAt = 0;
  private fetchingKeys?: Promise<void>;
  constructor(
    private readonly config: CognitoConfig,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async request(url: string, init?: RequestInit): Promise<Response> {
    try {
      return await this.fetcher(url, {
        ...init,
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
    } catch {
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    }
  }

  private async readJson(response: Response): Promise<Record<string, unknown>> {
    try {
      const raw = await response.text();
      if (raw.length > 1024 * 1024) throw new Error("too large");
      const json: unknown = JSON.parse(raw);
      if (!json || typeof json !== "object" || Array.isArray(json))
        throw new Error("invalid response");
      return json as Record<string, unknown>;
    } catch {
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    }
  }

  private async fetchKeys(): Promise<void> {
    if (this.fetchingKeys) return this.fetchingKeys;
    this.fetchingKeys = (async () => {
      const response = await this.request(
        `${this.config.issuer}/.well-known/jwks.json`,
      );
      if (!response.ok) throw new AuthError("AUTH_UNAVAILABLE", 503);
      const jwks = await this.readJson(response);
      if (!Array.isArray(jwks.keys) || jwks.keys.length > 20)
        throw new AuthError("AUTH_UNAVAILABLE", 503);
      const keys = new Map<string, KeyObject>();
      try {
        for (const value of jwks.keys) {
          const key = value as JsonWebKey & {
            kid?: string;
            alg?: string;
            use?: string;
          };
          if (
            key.kty !== "RSA" ||
            key.alg !== "RS256" ||
            key.use !== "sig" ||
            !key.kid
          )
            continue;
          keys.set(key.kid, createPublicKey({ key, format: "jwk" }));
        }
      } catch {
        throw new AuthError("AUTH_UNAVAILABLE", 503);
      }
      if (keys.size === 0) throw new AuthError("AUTH_UNAVAILABLE", 503);
      this.keys = keys;
      this.keysFetchedAt = Date.now();
    })();
    try {
      await this.fetchingKeys;
    } finally {
      this.fetchingKeys = undefined;
    }
  }

  private async verify(
    token: string,
    use: "id" | "access",
  ): Promise<JwtPayload> {
    if (typeof token !== "string" || token.length > 32768) invalid();
    const decoded = jwt.decode(token, { complete: true });
    if (
      !decoded ||
      decoded.header.alg !== "RS256" ||
      typeof decoded.header.kid !== "string"
    )
      invalid();
    const now = Date.now();
    if (
      this.keys.size === 0 ||
      now - this.keysFetchedAt > 10 * 60_000 ||
      (!this.keys.has(decoded.header.kid) && now - this.keysFetchedAt > 5000)
    )
      await this.fetchKeys();
    const key = this.keys.get(decoded.header.kid);
    if (!key) invalid();
    let claims: JwtPayload;
    try {
      const result = jwt.verify(token, key, {
        algorithms: ["RS256"],
        issuer: this.config.issuer,
        ...(use === "id" ? { audience: this.config.clientId } : {}),
        clockTolerance: 5,
      });
      if (typeof result === "string") invalid();
      claims = result;
    } catch {
      invalid();
    }
    if (
      claims.token_use !== use ||
      typeof claims.sub !== "string" ||
      !claims.sub ||
      !Number.isFinite(claims.exp) ||
      !Number.isFinite(claims.iat) ||
      (claims.iat as number) > now / 1000 + 60 ||
      (use === "access" && claims.client_id !== this.config.clientId)
    )
      invalid();
    return claims;
  }

  async validateTokens(
    tokens: TokenSet,
    nonce?: string,
  ): Promise<VerifiedTokens> {
    const parsed = await this.parseTokenPair(tokens, nonce);
    if (parsed.emailVerified !== true) invalid();
    return parsed.identity;
  }

  // Cryptographic and identity checks are shared; callers must separately
  // require verified email before returning this identity to the application.
  private async parseTokenPair(
    tokens: TokenSet,
    nonce?: string,
  ): Promise<{ emailVerified: unknown; identity: VerifiedTokens }> {
    if (tokens.token_type?.toLowerCase() !== "bearer") invalid();
    const [id, access] = await Promise.all([
      this.verify(tokens.id_token, "id"),
      this.verify(tokens.access_token, "access"),
    ]);
    if (
      id.sub !== access.sub ||
      (nonce !== undefined &&
        (typeof id.nonce !== "string" || !secureEqual(id.nonce, nonce)))
    )
      invalid();
    if (typeof id.at_hash === "string") {
      const expected = createHash("sha256")
        .update(tokens.access_token)
        .digest()
        .subarray(0, 16)
        .toString("base64url");
      if (!secureEqual(id.at_hash, expected)) invalid();
    }
    if (
      typeof id.email !== "string" ||
      !id.email.trim() ||
      typeof id.auth_time !== "number" ||
      !Number.isFinite(id.auth_time) ||
      id.auth_time <= 0 ||
      id.auth_time > Date.now() / 1000 + 60
    )
      invalid();
    let provider: Provider = "cognito";
    if (id.identities !== undefined) {
      if (!Array.isArray(id.identities)) invalid();
      if (id.identities.length > 0) {
        if (
          !id.identities.every(
            (identity: unknown) => object(identity).providerName === "Google",
          )
        )
          invalid();
        provider = "google";
      }
    }
    let legacyMigrationId: string | undefined;
    if (
      provider === "cognito" &&
      id["custom:legacy_migration_id"] !== undefined
    ) {
      const value = id["custom:legacy_migration_id"];
      if (
        typeof value !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          value,
        )
      )
        invalid();
      legacyMigrationId = value.toLowerCase();
    }
    let googleProof: VerifiedTokens["googleProof"];
    if (
      provider === "google" &&
      Array.isArray(id.identities) &&
      id.identities.length === 1
    ) {
      const subject = object(id.identities[0]).userId;
      const accessToken = id["custom:google_access_token"];
      if (
        typeof subject === "string" &&
        subject.length > 0 &&
        subject.length <= 255 &&
        typeof accessToken === "string" &&
        accessToken.length > 0 &&
        accessToken.length <= 2048 &&
        !/\s/.test(accessToken)
      )
        googleProof = { subject, accessToken };
    }
    return {
      emailVerified: id.email_verified,
      identity: {
        subject: id.sub!,
        email: id.email.trim().toLowerCase(),
        provider,
        googleEmailAuthoritative: false,
        ...(legacyMigrationId ? { legacyMigrationId } : {}),
        ...(googleProof ? { googleProof } : {}),
        authTime: new Date(id.auth_time * 1000),
        accessExpiresAt: new Date(Math.min(id.exp!, access.exp!) * 1000),
        refreshToken:
          typeof tokens.refresh_token === "string" && tokens.refresh_token
            ? tokens.refresh_token
            : undefined,
      },
    };
  }

  private async validateCompletedEmailOtp(
    tokens: TokenSet,
    challengeEmail: string,
  ): Promise<VerifiedTokens> {
    const initial = await this.parseTokenPair(tokens);
    const identity = initial.identity;
    if (identity.email !== challengeEmail.trim().toLowerCase()) invalid();
    if (initial.emailVerified === true) return identity;
    // Cognito can issue the first MFA response just before its profile's email
    // verification update is reflected in the ID token. Recover only this exact
    // completed EMAIL_OTP case; every final token still needs strict validation.
    if (
      initial.emailVerified !== false ||
      identity.provider !== "cognito" ||
      !identity.refreshToken ||
      /\s/.test(identity.refreshToken)
    )
      invalid();
    const originalRefresh = identity.refreshToken;
    let rotatedRefresh: string | undefined;
    try {
      const refreshedSet = await this.requestRefreshedTokens(originalRefresh);
      if (
        typeof refreshedSet.refresh_token === "string" &&
        refreshedSet.refresh_token &&
        !/\s/.test(refreshedSet.refresh_token)
      )
        rotatedRefresh = refreshedSet.refresh_token;
      if (refreshedSet.refresh_token !== undefined && !rotatedRefresh)
        invalid();
      const fresh = await this.validateTokens(refreshedSet);
      if (
        fresh.subject !== identity.subject ||
        fresh.email !== identity.email ||
        fresh.provider !== "cognito" ||
        fresh.legacyMigrationId !== identity.legacyMigrationId ||
        fresh.authTime.getTime() !== identity.authTime.getTime()
      )
        invalid();
      return { ...fresh, refreshToken: fresh.refreshToken ?? originalRefresh };
    } catch (error) {
      // A failed completion has no app session. Revoke unused grants, including
      // any rotated token, without exposing provider responses or masking failure.
      await Promise.allSettled(
        [
          ...new Set(
            [originalRefresh, rotatedRefresh].filter((value): value is string =>
              Boolean(value),
            ),
          ),
        ].map((value) => this.revoke(value)),
      );
      throw error;
    }
  }

  async verifyGoogleEmailAuthority(tokens: VerifiedTokens): Promise<boolean> {
    if (tokens.provider !== "google" || !tokens.googleProof) return false;
    // Read current Google account claims, rather than a possibly stale mapped
    // hd/email attribute. The signed Cognito identity pins the upstream subject.
    // Called only before the first automatic link, never on session refresh.
    const response = await this.request(
      "https://openidconnect.googleapis.com/v1/userinfo",
      {
        headers: {
          Authorization: `Bearer ${tokens.googleProof.accessToken}`,
          Accept: "application/json",
        },
      },
    );
    if (response.status === 401 || response.status === 403) return false;
    if (!response.ok) throw new AuthError("AUTH_UNAVAILABLE", 503);
    const profile = await this.readJson(response);
    if (
      profile.sub !== tokens.googleProof.subject ||
      profile.email_verified !== true ||
      typeof profile.email !== "string" ||
      profile.email.trim().toLowerCase() !== tokens.email
    )
      return false;
    const domain = tokens.email.split("@");
    const gmail = domain.length === 2 && domain[1] === "gmail.com";
    const workspace =
      typeof profile.hd === "string" && profile.hd.trim().length > 0;
    return gmail || workspace;
  }

  private secretHash(username: string): string {
    return createHmac("sha256", this.config.clientSecret)
      .update(username + this.config.clientId)
      .digest("base64");
  }

  private async nativeRequest(
    operation:
      | "InitiateAuth"
      | "RespondToAuthChallenge"
      | "SignUp"
      | "ConfirmSignUp",
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    // Cognito public authentication API: the confidential client secret stays
    // server-side. Neither IAM credentials nor an administrative API are used.
    const response = await this.request(
      `https://cognito-idp.${this.config.region}.amazonaws.com/`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-amz-json-1.1",
          "X-Amz-Target": `AWSCognitoIdentityProviderService.${operation}`,
        },
        body: JSON.stringify({ ClientId: this.config.clientId, ...body }),
      },
    );
    const result = await this.readJson(response);
    if (!response.ok) {
      const type = String(result.__type ?? result.code ?? "")
        .split(/[#:]/)
        .pop();
      if (
        type === "TooManyRequestsException" ||
        type === "LimitExceededException"
      )
        throw new AuthError("RATE_LIMITED", 429);
      if (
        operation === "RespondToAuthChallenge" ||
        operation === "ConfirmSignUp" ||
        operation === "SignUp"
      ) {
        if (type === "CodeMismatchException")
          throw new AuthError("INVALID_CODE", 400);
        if (
          type === "ExpiredCodeException" ||
          type === "NotAuthorizedException"
        )
          throw new AuthError("CHALLENGE_EXPIRED", 400);
        if (
          type === "InvalidPasswordException" ||
          type === "PasswordHistoryPolicyViolationException"
        )
          throw new AuthError("PASSWORD_POLICY", 400);
      }
      if (
        (operation === "SignUp" || operation === "ConfirmSignUp") &&
        ["UsernameExistsException", "AliasExistsException"].includes(type ?? "")
      )
        throw new AuthError("IDENTITY_CONFLICT", 409);
      if (
        [
          "NotAuthorizedException",
          "UserNotFoundException",
          "UserNotConfirmedException",
          "PasswordResetRequiredException",
        ].includes(type ?? "")
      )
        throw new AuthError("INVALID_AUTH", 401);
      // Never log or forward provider messages, bodies, passwords, or sessions.
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    }
    return result;
  }

  async signUp(input: {
    email: string;
    password: string;
    enrollmentProof: string;
  }): Promise<NativeSignUpResult> {
    const email = input.email.trim().toLowerCase();
    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.length > 320 ||
      typeof input.password !== "string" ||
      !input.password ||
      input.password.length > 256 ||
      typeof input.enrollmentProof !== "string" ||
      !input.enrollmentProof ||
      input.enrollmentProof.length > 4096
    )
      throw new AuthError("INVALID_TRANSACTION", 400);
    const response = await this.nativeRequest("SignUp", {
      Username: email,
      Password: input.password,
      SecretHash: this.secretHash(email),
      UserAttributes: [{ Name: "email", Value: email }],
      ClientMetadata: { enrollment_proof: input.enrollmentProof },
    });
    // A signup response is provenance only, never an application session. Do not
    // accept automatic confirmation or USER_AUTH's optional passwordless grant.
    if (
      response.UserConfirmed !== false ||
      !isProviderSubject(response.UserSub)
    )
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    const delivery = response.CodeDeliveryDetails
      ? object(response.CodeDeliveryDetails)
      : {};
    if (
      delivery.DeliveryMedium !== "EMAIL" ||
      delivery.AttributeName !== "email"
    )
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    return {
      subject: response.UserSub,
      ...(typeof delivery.Destination === "string" &&
      delivery.Destination.length <= 320
        ? { deliveryDestination: delivery.Destination }
        : {}),
    };
  }

  async confirmSignUp(input: { email: string; code: string }): Promise<void> {
    const email = input.email.trim().toLowerCase();
    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.length > 320 ||
      !/^\d{6}$/.test(input.code)
    )
      throw new AuthError("INVALID_CODE", 400);
    await this.nativeRequest("ConfirmSignUp", {
      Username: email,
      SecretHash: this.secretHash(email),
      ConfirmationCode: input.code,
      ForceAliasCreation: false,
    });
    // Ignore any response Session. Normal password + EMAIL_OTP must still run.
  }

  private async nativeResponse(
    body: Record<string, unknown>,
    fallbackUsername: string,
    completedEmailOtp?: { email: string },
  ): Promise<NativeAuthResponse> {
    if (body.AuthenticationResult && !body.ChallengeName) {
      const result = object(body.AuthenticationResult);
      const tokenSet: TokenSet = {
        id_token: result.IdToken as string,
        access_token: result.AccessToken as string,
        refresh_token: result.RefreshToken as string | undefined,
        token_type: result.TokenType as string,
        expires_in: result.ExpiresIn as number,
      };
      const tokens = completedEmailOtp
        ? await this.validateCompletedEmailOtp(
            tokenSet,
            completedEmailOtp.email,
          )
        : await this.validateTokens(tokenSet);
      return { type: "authenticated", tokens };
    }
    if (
      body.ChallengeName !== "EMAIL_OTP" &&
      body.ChallengeName !== "NEW_PASSWORD_REQUIRED"
    )
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    const parameters = body.ChallengeParameters
      ? object(body.ChallengeParameters)
      : {};
    const username =
      parameters.USERNAME ?? parameters.USER_ID_FOR_SRP ?? fallbackUsername;
    if (
      typeof username !== "string" ||
      !username ||
      username.length > 320 ||
      typeof body.Session !== "string" ||
      body.Session.length < 20 ||
      body.Session.length > 4096
    )
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    if (
      body.ChallengeName === "NEW_PASSWORD_REQUIRED" &&
      parameters.requiredAttributes !== undefined
    ) {
      // Required email is pre-provisioned; never allow arbitrary attribute changes
      // through a password setup screen (especially approval or identity claims).
      let required: unknown;
      try {
        required = JSON.parse(String(parameters.requiredAttributes));
      } catch {
        throw new AuthError("AUTH_UNAVAILABLE", 503);
      }
      if (!Array.isArray(required) || required.length !== 0)
        throw new AuthError("AUTH_UNAVAILABLE", 503);
    }
    const destination = parameters.CODE_DELIVERY_DESTINATION;
    return {
      type: "challenge",
      challenge: body.ChallengeName,
      username,
      session: body.Session,
      ...(typeof destination === "string" && destination.length <= 320
        ? { deliveryDestination: destination }
        : {}),
    };
  }

  async initiatePassword(
    email: string,
    password: string,
  ): Promise<NativeAuthResponse> {
    const username = email.trim().toLowerCase();
    if (
      !username ||
      username.length > 320 ||
      typeof password !== "string" ||
      !password ||
      password.length > 256
    )
      throw new AuthError("INVALID_AUTH", 401);
    const response = await this.nativeRequest("InitiateAuth", {
      AuthFlow: "USER_PASSWORD_AUTH",
      AuthParameters: {
        USERNAME: username,
        PASSWORD: password,
        SECRET_HASH: this.secretHash(username),
      },
    });
    return this.nativeResponse(response, username);
  }

  async respondNativeChallenge(
    input: NativeChallengeInput,
  ): Promise<NativeAuthResponse> {
    if (
      !input.username ||
      input.username.length > 320 ||
      !input.session ||
      input.session.length > 4096
    )
      throw new AuthError("CHALLENGE_EXPIRED", 400);
    const answers: Record<string, string> = {
      USERNAME: input.username,
      SECRET_HASH: this.secretHash(input.username),
    };
    if (input.challenge === "EMAIL_OTP") {
      if (typeof input.code !== "string" || !/^\d{6}$/.test(input.code))
        throw new AuthError("INVALID_CODE", 400);
      answers.EMAIL_OTP_CODE = input.code;
    } else if (input.challenge === "NEW_PASSWORD_REQUIRED") {
      if (
        typeof input.newPassword !== "string" ||
        !input.newPassword ||
        input.newPassword.length > 256
      )
        throw new AuthError("PASSWORD_POLICY", 400);
      answers.NEW_PASSWORD = input.newPassword;
    } else throw new AuthError("CHALLENGE_EXPIRED", 400);
    const response = await this.nativeRequest("RespondToAuthChallenge", {
      ChallengeName: input.challenge,
      Session: input.session,
      ChallengeResponses: answers,
    });
    return this.nativeResponse(
      response,
      input.username,
      input.challenge === "EMAIL_OTP" &&
        typeof input.email === "string" &&
        input.email.trim()
        ? { email: input.email }
        : undefined,
    );
  }

  private async tokenRequest(params: URLSearchParams): Promise<TokenSet> {
    const response = await this.request(`${this.config.domain}/oauth2/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: this.basicAuth(),
      },
      body: params,
    });
    const body = await this.readJson(response);
    if (!response.ok) {
      if (
        response.status < 500 &&
        ["invalid_grant", "access_denied"].includes(String(body.error))
      )
        invalid();
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    }
    if (
      typeof body.id_token !== "string" ||
      typeof body.access_token !== "string"
    )
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    return body as TokenSet;
  }
  private basicAuth(): string {
    return `Basic ${Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString("base64")}`;
  }
  async exchange(
    code: string,
    verifier: string,
    nonce: string,
  ): Promise<VerifiedTokens> {
    const tokens = await this.tokenRequest(
      new URLSearchParams({
        grant_type: "authorization_code",
        client_id: this.config.clientId,
        code,
        redirect_uri: this.config.callbackUrl,
        code_verifier: verifier,
      }),
    );
    const validated = await this.validateTokens(tokens, nonce);
    if (!validated.refreshToken) throw new AuthError("AUTH_UNAVAILABLE", 503);
    return validated;
  }
  private async requestRefreshedTokens(
    refreshToken: string,
  ): Promise<TokenSet> {
    return this.tokenRequest(
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: this.config.clientId,
        refresh_token: refreshToken,
      }),
    );
  }
  async refresh(refreshToken: string): Promise<VerifiedTokens> {
    return this.validateTokens(await this.requestRefreshedTokens(refreshToken));
  }
  async revoke(refreshToken: string): Promise<void> {
    const response = await this.request(`${this.config.domain}/oauth2/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: this.basicAuth(),
      },
      body: new URLSearchParams({ token: refreshToken }),
    });
    if (!response.ok) throw new AuthError("AUTH_UNAVAILABLE", 503);
  }
}
