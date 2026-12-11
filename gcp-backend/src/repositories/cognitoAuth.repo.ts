import { pool } from "../config/db";
import type { Pool, PoolClient } from "pg";
import { AuthError } from "../services/auth/cognito/errors";
import type {
  Provider,
  NativeAuthChallenge,
} from "../services/auth/cognito/client";
import {
  EnrollmentRepository,
  resolveEnrollmentIdentityWithClient,
} from "../services/accessV2/enrollment.repo";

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
  onboarding_id?: string | null;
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
export type NativeTransactionRecord = {
  transaction_hash: string;
  browser_binding_hash: string;
  challenge: NativeAuthChallenge;
  challenge_payload_enc: string;
  delivery_destination: string | null;
  purpose: "login" | "reauth";
  bound_user_id: string | null;
  bound_session_id: string | null;
  remember_me: boolean;
  return_to: string;
  created_at: Date;
  expires_at: Date;
  attempts: number;
  consumed_at: Date | null;
  onboarding_id?: string | null;
};
export type NativeTransactionWriter = {
  getSession(tokenHash: string): Promise<SessionRecord | null>;
  findIdentity(issuer: string, subject: string): Promise<IdentityRecord | null>;
  resolveNativeMigrationIdentity(input: {
    issuer: string;
    subject: string;
    email: string;
    migrationId: string;
  }): Promise<IdentityRecord>;
  resolveNativeEnrollmentIdentity?(input: {
    issuer: string;
    clientId: string;
    subject: string;
    email: string;
  }): Promise<IdentityRecord>;
  failAttempt(): Promise<number>;
  advance(
    challenge: NativeAuthChallenge,
    encryptedPayload: string,
    destination?: string,
  ): Promise<void>;
  consume(): Promise<void>;
  finish(
    session: NewSession,
    replacingSessionId?: string,
  ): Promise<SessionRecord | null>;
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
      (state_hash,browser_binding_hash,verifier_enc,nonce,purpose,expected_provider,bound_user_id,bound_session_id,return_to,created_at,expires_at,remember_me,onboarding_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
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
        value.onboarding_id ?? null,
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
  private async createSessionWithClient(
    client: PoolClient,
    value: NewSession,
    replacingSessionId?: string,
  ): Promise<SessionRecord | null> {
    let prior: SessionRecord | null = null;
    if (replacingSessionId) {
      const old = await client.query<SessionRecord>(
        `${SESSION_SELECT.replace("WHERE s.token_hash=$1", "WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()")} FOR UPDATE OF s`,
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
  }
  async createSession(
    value: NewSession,
    replacingSessionId?: string,
  ): Promise<SessionRecord | null> {
    return this.transaction((client) =>
      this.createSessionWithClient(client, value, replacingSessionId),
    );
  }
  async saveNativeTransaction(value: NativeTransactionRecord): Promise<void> {
    await this.db.query(
      `WITH expired AS (
      DELETE FROM public.auth_native_transactions WHERE transaction_hash IN (
        SELECT transaction_hash FROM public.auth_native_transactions
        WHERE expires_at<now()-interval '1 day' LIMIT 100 FOR UPDATE SKIP LOCKED
      )
    ) INSERT INTO public.auth_native_transactions
      (transaction_hash,browser_binding_hash,challenge,challenge_payload_enc,delivery_destination,purpose,bound_user_id,bound_session_id,remember_me,return_to,created_at,expires_at,onboarding_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        value.transaction_hash,
        value.browser_binding_hash,
        value.challenge,
        value.challenge_payload_enc,
        value.delivery_destination,
        value.purpose,
        value.bound_user_id,
        value.bound_session_id,
        value.remember_me,
        value.return_to,
        value.created_at,
        value.expires_at,
        value.onboarding_id ?? null,
      ],
    );
  }
  async withLockedNativeTransaction<T>(
    transactionHash: string,
    bindingHash: string,
    operation: (
      record: NativeTransactionRecord | null,
      writer: NativeTransactionWriter,
    ) => Promise<T>,
  ): Promise<T> {
    return this.transaction(async (client) => {
      const { rows } = await client.query<NativeTransactionRecord>(
        `SELECT * FROM public.auth_native_transactions
        WHERE transaction_hash=$1 AND browser_binding_hash=$2 FOR UPDATE`,
        [transactionHash, bindingHash],
      );
      const ensureRecord = () => {
        if (!rows[0]) throw new AuthError("INVALID_TRANSACTION", 400);
      };
      let migrationResolved = false;
      let migrationSessionCreated = false;
      let migrationIdentity: IdentityRecord | null = null;
      const writer: NativeTransactionWriter = {
        getSession: async (tokenHash) => {
          ensureRecord();
          const result = await client.query<SessionRecord>(SESSION_SELECT, [
            tokenHash,
          ]);
          return result.rows[0] ?? null;
        },
        findIdentity: async (issuer, subject) => {
          ensureRecord();
          const result = await client.query<IdentityRecord>(
            `SELECT i.*,u.email,u.is_active,u.auth_policy
            FROM public.user_auth_identities i JOIN public.users u ON u.id=i.user_id WHERE i.issuer=$1 AND i.subject=$2`,
            [issuer, subject],
          );
          return result.rows[0] ?? null;
        },
        resolveNativeEnrollmentIdentity: async (input) => {
          ensureRecord();
          const record = rows[0];
          if (
            !record.onboarding_id ||
            record.purpose !== "login" ||
            record.challenge !== "EMAIL_OTP" ||
            record.consumed_at ||
            record.expires_at.getTime() <= Date.now() ||
            record.attempts >= 5 ||
            migrationSessionCreated
          )
            throw new AuthError("CHALLENGE_EXPIRED", 400);
          migrationResolved = true;
          migrationIdentity = await resolveEnrollmentIdentityWithClient(
            client,
            this.db,
            {
              ...input,
              onboardingId: record.onboarding_id,
              bindingHash,
              provider: "cognito",
            },
          );
          return migrationIdentity;
        },
        resolveNativeMigrationIdentity: async (input) => {
          ensureRecord();
          const record = rows[0];
          if (
            record.challenge !== "EMAIL_OTP" ||
            record.consumed_at ||
            record.attempts >= 5 ||
            record.expires_at.getTime() <= Date.now() ||
            migrationSessionCreated
          )
            throw new AuthError("CHALLENGE_EXPIRED", 400);
          migrationResolved = true;
          const identity = await this.resolveNativeMigrationWithClient(
            client,
            input,
          );
          if (
            record.purpose === "reauth" &&
            record.bound_user_id !== identity.user_id
          )
            throw new AuthError("INVALID_AUTH", 401);
          migrationIdentity = identity;
          return identity;
        },
        failAttempt: async () => {
          ensureRecord();
          const result = await client.query<{ attempts: number }>(
            `UPDATE public.auth_native_transactions
            SET attempts=LEAST(attempts+1,5),consumed_at=CASE WHEN attempts+1>=5 THEN now() ELSE consumed_at END
            WHERE transaction_hash=$1 AND consumed_at IS NULL RETURNING attempts`,
            [transactionHash],
          );
          return result.rows[0]?.attempts ?? 5;
        },
        advance: async (challenge, payload, destination) => {
          ensureRecord();
          const result = await client.query(
            `UPDATE public.auth_native_transactions
            SET challenge=$2,challenge_payload_enc=$3,delivery_destination=$4
            WHERE transaction_hash=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp() AND attempts<5`,
            [transactionHash, challenge, payload, destination ?? null],
          );
          if (result.rowCount !== 1)
            throw new AuthError("CHALLENGE_EXPIRED", 400);
        },
        consume: async () => {
          ensureRecord();
          await client.query(
            `UPDATE public.auth_native_transactions
          SET consumed_at=COALESCE(consumed_at,now()) WHERE transaction_hash=$1`,
            [transactionHash],
          );
        },
        finish: async (session, replacingSessionId) => {
          ensureRecord();
          if (
            migrationResolved &&
            (!migrationIdentity ||
              session.userId !== migrationIdentity.user_id ||
              session.identityId !== migrationIdentity.id ||
              session.email !== migrationIdentity.email.trim().toLowerCase() ||
              !session.nativeAuthenticatedAt)
          )
            throw new AuthError("INVALID_AUTH", 401);
          const result = await client.query(
            `UPDATE public.auth_native_transactions SET consumed_at=now()
            WHERE transaction_hash=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp() AND attempts<5`,
            [transactionHash],
          );
          if (result.rowCount !== 1)
            throw new AuthError("CHALLENGE_EXPIRED", 400);
          const prior = await this.createSessionWithClient(
            client,
            session,
            replacingSessionId,
          );
          migrationSessionCreated = true;
          return prior;
        },
      };
      const outcome = await operation(rows[0] ?? null, writer);
      if (migrationResolved && !migrationSessionCreated)
        throw new AuthError("AUTH_UNAVAILABLE", 503);
      return outcome;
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
        WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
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
  private async resolveGoogleWithClient(
    client: PoolClient,
    input: {
      issuer: string;
      subject: string;
      email: string;
    },
    allowMigration: boolean,
  ): Promise<IdentityRecord> {
    const email = input.email.trim().toLowerCase();
    if (!email || !input.issuer || !input.subject) {
      throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    }
    // Include inactive and legacy matches when detecting ambiguity. Two rows
    // sharing a normalized email must never be resolved with an arbitrary LIMIT 1.
    // Lock the approved user so concurrent first sign-ins serialize, including
    // attempts to attach two different Google identities to the same account.
    const locked = await client.query<{ id: string }>(
      `SELECT u.id FROM public.users u
        WHERE lower(trim(u.email))=$1 ORDER BY u.id FOR UPDATE OF u`,
      [email],
    );
    if (locked.rowCount !== 1) throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    // READ COMMITTED takes a statement snapshot before a row-lock wait. An
    // identity EXISTS inside that same SELECT could therefore miss a native
    // completion that commits while we wait, even though the locked user tuple
    // is updated. Read eligibility in a new statement after owning the lock.
    // Recheck every normalized-email match rather than weakening ambiguity or
    // accepting a completed cohort without its authoritative native identity.
    const matches = await client.query<{
      id: string;
      email: string;
      is_active: boolean;
      auth_policy: string;
      has_legacy_password: boolean;
      migration_hash_supported: boolean;
      native_exists: boolean;
    }>(
      `SELECT u.id,u.email,u.is_active,u.auth_policy,u.password_hash IS NOT NULL AS has_legacy_password,
        (u.password_hash IS NULL OR u.password_hash ~ '^[$]2[aby][$](0[4-9]|1[0-2])[$][./A-Za-z0-9]{53}$') AS migration_hash_supported,
        EXISTS (SELECT 1 FROM public.user_auth_identities i
          WHERE i.user_id=u.id AND i.issuer=$2 AND i.provider='cognito') AS native_exists
        FROM public.users u WHERE lower(trim(u.email))=$1 ORDER BY u.id`,
      [email, input.issuer],
    );
    const user = matches.rows[0];
    if (
      matches.rowCount !== 1 ||
      user?.id !== locked.rows[0].id ||
      !user?.is_active ||
      !["legacy", "cognito"].includes(user.auth_policy)
    ) {
      throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    }
    if (user.auth_policy !== "cognito" && !allowMigration)
      throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    if (allowMigration && !user.native_exists && user.has_legacy_password) {
      if (!user.migration_hash_supported)
        throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
      // The fresh provider-proven mailbox belongs to this existing local account.
      // Preserve its old-password migration before disabling legacy credentials.
      // Never replace a provenance UUID or reopen completed/stale enrollment.
      await client.query(
        `INSERT INTO public.cognito_migration_accounts(user_id,issuer,email,password_hash_fingerprint)
          SELECT id,$2,lower(btrim(email)),encode(sha256(convert_to(password_hash,'UTF8')),'hex')
          FROM public.users WHERE id=$1 ON CONFLICT (user_id,issuer) DO NOTHING`,
        [user.id, input.issuer],
      );
      const cohort = await client.query(
        `SELECT c.email,c.native_completed_at,
          c.password_hash_fingerprint IS NOT DISTINCT FROM encode(sha256(convert_to(u.password_hash,'UTF8')),'hex') AS credential_current
          FROM public.cognito_migration_accounts c JOIN public.users u ON u.id=c.user_id
          WHERE c.user_id=$1 AND c.issuer=$2 FOR UPDATE OF c`,
        [user.id, input.issuer],
      );
      if (
        cohort.rowCount !== 1 ||
        cohort.rows[0].email !== email ||
        cohort.rows[0].native_completed_at !== null ||
        cohort.rows[0].credential_current !== true
      )
        throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    }
    if (user.auth_policy !== "cognito") {
      await this.cutOverAccount(client, user.id);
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
  }

  /** Existing approved accounts only. Historical cutover additionally requires
   * an application session in withApprovedGoogleIdentity's same transaction. */
  async resolveApprovedGoogleIdentity(input: {
    issuer: string;
    subject: string;
    email: string;
  }): Promise<IdentityRecord> {
    return this.transaction((client) =>
      this.resolveGoogleWithClient(client, input, false),
    );
  }

  /** Caller must first verify current authoritative Google mailbox ownership. */
  async withApprovedGoogleIdentity<T>(
    input: {
      issuer: string;
      subject: string;
      email: string;
    },
    operation: (
      identity: IdentityRecord,
      createSession: (value: NewSession) => Promise<void>,
    ) => Promise<T>,
  ): Promise<T> {
    return this.transaction(async (client) => {
      const identity = await this.resolveGoogleWithClient(client, input, true);
      let sessionCreated = false;
      const outcome = await operation(identity, async (value) => {
        if (
          sessionCreated ||
          value.userId !== identity.user_id ||
          value.identityId !== identity.id ||
          value.email !== identity.email.trim().toLowerCase() ||
          value.nativeAuthenticatedAt !== null
        )
          throw new AuthError("INVALID_AUTH", 401);
        await this.createSessionWithClient(client, value);
        sessionCreated = true;
      });
      if (!sessionCreated) throw new AuthError("AUTH_UNAVAILABLE", 503);
      return outcome;
    });
  }

  async prepareEnrollmentLogin(input: {
    id: string;
    bindingHash: string;
    issuer: string;
    clientId: string;
    provider: Provider;
  }): Promise<{ email: string }> {
    return new EnrollmentRepository(this.db).forLogin(input);
  }

  async withEnrolledGoogleIdentity<T>(
    input: {
      onboardingId: string;
      bindingHash: string;
      issuer: string;
      clientId: string;
      subject: string;
      email: string;
    },
    operation: (
      identity: IdentityRecord,
      createSession: (value: NewSession) => Promise<void>,
    ) => Promise<T>,
  ): Promise<T> {
    return this.transaction(async (client) => {
      const identity = await resolveEnrollmentIdentityWithClient(
        client,
        this.db,
        { ...input, provider: "google" },
      );
      let sessionCreated = false;
      const outcome = await operation(identity, async (value) => {
        if (
          sessionCreated ||
          value.userId !== identity.user_id ||
          value.identityId !== identity.id ||
          value.email !== identity.email.trim().toLowerCase() ||
          value.nativeAuthenticatedAt !== null
        )
          throw new AuthError("INVALID_AUTH", 401);
        await this.createSessionWithClient(client, value);
        sessionCreated = true;
      });
      if (!sessionCreated) throw new AuthError("AUTH_UNAVAILABLE", 503);
      return outcome;
    });
  }

  private async cutOverAccount(
    client: PoolClient,
    userId: string,
  ): Promise<void> {
    await client.query(
      `UPDATE public.users SET legacy_auth_valid_after=CASE WHEN auth_policy='legacy' THEN clock_timestamp() ELSE legacy_auth_valid_after END,
      auth_policy='cognito' WHERE id=$1`,
      [userId],
    );
  }

  private async resolveNativeMigrationWithClient(
    client: PoolClient,
    input: {
      issuer: string;
      subject: string;
      email: string;
      migrationId: string;
    },
  ): Promise<IdentityRecord> {
    const email = input.email.trim().toLowerCase();
    if (
      !email ||
      !input.issuer ||
      !input.subject ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        input.migrationId,
      )
    )
      throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    // User rows precede cohort rows in every migration path, so Google/native
    // completions serialize without reversing the lock order.
    const matches = await client.query<{
      id: string;
      email: string;
      is_active: boolean;
      auth_policy: string;
      password_hash_fingerprint: string | null;
    }>(
      `SELECT id,email,is_active,auth_policy,
        encode(sha256(convert_to(password_hash,'UTF8')),'hex') AS password_hash_fingerprint
      FROM public.users WHERE lower(trim(email))=$1 ORDER BY id FOR UPDATE`,
      [email],
    );
    const user = matches.rows[0];
    if (
      matches.rowCount !== 1 ||
      !user?.is_active ||
      !["legacy", "cognito"].includes(user.auth_policy)
    )
      throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    const cohort = await client.query<{
      user_id: string;
      email: string;
      password_hash_fingerprint: string | null;
      native_completed_at: Date | null;
    }>(
      `SELECT user_id,email,password_hash_fingerprint,native_completed_at FROM public.cognito_migration_accounts
      WHERE migration_id=$1::uuid AND issuer=$2 FOR UPDATE`,
      [input.migrationId, input.issuer],
    );
    const enrolled = cohort.rows[0];
    if (
      !enrolled ||
      enrolled.user_id !== String(user.id) ||
      enrolled.email !== email
    )
      throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    const readIdentity = () =>
      client.query<IdentityRecord>(
        `SELECT i.*,u.email,u.is_active,u.auth_policy FROM public.user_auth_identities i
      JOIN public.users u ON u.id=i.user_id WHERE i.issuer=$1 AND i.subject=$2`,
        [input.issuer, input.subject],
      );
    const existing = (await readIdentity()).rows[0];
    if (existing) {
      // A simultaneous successful completion may have committed after the
      // service's initial lookup. Accept only that exact authoritative mapping.
      if (
        existing.user_id !== String(user.id) ||
        existing.provider !== "cognito"
      )
        throw new AuthError("IDENTITY_CONFLICT", 409);
      if (existing.auth_policy !== "cognito")
        throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
      return existing;
    }
    if (
      enrolled.native_completed_at ||
      !enrolled.password_hash_fingerprint ||
      enrolled.password_hash_fingerprint !== user.password_hash_fingerprint
    )
      throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    await client.query(
      `INSERT INTO public.user_auth_identities(user_id,issuer,subject,provider,verified_email)
      VALUES ($1,$2,$3,'cognito',$4) ON CONFLICT DO NOTHING`,
      [user.id, input.issuer, input.subject, email],
    );
    const inserted = (await readIdentity()).rows[0];
    if (
      !inserted ||
      inserted.user_id !== String(user.id) ||
      inserted.provider !== "cognito"
    )
      throw new AuthError("IDENTITY_CONFLICT", 409);
    await client.query(
      `UPDATE public.cognito_migration_accounts SET native_completed_at=clock_timestamp()
      WHERE migration_id=$1::uuid AND native_completed_at IS NULL`,
      [input.migrationId],
    );
    await this.cutOverAccount(client, String(user.id));
    return { ...inserted, auth_policy: "cognito" };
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
  | "withApprovedGoogleIdentity"
  | "saveNativeTransaction"
  | "withLockedNativeTransaction"
> &
  Partial<
    Pick<
      CognitoAuthRepository,
      "prepareEnrollmentLogin" | "withEnrolledGoogleIdentity"
    >
  >;
