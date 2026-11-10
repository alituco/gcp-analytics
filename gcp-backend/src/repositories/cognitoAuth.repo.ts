import { pool } from "../config/db";
import type { Pool, PoolClient } from "pg";
import { AuthError } from "../services/auth/cognito/errors";
import type { Provider } from "../services/auth/cognito/client";

export type IdentityRecord = {
  id: string;
  user_id: string;
  issuer: string;
  subject: string;
  provider: Provider;
  verified_email: string;
  email: string;
  is_active: boolean;
  auth_policy: "legacy" | "cognito";
};
export type SessionRecord = {
  id: string;
  token_hash: string;
  user_id: string;
  identity_id: string;
  refresh_token_enc: string;
  access_expires_at: Date;
  expires_at: Date;
  native_authenticated_at: Date | null;
  refresh_generation: string;
  created_at: Date;
  revoked_at: Date | null;
  issuer: string;
  subject: string;
  provider: Provider;
  email: string;
  is_active: boolean;
  auth_policy: "legacy" | "cognito";
  google_linked: boolean;
  remember_me: boolean;
};
export type TransactionRecord = {
  state_hash: string;
  browser_binding_hash: string;
  verifier_enc: string;
  nonce: string;
  purpose: "login" | "link" | "reauth";
  expected_provider: Provider;
  bound_user_id: string | null;
  bound_session_id: string | null;
  return_to: string;
  created_at: Date;
  expires_at: Date;
  consumed_at?: Date | null;
  remember_me: boolean;
};
export type NewSession = {
  id: string;
  tokenHash: string;
  userId: string;
  identityId: string;
  refreshTokenEnc: string;
  accessExpiresAt: Date;
  expiresAt: Date;
  nativeAuthenticatedAt: Date | null;
  rememberMe?: boolean;
  email: string;
};
export type SessionWriter = {
  refresh: (encryptedToken: string, accessExpiresAt: Date) => Promise<void>;
  revoke: () => Promise<void>;
};

const SESSION_SELECT = `SELECT s.*, i.issuer, i.subject, i.provider, u.email, u.is_active, u.auth_policy,
  EXISTS (SELECT 1 FROM public.user_auth_identities g WHERE g.user_id=s.user_id AND g.issuer=i.issuer AND g.provider='google') AS google_linked
  FROM public.auth_sessions s JOIN public.user_auth_identities i ON i.id=s.identity_id AND i.user_id=s.user_id
  JOIN public.users u ON u.id=s.user_id WHERE s.token_hash=$1`;

export class CognitoAuthRepository {
  constructor(private readonly db: Pool = pool) {}
  async saveTransaction(value: TransactionRecord): Promise<void> {
    await this.db.query(
      `WITH old_transactions AS (
      DELETE FROM public.auth_transactions WHERE state_hash IN (
        SELECT state_hash FROM public.auth_transactions WHERE expires_at<now()-interval '1 day'
        LIMIT 100 FOR UPDATE SKIP LOCKED
      )
    ), old_sessions AS (
      DELETE FROM public.auth_sessions WHERE id IN (
        SELECT id FROM public.auth_sessions WHERE expires_at<now()-interval '1 day'
        LIMIT 100 FOR UPDATE SKIP LOCKED
      )
    ) INSERT INTO public.auth_transactions
      (state_hash,browser_binding_hash,verifier_enc,nonce,purpose,expected_provider,bound_user_id,bound_session_id,return_to,created_at,expires_at,remember_me)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        value.state_hash,
        value.browser_binding_hash,
        value.verifier_enc,
        value.nonce,
        value.purpose,
        value.expected_provider,
        value.bound_user_id,
        value.bound_session_id,
        value.return_to,
        value.created_at,
        value.expires_at,
        value.remember_me === true,
      ],
    );
  }
  async consumeTransaction(
    stateHash: string,
    bindingHash: string,
  ): Promise<TransactionRecord | null> {
    const { rows } = await this.db.query<TransactionRecord>(
      `UPDATE public.auth_transactions SET consumed_at=now()
      WHERE state_hash=$1 AND browser_binding_hash=$2 AND consumed_at IS NULL AND expires_at>now() RETURNING *`,
      [stateHash, bindingHash],
    );
    return rows[0] ?? null;
  }
  async getSession(tokenHash: string): Promise<SessionRecord | null> {
    const { rows } = await this.db.query<SessionRecord>(SESSION_SELECT, [
      tokenHash,
    ]);
    return rows[0] ?? null;
  }
  async findIdentity(
    issuer: string,
    subject: string,
  ): Promise<IdentityRecord | null> {
    const { rows } = await this.db.query<IdentityRecord>(
      `SELECT i.*,u.email,u.is_active,u.auth_policy
      FROM public.user_auth_identities i JOIN public.users u ON u.id=i.user_id WHERE i.issuer=$1 AND i.subject=$2`,
      [issuer, subject],
    );
    return rows[0] ?? null;
  }
  private async transaction<T>(
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout='2s'");
      await client.query("SET LOCAL statement_timeout='10s'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout='30s'");
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  async withLockedSession<T>(
    tokenHash: string,
    operation: (
      record: SessionRecord | null,
      writer: SessionWriter,
    ) => Promise<T>,
  ): Promise<T> {
    return this.transaction(async (client) => {
      const { rows } = await client.query<SessionRecord>(
        `${SESSION_SELECT} FOR UPDATE OF s`,
        [tokenHash],
      );
      const record = rows[0] ?? null;
      const writer: SessionWriter = {
        refresh: async (encryptedToken, accessExpiresAt) => {
          await client.query(
            `UPDATE public.auth_sessions SET refresh_token_enc=$2,access_expires_at=$3,refresh_generation=refresh_generation+1
            WHERE token_hash=$1 AND revoked_at IS NULL`,
            [tokenHash, encryptedToken, accessExpiresAt],
          );
        },
        revoke: async () => {
          await client.query(
            "UPDATE public.auth_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE token_hash=$1",
            [tokenHash],
          );
        },
      };
      return operation(record, writer);
    });
  }
  async createSession(
    value: NewSession,
    replacingSessionId?: string,
  ): Promise<SessionRecord | null> {
    return this.transaction(async (client) => {
      let prior: SessionRecord | null = null;
      if (replacingSessionId) {
        const old = await client.query<SessionRecord>(
          `${SESSION_SELECT.replace("WHERE s.token_hash=$1", "WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()")} FOR UPDATE OF s`,
          [replacingSessionId, value.userId],
        );
        if (old.rowCount !== 1) throw new AuthError("INVALID_AUTH", 401);
        prior = old.rows[0];
        // A step-up rotates credentials without extending the original session
        // horizon or changing whether the browser should persist its cookie.
        if (
          prior.remember_me !== (value.rememberMe === true) ||
          prior.expires_at.getTime() !== value.expiresAt.getTime()
        ) {
          throw new AuthError("INVALID_AUTH", 401);
        }
      }
      const inserted = await client.query(
        `INSERT INTO public.auth_sessions
        (id,token_hash,user_id,identity_id,refresh_token_enc,access_expires_at,expires_at,native_authenticated_at,remember_me)
        SELECT $1,$2,u.id,i.id,$5,$6,$7,$8,$10 FROM public.users u JOIN public.user_auth_identities i ON i.user_id=u.id
        WHERE u.id=$3 AND i.id=$4 AND u.is_active=true AND u.auth_policy='cognito' AND lower(trim(u.email))=$9
        RETURNING id`,
        [
          value.id,
          value.tokenHash,
          value.userId,
          value.identityId,
          value.refreshTokenEnc,
          value.accessExpiresAt,
          value.expiresAt,
          value.nativeAuthenticatedAt,
          value.email,
          value.rememberMe === true,
        ],
      );
      if (inserted.rowCount !== 1)
        throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
      if (replacingSessionId)
        await client.query(
          "UPDATE public.auth_sessions SET revoked_at=now() WHERE id=$1",
          [replacingSessionId],
        );
      return prior;
    });
  }
  async revokeSession(tokenHash: string): Promise<SessionRecord | null> {
    return this.withLockedSession(tokenHash, async (record, writer) => {
      if (record) await writer.revoke();
      return record;
    });
  }
  async linkGoogleIdentity(input: {
    issuer: string;
    subject: string;
    email: string;
    userId: string;
    sessionId: string;
  }): Promise<void> {
    await this.transaction(async (client) => {
      const valid = await client.query(
        `SELECT s.id FROM public.auth_sessions s JOIN public.users u ON u.id=s.user_id
        WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()
        AND s.native_authenticated_at>=now()-interval '5 minutes'
        AND u.is_active=true AND u.auth_policy='cognito' AND lower(trim(u.email))=$3 FOR UPDATE OF s,u`,
        [input.sessionId, input.userId, input.email],
      );
      if (valid.rowCount !== 1) throw new AuthError("REAUTH_REQUIRED", 403);
      await client.query(
        `INSERT INTO public.user_auth_identities(user_id,issuer,subject,provider,verified_email)
        VALUES ($1,$2,$3,'google',$4) ON CONFLICT DO NOTHING`,
        [input.userId, input.issuer, input.subject, input.email],
      );
      const linked = await client.query(
        `SELECT user_id,provider FROM public.user_auth_identities WHERE issuer=$1 AND subject=$2`,
        [input.issuer, input.subject],
      );
      if (
        String(linked.rows[0]?.user_id) !== input.userId ||
        linked.rows[0]?.provider !== "google"
      )
        throw new AuthError("IDENTITY_CONFLICT", 409);
    });
  }
  /** Called only after current Google email authority has been verified.
   * Resolves approval; it never creates a user, changes policy, or grants access.
   */
  async resolveApprovedGoogleIdentity(input: {
    issuer: string;
    subject: string;
    email: string;
  }): Promise<IdentityRecord> {
    const email = input.email.trim().toLowerCase();
    if (!email || !input.issuer || !input.subject) {
      throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    }
    return this.transaction(async (client) => {
      // Include inactive and legacy matches when detecting ambiguity. Two rows
      // sharing a normalized email must never be resolved with an arbitrary LIMIT 1.
      // Lock the approved user so concurrent first sign-ins serialize, including
      // attempts to attach two different Google identities to the same account.
      const matches = await client.query<{
        id: string;
        email: string;
        is_active: boolean;
        auth_policy: string;
      }>(
        `SELECT id,email,is_active,auth_policy FROM public.users
          WHERE lower(trim(email))=$1 ORDER BY id FOR UPDATE`,
        [email],
      );
      const user = matches.rows[0];
      if (
        matches.rowCount !== 1 ||
        !user?.is_active ||
        user.auth_policy !== "cognito"
      ) {
        throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
      }
      await client.query(
        `INSERT INTO public.user_auth_identities(user_id,issuer,subject,provider,verified_email)
        VALUES ($1,$2,$3,'google',$4) ON CONFLICT DO NOTHING`,
        [user.id, input.issuer, input.subject, email],
      );
      const { rows } = await client.query<IdentityRecord>(
        `SELECT i.*,u.email,u.is_active,u.auth_policy
        FROM public.user_auth_identities i JOIN public.users u ON u.id=i.user_id
        WHERE i.issuer=$1 AND i.subject=$2`,
        [input.issuer, input.subject],
      );
      const identity = rows[0];
      // Idempotence permits only the identical existing mapping. Never move a
      // subject to another account or replace this user's previously linked Google ID.
      if (
        !identity ||
        identity.user_id !== String(user.id) ||
        identity.provider !== "google"
      ) {
        throw new AuthError("IDENTITY_CONFLICT", 409);
      }
      return identity;
    });
  }
  // Operator-only helper. Never call this from a public login callback.
  async provisionNativeIdentity(input: {
    userId: number;
    issuer: string;
    subject: string;
    email: string;
  }): Promise<void> {
    await this.transaction(async (client) => {
      const user = await client.query(
        `SELECT id FROM public.users WHERE id=$1 AND lower(trim(email))=$2 AND is_active=true FOR UPDATE`,
        [input.userId, input.email.trim().toLowerCase()],
      );
      if (user.rowCount !== 1) throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
      await client.query(
        `INSERT INTO public.user_auth_identities(user_id,issuer,subject,provider,verified_email)
        VALUES ($1,$2,$3,'cognito',$4) ON CONFLICT DO NOTHING`,
        [
          input.userId,
          input.issuer,
          input.subject,
          input.email.trim().toLowerCase(),
        ],
      );
      const existing = await client.query(
        `SELECT user_id,provider FROM public.user_auth_identities WHERE issuer=$1 AND subject=$2`,
        [input.issuer, input.subject],
      );
      if (
        Number(existing.rows[0]?.user_id) !== input.userId ||
        existing.rows[0]?.provider !== "cognito"
      )
        throw new AuthError("IDENTITY_CONFLICT", 409);
      await client.query(
        `UPDATE public.users SET legacy_auth_valid_after=CASE WHEN auth_policy='legacy' THEN now() ELSE legacy_auth_valid_after END,
        auth_policy='cognito' WHERE id=$1`,
        [input.userId],
      );
    });
  }
}
export type AuthRepository = Pick<
  CognitoAuthRepository,
  | "saveTransaction"
  | "consumeTransaction"
  | "getSession"
  | "findIdentity"
  | "withLockedSession"
  | "createSession"
  | "revokeSession"
  | "linkGoogleIdentity"
  | "resolveApprovedGoogleIdentity"
>;
