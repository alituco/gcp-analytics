import { createHash, createPublicKey, type KeyObject } from "node:crypto";
import jwt, { type JwtPayload } from "jsonwebtoken";
import type { CognitoConfig } from "./config";
import { AuthError } from "./errors";
import { secureEqual } from "./crypto";

export type Provider = "cognito" | "google";
export type VerifiedTokens = {
  subject: string;
  email: string;
  provider: Provider;
  googleEmailAuthoritative: boolean;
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
export interface CognitoClient {
  exchange(
    code: string,
    verifier: string,
    nonce: string,
  ): Promise<VerifiedTokens>;
  refresh(refreshToken: string): Promise<VerifiedTokens>;
  revoke(refreshToken: string): Promise<void>;
  verifyGoogleEmailAuthority?(tokens: VerifiedTokens): Promise<boolean>;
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
      id.email_verified !== true ||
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
      subject: id.sub!,
      email: id.email.trim().toLowerCase(),
      provider,
      googleEmailAuthoritative: false,
      ...(googleProof ? { googleProof } : {}),
      authTime: new Date(id.auth_time * 1000),
      accessExpiresAt: new Date(Math.min(id.exp!, access.exp!) * 1000),
      refreshToken:
        typeof tokens.refresh_token === "string" && tokens.refresh_token
          ? tokens.refresh_token
          : undefined,
    };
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
  async refresh(refreshToken: string): Promise<VerifiedTokens> {
    const tokens = await this.tokenRequest(
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: this.config.clientId,
        refresh_token: refreshToken,
      }),
    );
    return this.validateTokens(tokens);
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
