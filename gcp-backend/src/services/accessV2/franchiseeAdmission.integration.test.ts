import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type { Pool } from "pg";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";
import { AccessManagementService } from "./management.service";
import { EnrollmentRepository } from "./enrollment.repo";

requireAccessDatabaseWhenConfigured();
const hash = () => randomBytes(32).toString("hex");
const issuer =
  "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_Synthetic";
const clientId = "synthetic-client";

describe(
  "Franchisee signup admission follows current source ownership",
  { skip: !accessDatabaseConfigured, concurrency: false },
  () => {
    let db: Pool;
    let isolated: Awaited<ReturnType<typeof createIsolatedAccessTestDatabase>>;
    before(async () => {
      isolated = await createIsolatedAccessTestDatabase("fran_admission");
      db = createAccessTestPool(isolated.databaseUrl);
      // Explicitly exercise the additive upgrade; this remains safe when the
      // common test bootstrap includes it because CREATE OR REPLACE is idempotent.
      await db.query(
        await readFile(
          path.resolve(
            __dirname,
            "../../migrations/0078_brand_module_availability.sql",
          ),
          "utf8",
        ),
      );
    });
    after(async () => {
      await db?.end();
      await isolated?.cleanup();
    });

    async function actor() {
      const id = Number(
        (
          await db.query(
            "INSERT INTO users(email,role) VALUES($1,'viewer') RETURNING id",
            [`actor-${randomUUID()}@example.invalid`],
          )
        ).rows[0].id,
      );
      await db.query(
        "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [id],
      );
      return id;
    }
    async function addStore(franchisee: number) {
      return Number(
        (
          await db.query(
            "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES($1,'rusty_taco','Synthetic store',$2) RETURNING id",
            [randomUUID(), franchisee],
          )
        ).rows[0].id,
      );
    }
    async function fixture() {
      const platform = await actor();
      await db.query(
        "INSERT INTO platform_admin_assignments(user_id,is_active) VALUES($1,true)",
        [platform],
      );
      const franchisee = Number(
        (
          await db.query(
            "INSERT INTO franchisees(name) VALUES($1) RETURNING id",
            [`Franchisee ${randomUUID()}`],
          )
        ).rows[0].id,
      );
      const organization = (
        await db.query(
          "INSERT INTO access_organizations(name,legacy_franchisee_id) VALUES($1,$2) RETURNING id",
          [`Franchisee ${franchisee}`, franchisee],
        )
      ).rows[0].id as string;
      await db.query(
        "INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES('rusty_taco','daily-sales',true) ON CONFLICT(brand_key,module_id) DO UPDATE SET enabled=true",
      );
      return {
        platform,
        franchisee,
        organization,
        store: await addStore(franchisee),
      };
    }
    type Fixture = Awaited<ReturnType<typeof fixture>>;

    // SQL-level proposals let the negative cases represent stale or invalid
    // records independently of application creation checks.
    async function invite(
      f: Fixture,
      options: {
        storeIds?: number[];
        allStores?: boolean;
        actorId?: number;
        targetRole?: "owner" | "admin" | "viewer";
        organizationActor?: boolean;
      } = {},
    ) {
      const actorId = options.actorId ?? f.platform;
      const targetRole = options.targetRole ?? "viewer";
      const allStores = options.allStores || targetRole !== "viewer";
      const id = (
        await db.query(
          `INSERT INTO access_invitations(organization_id,email,token_hash,issuer_user_id,issuer_context_kind,
            issuer_organization_id,issuer_revision,target_role,store_mode,module_mode,expires_at)
           VALUES($1,$2,$3,$4,$5,$6,1,$7,$8,$9,clock_timestamp()+interval '1 hour') RETURNING id,email`,
          [
            f.organization,
            `recipient-${randomUUID()}@example.invalid`,
            hash(),
            actorId,
            options.organizationActor ? "organization" : "platform",
            options.organizationActor ? f.organization : null,
            targetRole,
            allStores ? "all_eligible" : "selected",
            targetRole !== "viewer" ? "all_approved" : "selected",
          ],
        )
      ).rows[0] as { id: string; email: string };
      if (targetRole === "viewer")
        await db.query(
          "INSERT INTO invitation_module_selections(invitation_id,module_id) VALUES($1,'daily-sales')",
          [id.id],
        );
      for (const store of options.storeIds ?? (allStores ? [] : [f.store]))
        await db.query(
          "INSERT INTO invitation_store_selections(invitation_id,store_id) VALUES($1,$2)",
          [id.id, store],
        );
      return id;
    }
    async function admitted(invitation: { id: string }) {
      return (
        (
          await db.query(
            "SELECT id FROM access_pending_invitation_admissions WHERE id=$1",
            [invitation.id],
          )
        ).rowCount === 1
      );
    }
    async function enrollment(invitation: { id: string; email: string }) {
      return (
        await db.query(
          `INSERT INTO access_onboarding_transactions(invitation_id,email,browser_binding_hash,issuer,client_id,purpose,provider,expires_at)
           VALUES($1,$2,$3,$4,$5,'native_signup','cognito',clock_timestamp()+interval '10 minutes') RETURNING id`,
          [invitation.id, invitation.email, hash(), issuer, clientId],
        )
      ).rows[0].id as string;
    }
    async function signupEligible(id: string) {
      return (
        await db.query(
          "SELECT eligible FROM access_signup_admissions WHERE enrollment_id=$1",
          [id],
        )
      ).rows[0].eligible as boolean;
    }

    test("a real selected-store invitation and native enrollment need no ownership ledger", async () => {
      const f = await fixture();
      const organization = (
        await db.query(
          "SELECT revision FROM access_organizations WHERE id=$1",
          [f.organization],
        )
      ).rows[0];
      const result = (await new AccessManagementService(db).mutate(
        { userId: f.platform, contextHeader: "platform" },
        "invitation.create",
        { organizationId: f.organization },
        {
          expectedRevision: Number(organization.revision),
          reason: "Synthetic pointer-only invitation regression",
          email: `recipient-${randomUUID()}@example.invalid`,
          role: "viewer",
          storeMode: "selected",
          moduleMode: "selected",
          selectedStoreIds: [f.store],
          selectedModuleIds: ["daily-sales"],
        },
      )) as { invitation: { id: string }; invitationToken: string };
      const crypto = await import("node:crypto");
      const record = await new EnrollmentRepository(db).create({
        tokenHash: crypto
          .createHash("sha256")
          .update(result.invitationToken)
          .digest("hex"),
        bindingHash: hash(),
        issuer,
        clientId,
        purpose: "native_signup",
      });
      assert.equal(await admitted(result.invitation), true);
      assert.equal(await signupEligible(record.id), true);
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM store_ownership_periods WHERE store_id=$1",
              [f.store],
            )
          ).rows[0].count,
        ),
        0,
      );
      assert.equal(
        Number(
          (
            await db.query("SELECT count(*) FROM users WHERE email=$1", [
              record.email,
            ])
          ).rows[0].count,
        ),
        0,
      );
    });

    test("future current stores are eligible without extending a selected invitation", async () => {
      const f = await fixture();
      const selected = await invite(f);
      const allStores = await invite(f, { allStores: true });
      const added = await addStore(f.franchisee);
      const newSelection = await invite(f, { storeIds: [added] });
      for (const invitation of [selected, allStores, newSelection])
        assert.equal(await admitted(invitation), true);
      const selections = await db.query(
        "SELECT store_id FROM invitation_store_selections WHERE invitation_id=$1 ORDER BY store_id",
        [selected.id],
      );
      assert.deepEqual(
        selections.rows.map((row) => Number(row.store_id)),
        [f.store],
      );
    });

    test("transfer removes selected admission until bounded former ownership is confirmed", async () => {
      const f = await fixture();
      const other = await fixture();
      const invitation = await invite(f);
      const native = await enrollment(invitation);
      assert.equal(await signupEligible(native), true);
      await db.query("UPDATE stores SET owner_franchisee_id=$2 WHERE id=$1", [
        f.store,
        other.franchisee,
      ]);
      assert.equal(await signupEligible(native), false);
      const period = (
        await db.query(
          "INSERT INTO store_ownership_periods(store_id,organization_id,end_business_date,is_current,evidence) VALUES($1,$2,'2026-01-01',false,'Synthetic unknown acquisition') RETURNING id",
          [f.store, f.organization],
        )
      ).rows[0].id;
      assert.equal(await signupEligible(native), false);
      await db.query(
        "UPDATE store_ownership_periods SET start_business_date='2025-01-01' WHERE id=$1",
        [period],
      );
      assert.equal(await signupEligible(native), true);
    });

    test("another franchisee's store cannot pass admission", async () => {
      const f = await fixture();
      const other = await fixture();
      const invitation = await invite(f, { storeIds: [f.store, other.store] });
      assert.equal(await admitted(invitation), false);
      assert.equal(await signupEligible(await enrollment(invitation)), false);
    });

    test("source suspension, profile suspension and removed module approval deny admission", async () => {
      const f = await fixture();
      const invitation = await invite(f);
      assert.equal(await admitted(invitation), true);
      await db.query("UPDATE franchisees SET is_active=false WHERE id=$1", [
        f.franchisee,
      ]);
      assert.equal(await admitted(invitation), false);
      await db.query("UPDATE franchisees SET is_active=true WHERE id=$1", [
        f.franchisee,
      ]);
      await db.query(
        "UPDATE access_organizations SET is_active=false WHERE id=$1",
        [f.organization],
      );
      assert.equal(await admitted(invitation), false);
      await db.query(
        "UPDATE access_organizations SET is_active=true WHERE id=$1",
        [f.organization],
      );
      await db.query(
        "UPDATE public.brand_module_approvals SET enabled=false WHERE brand_key='rusty_taco' AND module_id='daily-sales'",
      );
      assert.equal(await admitted(invitation), false);
    });

    test("franchisee issuers keep their exact role limits and revision fence", async () => {
      for (const role of ["owner", "admin", "viewer"] as const) {
        const f = await fixture();
        const person = await actor();
        const membership = (
          await db.query(
            "INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,$3,'all_eligible','all_approved') RETURNING id",
            [person, f.organization, role],
          )
        ).rows[0].id;
        const viewer = await invite(f, {
          actorId: person,
          organizationActor: true,
        });
        const admin = await invite(f, {
          actorId: person,
          organizationActor: true,
          targetRole: "admin",
        });
        assert.equal(await admitted(viewer), role !== "viewer");
        assert.equal(await admitted(admin), role === "owner");
        await db.query(
          "UPDATE organization_memberships SET status='suspended' WHERE id=$1",
          [membership],
        );
        assert.equal(await admitted(viewer), false);
        await db.query(
          "UPDATE organization_memberships SET status='active' WHERE id=$1",
          [membership],
        );
        // Restoring the role does not revive an invitation bound to revision 1.
        assert.equal(await admitted(viewer), false);
      }
    });

    test("platform revision, global activity, rollout block and revocation stay enforced", async () => {
      for (const mutation of [
        "UPDATE platform_admin_assignments SET is_active=false WHERE user_id=$1",
        "UPDATE users SET is_active=false WHERE id=$1",
        "UPDATE authorization_rollout_state SET state='blocked' WHERE user_id=$1",
      ]) {
        const f = await fixture();
        const invitation = await invite(f);
        assert.equal(await admitted(invitation), true);
        await db.query(mutation, [f.platform]);
        assert.equal(await admitted(invitation), false);
      }
      const f = await fixture();
      const invitation = await invite(f);
      await db.query(
        "UPDATE access_invitations SET status='revoked' WHERE id=$1",
        [invitation.id],
      );
      assert.equal(await admitted(invitation), false);
    });

    test("staff signup remains independent of a franchisee or ownership ledger", async () => {
      const f = await fixture();
      const result = (await new AccessManagementService(db).mutate(
        { userId: f.platform, contextHeader: "platform" },
        "invitation.staff.create",
        {},
        {
          expectedRevision: 0,
          reason: "Synthetic staff admission regression",
          email: `staff-${randomUUID()}@example.invalid`,
          profileKind: "corporate_viewer",
          brandMode: "all",
          brandKeys: [],
          moduleGrants: [{ moduleId: "daily-sales", action: "read" }],
          dbacAccess: null,
        },
      )) as { invitation: { id: string; email: string } };
      assert.equal(await admitted(result.invitation), true);
      assert.equal(
        await signupEligible(await enrollment(result.invitation)),
        true,
      );
    });
  },
);
