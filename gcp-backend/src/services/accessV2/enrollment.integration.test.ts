import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import type { Pool } from "pg";
import {
  CognitoAuthRepository,
  type IdentityRecord,
  type NewSession,
} from "../../repositories/cognitoAuth.repo";
import { hashToken, randomToken } from "../auth/cognito/crypto";
import { EnrollmentRepository, type EnrollmentRecord } from "./enrollment.repo";
import { AccessManagementService } from "./management.service";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();
const email = "invited@example.invalid";
const clientId = "synthetic-client";
async function fixture(
  run: (f: Awaited<ReturnType<typeof seed>>) => Promise<void>,
) {
  const isolated = await createIsolatedAccessTestDatabase("enrollment");
  const db = createAccessTestPool(isolated.databaseUrl);
  try {
    await run(await seed(db));
  } finally {
    await db.end();
    await isolated.cleanup();
  }
}
async function seed(db: Pool) {
  const issuer = `https://synthetic.invalid/${randomUUID()}`;
  const actor = Number(
    (
      await db.query(
        "INSERT INTO public.users(email,password_hash,role,auth_policy) VALUES ('platform@example.invalid',NULL,'viewer','cognito') RETURNING id",
      )
    ).rows[0].id,
  );
  await db.query(
    "INSERT INTO public.authorization_rollout_state(user_id,state) VALUES ($1,'v2_enforced')",
    [actor],
  );
  await db.query(
    "INSERT INTO public.platform_admin_assignments(user_id,is_active) VALUES ($1,true)",
    [actor],
  );
  const management = new AccessManagementService(db);
  const enrollments = new EnrollmentRepository(db);
  const auth = new CognitoAuthRepository(db);
  const invite = async (
    recipient = email,
    grants: Record<string, unknown> = {},
  ) => {
    const result = (await management.mutate(
      { userId: actor, contextHeader: "platform" },
      "invitation.staff.create",
      {},
      {
        expectedRevision: 0,
        reason: "Synthetic enrollment test",
        email: recipient,
        profileKind: "custom_staff",
        brandMode: "selected",
        brandKeys: ["dunn_brothers"],
        moduleGrants: [{ moduleId: "dunn-hot-cold-analysis", action: "read" }],
        dbacAccess: "manage",
        ...grants,
      },
    )) as { invitation: { id: string }; invitationToken: string };
    return {
      id: result.invitation.id,
      token: result.invitationToken,
      hash: hashToken(result.invitationToken),
    };
  };
  const start = async (
    purpose: "native_signup" | "google_login" = "native_signup",
    recipient = email,
  ) => {
    const invitation = await invite(recipient);
    const binding = randomToken();
    const record = await enrollments.create({
      tokenHash: invitation.hash,
      bindingHash: hashToken(binding),
      issuer,
      clientId,
      purpose,
    });
    return { invitation, binding, record };
  };
  const session = (identity: IdentityRecord): NewSession => ({
    id: randomUUID(),
    tokenHash: hashToken(randomToken()),
    userId: identity.user_id,
    identityId: identity.id,
    refreshTokenEnc: "synthetic-encrypted-refresh",
    accessExpiresAt: new Date(Date.now() + 60_000),
    expiresAt: new Date(Date.now() + 600_000),
    nativeAuthenticatedAt: identity.provider === "cognito" ? new Date() : null,
    email: identity.email,
  });
  const native = async (
    record: EnrollmentRecord,
    binding: string,
    subject: string = randomUUID(),
    failSession = false,
  ) => {
    if (record.status === "pending") {
      await enrollments.providerCreated(record.id, hashToken(binding), subject);
      await enrollments.confirm(record.id, hashToken(binding), async () => {});
    }
    const tx = randomToken();
    await auth.saveNativeTransaction({
      transaction_hash: hashToken(tx),
      browser_binding_hash: hashToken(binding),
      challenge: "EMAIL_OTP",
      challenge_payload_enc: "synthetic-encrypted-challenge",
      delivery_destination: null,
      purpose: "login",
      bound_user_id: null,
      bound_session_id: null,
      remember_me: false,
      return_to: "/app",
      created_at: new Date(),
      expires_at: new Date(Date.now() + 60_000),
      attempts: 0,
      consumed_at: null,
      onboarding_id: record.id,
    });
    return auth.withLockedNativeTransaction(
      hashToken(tx),
      hashToken(binding),
      async (_row, writer) => {
        const identity = await writer.resolveNativeEnrollmentIdentity!({
          issuer,
          clientId,
          subject,
          email: record.email,
        });
        const value = session(identity);
        if (failSession) value.email = "wrong@example.invalid";
        await writer.finish(value);
        return { identity, session: value };
      },
    );
  };
  const google = (
    record: EnrollmentRecord,
    binding: string,
    subject: string = randomUUID(),
    omitSession = false,
  ) =>
    auth.withEnrolledGoogleIdentity(
      {
        onboardingId: record.id,
        bindingHash: hashToken(binding),
        issuer,
        clientId,
        email: record.email,
        subject,
      },
      async (identity, createSession) => {
        const value = session(identity);
        if (!omitSession) await createSession(value);
        return { identity, session: value };
      },
    );
  return {
    db,
    issuer,
    actor,
    management,
    enrollments,
    auth,
    invite,
    start,
    session,
    native,
    google,
  };
}

describe(
  "real PostgreSQL invitation enrollment",
  { skip: !accessDatabaseConfigured },
  () => {
    test("completed native invitation uses ordinary Google linking without changing account or grants", () =>
      fixture(async (f) => {
        const started = await f.start();
        const native = await f.native(
          started.record,
          started.binding,
          "native:opaque-subject",
        );
        const id = native.identity.user_id;
        const grants = async () =>
          (
            await f.db.query(
              `SELECT jsonb_build_object(
        'profile',(SELECT jsonb_agg(to_jsonb(p)) FROM public.staff_access_profiles p WHERE user_id=$1),
        'brands',(SELECT jsonb_agg(to_jsonb(b)) FROM public.staff_brand_selections b JOIN public.staff_access_profiles p ON p.id=b.profile_id WHERE p.user_id=$1),
        'modules',(SELECT jsonb_agg(to_jsonb(g)) FROM public.staff_module_grants g JOIN public.staff_access_profiles p ON p.id=g.profile_id WHERE p.user_id=$1),
        'dbac',(SELECT jsonb_agg(to_jsonb(d)) FROM public.dbac_access_grants d WHERE user_id=$1)) AS value`,
              [id],
            )
          ).rows[0].value;
        const before = await grants();
        const linked = await f.auth.withApprovedGoogleIdentity(
          { issuer: f.issuer, subject: "google:opaque-subject", email },
          async (identity, createSession) => {
            await createSession(f.session(identity));
            return identity;
          },
        );
        assert.equal(linked.user_id, id);
        assert.deepEqual(await grants(), before);
        const identities = (
          await f.db.query(
            "SELECT provider,subject FROM public.user_auth_identities WHERE user_id=$1 ORDER BY provider",
            [id],
          )
        ).rows;
        assert.deepEqual(identities, [
          { provider: "cognito", subject: native.identity.subject },
          { provider: "google", subject: "google:opaque-subject" },
        ]);
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.cognito_migration_accounts WHERE user_id=$1",
              [id],
            )
          ).rows[0].n,
          0,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.access_invitations WHERE email=$1",
              [email],
            )
          ).rows[0].n,
          1,
        );
        await f.db.query(
          "UPDATE public.users SET is_active=false WHERE id=$1",
          [id],
        );
        await assert.rejects(
          () =>
            f.auth.withApprovedGoogleIdentity(
              { issuer: f.issuer, subject: "google:opaque-subject", email },
              async (identity, createSession) => {
                await createSession(f.session(identity));
              },
            ),
          { code: "ACCOUNT_NOT_APPROVED" },
        );
        assert.deepEqual(await grants(), before);
      }));

    for (const subject of [
      "aaaaaaaa-bbbb-7ccc-1ddd-eeeeeeeeeeee",
      "Cognito:Native_Subject/CaseSensitive-123",
    ])
      test(`native enrollment preserves opaque subject ${subject.includes(":") ? "with punctuation" : "with non-RFC UUID variant"} through MFA finalization`, () =>
        fixture(async (f) => {
          const started = await f.start();
          const completed = await f.native(
            started.record,
            started.binding,
            subject,
          );
          assert.equal(completed.identity.subject, subject);
          const stored = await f.db.query(
            "SELECT provider_subject,status FROM public.access_onboarding_transactions WHERE id=$1",
            [started.record.id],
          );
          assert.equal(stored.rows[0].provider_subject, subject);
          assert.equal(stored.rows[0].status, "consumed");
        }));

    test("new native staff account activates only after verified MFA finalization in the session transaction", () =>
      fixture(async (f) => {
        const started = await f.start();
        const before = await f.db.query(
          "SELECT eligible FROM public.access_signup_admissions WHERE enrollment_id=$1",
          [started.record.id],
        );
        assert.equal(before.rows[0].eligible, true);
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.users WHERE email=$1",
              [email],
            )
          ).rows[0].n,
          0,
        );
        const completed = await f.native(started.record, started.binding);
        const user = (
          await f.db.query("SELECT * FROM public.users WHERE id=$1", [
            completed.identity.user_id,
          ])
        ).rows[0];
        assert.equal(user.role, "viewer");
        assert.equal(user.password_hash, null);
        assert.equal(user.authorization_version, 2);
        assert.equal(user.franchisee_id, null);
        assert.equal(user.auth_policy, "cognito");
        assert.equal(
          (
            await f.db.query(
              "SELECT status,consumed_by FROM public.access_invitations WHERE id=$1",
              [started.invitation.id],
            )
          ).rows[0].status,
          "accepted",
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT access_level FROM public.dbac_access_grants WHERE user_id=$1",
              [user.id],
            )
          ).rows[0].access_level,
          "manage",
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT module_id,action FROM public.staff_module_grants g JOIN public.staff_access_profiles p ON p.id=g.profile_id WHERE p.user_id=$1",
              [user.id],
            )
          ).rows[0].module_id,
          "dunn-hot-cold-analysis",
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT eligible FROM public.access_signup_admissions WHERE enrollment_id=$1",
              [started.record.id],
            )
          ).rows[0].eligible,
          false,
        );
        await assert.rejects(() =>
          f.enrollments.acceptExisting({
            tokenHash: started.invitation.hash,
            sessionHash: completed.session.tokenHash,
            issuer: f.issuer,
          }),
        );
      }));

    test("new Google-first invitee later adds native password with same ID, grants and Google subject", () =>
      fixture(async (f) => {
        const started = await f.start("google_login");
        assert.equal(
          (
            await f.db.query(
              "SELECT eligible FROM public.access_google_admissions WHERE issuer=$1 AND email=$2",
              [f.issuer, email],
            )
          ).rows[0].eligible,
          true,
        );
        const first = await f.google(started.record, started.binding);
        assert.equal(
          await f.enrollments.canCreatePassword(
            Number(first.identity.user_id),
            f.issuer,
          ),
          true,
        );
        const binding = randomToken();
        const linked = await f.enrollments.createNativeLink({
          sessionHash: first.session.tokenHash,
          bindingHash: hashToken(binding),
          issuer: f.issuer,
          clientId,
        });
        assert.equal(
          await f.enrollments.canCreatePassword(
            Number(first.identity.user_id),
            f.issuer,
          ),
          false,
        );
        const second = await f.native(linked, binding);
        assert.equal(second.identity.user_id, first.identity.user_id);
        const identities = await f.db.query(
          "SELECT subject,provider FROM public.user_auth_identities WHERE user_id=$1 ORDER BY provider",
          [first.identity.user_id],
        );
        assert.equal(identities.rowCount, 2);
        assert.ok(
          identities.rows.some(
            (row) =>
              row.subject === first.identity.subject &&
              row.provider === "google",
          ),
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.staff_access_profiles WHERE user_id=$1",
              [first.identity.user_id],
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT access_level FROM public.dbac_access_grants WHERE user_id=$1",
              [first.identity.user_id],
            )
          ).rows[0].access_level,
          "manage",
        );
        await assert.rejects(() =>
          f.enrollments.createNativeLink({
            sessionHash: first.session.tokenHash,
            bindingHash: hashToken(randomToken()),
            issuer: f.issuer,
            clientId,
          }),
        );
      }));

    test("native session failure rolls back user, identity, fence, grants and invite consumption", () =>
      fixture(async (f) => {
        const started = await f.start();
        await assert.rejects(() =>
          f.native(started.record, started.binding, randomUUID(), true),
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.users WHERE email=$1",
              [email],
            )
          ).rows[0].n,
          0,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT status FROM public.access_invitations WHERE id=$1",
              [started.invitation.id],
            )
          ).rows[0].status,
          "pending",
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT status FROM public.access_onboarding_transactions WHERE id=$1",
              [started.record.id],
            )
          ).rows[0].status,
          "verified",
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.access_audit_events WHERE action='enrollment.accept'",
            )
          ).rows[0].n,
          0,
        );
      }));

    test("Google acceptance cannot commit without a matching session", () =>
      fixture(async (f) => {
        const started = await f.start("google_login");
        await assert.rejects(
          () => f.google(started.record, started.binding, randomUUID(), true),
          { code: "AUTH_UNAVAILABLE" },
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.users WHERE email=$1",
              [email],
            )
          ).rows[0].n,
          0,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT status FROM public.access_onboarding_transactions WHERE id=$1",
              [started.record.id],
            )
          ).rows[0].status,
          "pending",
        );
      }));

    test("native provenance is exact: wrong browser, issuer, client, email or subject cannot claim signup", () =>
      fixture(async (f) => {
        const started = await f.start();
        const subject = randomUUID();
        await f.enrollments.providerCreated(
          started.record.id,
          hashToken(started.binding),
          subject,
        );
        await f.enrollments.confirm(
          started.record.id,
          hashToken(started.binding),
          async () => {},
        );
        const verified = { ...started.record, status: "verified" as const };
        await assert.rejects(() => f.native(verified, randomToken(), subject));
        await assert.rejects(() =>
          f.native(verified, started.binding, randomUUID()),
        );
        for (const changes of [
          { issuer: "https://other.invalid" },
          { clientId: "other" },
          { email: "other@example.invalid" },
        ]) {
          await assert.rejects(() =>
            f.auth.withEnrolledGoogleIdentity(
              {
                onboardingId: started.record.id,
                bindingHash: hashToken(started.binding),
                issuer: f.issuer,
                clientId,
                subject,
                email,
                ...changes,
              },
              async () => undefined,
            ),
          );
        }
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.users WHERE email=$1",
              [email],
            )
          ).rows[0].n,
          0,
        );
      }));

    test("revocation or issuer authority change after provider creation prevents membership and session", () =>
      fixture(async (f) => {
        const started = await f.start();
        await f.db.query(
          "UPDATE public.platform_admin_assignments SET is_active=false WHERE user_id=$1",
          [f.actor],
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT eligible FROM public.access_signup_admissions WHERE enrollment_id=$1",
              [started.record.id],
            )
          ).rows[0].eligible,
          false,
        );
        await assert.rejects(() => f.native(started.record, started.binding));
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.users WHERE email=$1",
              [email],
            )
          ).rows[0].n,
          0,
        );
      }));

    test("global disable, historical credentials and duplicate normalized emails are reservations, never new signups", () =>
      fixture(async (f) => {
        const first = await f.start("google_login");
        await f.db.query(
          "INSERT INTO public.users(email,password_hash,is_active,auth_policy) VALUES ($1,'synthetic-old-hash',false,'legacy')",
          [email],
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT eligible FROM public.access_google_admissions WHERE issuer=$1 AND email=$2",
              [f.issuer, email],
            )
          ).rows[0].eligible,
          false,
        );
        await assert.rejects(() => f.google(first.record, first.binding));
        await assert.rejects(() =>
          f.enrollments.inspect(first.invitation.hash),
        );
        await f.db.query(
          "UPDATE public.users SET is_active=true WHERE email=$1",
          [email],
        );
        await f.db.query(
          "INSERT INTO public.users(email,password_hash,is_active) VALUES ($1,'second-synthetic-hash',false)",
          [email.toUpperCase()],
        );
        await assert.rejects(() =>
          f.enrollments.inspect(first.invitation.hash),
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT eligible FROM public.access_google_admissions WHERE issuer=$1 AND email=$2",
              [f.issuer, email],
            )
          ).rows[0].eligible,
          false,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.user_auth_identities",
            )
          ).rows[0].n,
          0,
        );
      }));

    test("historical Google-first users accept another business without changing password, role, grants or subjects", () =>
      fixture(async (f) => {
        const first = await f.start("google_login");
        const completed = await f.google(first.record, first.binding);
        const userId = completed.identity.user_id;
        await f.db.query(
          "UPDATE public.users SET password_hash='unchanged-historical-hash',role='admin' WHERE id=$1",
          [userId],
        );
        await f.db.query(
          "INSERT INTO public.cognito_migration_accounts(user_id,issuer,email,password_hash_fingerprint) VALUES ($1,$2,$3,$4)",
          [userId, f.issuer, email, hashToken("unchanged-historical-hash")],
        );
        assert.equal(
          await f.enrollments.canCreatePassword(Number(userId), f.issuer),
          false,
        );
        const owner = (
          await f.db.query(
            "INSERT INTO public.franchisees(name) VALUES ('Additional business') RETURNING id",
          )
        ).rows[0].id;
        const org = (
          await f.db.query(
            "INSERT INTO public.access_organizations(name,legacy_franchisee_id) VALUES ('Additional business',$1) RETURNING id,revision",
            [owner],
          )
        ).rows[0];
        const invite = (await f.management.mutate(
          { userId: f.actor, contextHeader: "platform" },
          "invitation.create",
          { organizationId: org.id },
          {
            expectedRevision: Number(org.revision),
            reason: "Synthetic second business",
            email,
            role: "viewer",
            storeMode: "selected",
            moduleMode: "selected",
            selectedStoreIds: [],
            selectedModuleIds: [],
          },
        )) as { invitationToken: string };
        await f.enrollments.acceptExisting({
          tokenHash: hashToken(invite.invitationToken),
          sessionHash: completed.session.tokenHash,
          issuer: f.issuer,
        });
        const user = (
          await f.db.query(
            "SELECT password_hash,role FROM public.users WHERE id=$1",
            [userId],
          )
        ).rows[0];
        assert.deepEqual(user, {
          password_hash: "unchanged-historical-hash",
          role: "admin",
        });
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.organization_memberships WHERE user_id=$1 AND organization_id=$2",
              [userId, org.id],
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT subject FROM public.user_auth_identities WHERE user_id=$1",
              [userId],
            )
          ).rows[0].subject,
          completed.identity.subject,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT native_completed_at FROM public.cognito_migration_accounts WHERE user_id=$1",
              [userId],
            )
          ).rows[0].native_completed_at,
          null,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT access_level FROM public.dbac_access_grants WHERE user_id=$1",
              [userId],
            )
          ).rows[0].access_level,
          "manage",
        );
        await assert.rejects(() =>
          f.enrollments.createNativeLink({
            sessionHash: completed.session.tokenHash,
            bindingHash: hashToken(randomToken()),
            issuer: f.issuer,
            clientId,
          }),
        );
      }));

    test("simultaneous Google/native acceptance has one winner and never leaves partial grants or two accounts", () =>
      fixture(async (f) => {
        const started = await f.start();
        const otherBinding = randomToken();
        const google = await f.enrollments.create({
          tokenHash: started.invitation.hash,
          bindingHash: hashToken(otherBinding),
          issuer: f.issuer,
          clientId,
          purpose: "google_login",
        });
        const results = await Promise.allSettled([
          f.native(started.record, started.binding),
          f.google(google, otherBinding),
        ]);
        assert.equal(
          results.filter((result) => result.status === "fulfilled").length,
          1,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.users WHERE email=$1",
              [email],
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.auth_sessions",
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.staff_access_profiles",
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.access_audit_events WHERE action='invitation.accept'",
            )
          ).rows[0].n,
          1,
        );
      }));

    test("staff invite cannot overwrite a concurrent profile or DBAC grant", () =>
      fixture(async (f) => {
        const started = await f.start();
        const userId = (
          await f.db.query(
            "INSERT INTO public.users(email,password_hash,auth_policy) VALUES ($1,NULL,'cognito') RETURNING id",
            [email],
          )
        ).rows[0].id;
        await f.db.query(
          "INSERT INTO public.authorization_rollout_state(user_id,state) VALUES ($1,'v2_enforced')",
          [userId],
        );
        await f.db.query(
          "INSERT INTO public.dbac_access_grants(user_id,access_level) VALUES ($1,'read')",
          [userId],
        );
        await assert.rejects(() => f.native(started.record, started.binding), {
          code: "IDENTITY_CONFLICT",
        });
        assert.equal(
          (
            await f.db.query(
              "SELECT access_level FROM public.dbac_access_grants WHERE user_id=$1",
              [userId],
            )
          ).rows[0].access_level,
          "read",
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.user_auth_identities WHERE user_id=$1",
              [userId],
            )
          ).rows[0].n,
          0,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT status FROM public.access_invitations WHERE id=$1",
              [started.invitation.id],
            )
          ).rows[0].status,
          "pending",
        );
      }));

    test("confirmation failures commit bounded attempts without creating identities, users or sessions", () =>
      fixture(async (f) => {
        const started = await f.start();
        await f.enrollments.providerCreated(
          started.record.id,
          hashToken(started.binding),
          randomUUID(),
        );
        const { AuthError } = await import("../auth/cognito/errors");
        for (let i = 0; i < 5; i++)
          await assert.rejects(
            () =>
              f.enrollments.confirm(
                started.record.id,
                hashToken(started.binding),
                async () => {
                  throw new AuthError("INVALID_CODE", 400);
                },
              ),
            { code: "INVALID_CODE" },
          );
        const row = (
          await f.db.query(
            "SELECT status,attempts FROM public.access_onboarding_transactions WHERE id=$1",
            [started.record.id],
          )
        ).rows[0];
        assert.deepEqual(row, {
          status: "reconciliation_required",
          attempts: 5,
        });
        await assert.rejects(() =>
          f.enrollments.confirm(
            started.record.id,
            hashToken(started.binding),
            async () => {
              assert.fail("should not contact provider");
            },
          ),
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.users WHERE email=$1",
              [email],
            )
          ).rows[0].n,
          0,
        );
      }));

    test("same-browser native reservation and confirmed state resume without a second provider call; other browser/pool/client denied", () =>
      fixture(async (f) => {
        const started = await f.start();
        const input = {
          id: randomUUID(),
          tokenHash: started.invitation.hash,
          bindingHash: hashToken(started.binding),
          issuer: f.issuer,
          clientId,
          purpose: "native_signup" as const,
        };
        assert.equal((await f.enrollments.create(input)).id, started.record.id);
        await assert.rejects(
          () =>
            f.enrollments.create({
              ...input,
              bindingHash: hashToken(randomToken()),
            }),
          { code: "ENROLLMENT_RECONCILIATION_REQUIRED" },
        );
        const stateInput = {
          id: started.record.id,
          bindingHash: input.bindingHash,
          issuer: f.issuer,
          clientId,
        };
        for (const changed of [
          { bindingHash: hashToken(randomToken()) },
          { issuer: "https://other.invalid" },
          { clientId: "other" },
        ]) {
          await assert.rejects(
            () => f.enrollments.state({ ...stateInput, ...changed }),
            { code: "INVALID_TRANSACTION" },
          );
        }
        await f.enrollments.providerCreated(
          started.record.id,
          input.bindingHash,
          randomUUID(),
        );
        let calls = 0;
        await f.enrollments.confirm(
          started.record.id,
          input.bindingHash,
          async () => {
            calls++;
          },
        );
        await f.enrollments.confirm(
          started.record.id,
          input.bindingHash,
          async () => {
            calls++;
          },
        );
        assert.equal(calls, 1);
        assert.equal(
          (await f.enrollments.state(stateInput)).status,
          "verified",
        );
        assert.equal((await f.enrollments.create(input)).status, "verified");
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.users WHERE email=$1",
              [email],
            )
          ).rows[0].n,
          0,
        );
        await f.db.query(
          "UPDATE public.platform_admin_assignments SET is_active=false WHERE user_id=$1",
          [f.actor],
        );
        await assert.rejects(() => f.enrollments.state(stateInput));
      }));

    test("completed state requires the bound browser plus a fresh active session for the exact accepted user", () =>
      fixture(async (f) => {
        const started = await f.start("google_login");
        const accepted = await f.google(started.record, started.binding);
        const input = {
          id: started.record.id,
          bindingHash: hashToken(started.binding),
          issuer: f.issuer,
          clientId,
          sessionHash: accepted.session.tokenHash,
        };
        assert.equal((await f.enrollments.state(input)).status, "consumed");
        await assert.rejects(
          () => f.enrollments.state({ ...input, sessionHash: undefined }),
          { code: "REAUTH_REQUIRED" },
        );
        await assert.rejects(
          () =>
            f.enrollments.state({
              ...input,
              sessionHash: hashToken(randomToken()),
            }),
          { code: "REAUTH_REQUIRED" },
        );
        await assert.rejects(
          () =>
            f.enrollments.state({
              ...input,
              bindingHash: hashToken(randomToken()),
            }),
          { code: "INVALID_TRANSACTION" },
        );
        await f.db.query(
          "UPDATE public.users SET is_active=false WHERE id=$1",
          [accepted.identity.user_id],
        );
        await assert.rejects(() => f.enrollments.state(input), {
          code: "REAUTH_REQUIRED",
        });
      }));

    test("ambiguous confirmation persists reconciliation and cannot automatically create another profile", () =>
      fixture(async (f) => {
        const started = await f.start();
        await f.enrollments.providerCreated(
          started.record.id,
          hashToken(started.binding),
          randomUUID(),
        );
        await assert.rejects(
          () =>
            f.enrollments.confirm(
              started.record.id,
              hashToken(started.binding),
              async () => {
                throw new Error("synthetic lost provider response");
              },
            ),
          { code: "ENROLLMENT_RECONCILIATION_REQUIRED" },
        );
        const state = await f.enrollments.state({
          id: started.record.id,
          bindingHash: hashToken(started.binding),
          issuer: f.issuer,
          clientId,
        });
        assert.equal(state.status, "reconciliation_required");
        await assert.rejects(
          () =>
            f.enrollments.create({
              tokenHash: started.invitation.hash,
              bindingHash: hashToken(started.binding),
              issuer: f.issuer,
              clientId,
              purpose: "native_signup",
            }),
          { code: "ENROLLMENT_RECONCILIATION_REQUIRED" },
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.access_onboarding_transactions",
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (
            await f.db.query(
              "SELECT count(*)::int AS n FROM public.user_auth_identities",
            )
          ).rows[0].n,
          0,
        );
      }));

    test("read-only admission role can inspect projections but cannot read users, hashes or mutate enrollment", () =>
      fixture(async (f) => {
        const started = await f.start();
        const role = `access_admission_${randomUUID().replaceAll("-", "")}`;
        const client = await f.db.connect();
        try {
          await client.query("BEGIN");
          await client.query(`CREATE ROLE ${role} NOLOGIN`);
          await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
          await client.query(
            `GRANT SELECT ON public.access_signup_admissions,public.access_google_admissions TO ${role}`,
          );
          await client.query(`SET LOCAL ROLE ${role}`);
          assert.equal(
            (
              await client.query(
                "SELECT eligible FROM public.access_signup_admissions WHERE enrollment_id=$1",
                [started.record.id],
              )
            ).rows[0].eligible,
            true,
          );
          const permissions = (
            await client.query(
              "SELECT has_table_privilege(current_user,'public.users','SELECT') AS users_read, has_table_privilege(current_user,'public.access_onboarding_transactions','UPDATE') AS can_write",
            )
          ).rows[0];
          assert.deepEqual(permissions, {
            users_read: false,
            can_write: false,
          });
          await assert.rejects(
            () => client.query("SELECT password_hash FROM public.users"),
            { code: "42501" },
          );
        } finally {
          await client.query("ROLLBACK");
          client.release();
        }
      }));
  },
);
