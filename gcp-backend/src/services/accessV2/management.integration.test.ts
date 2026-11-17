import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { describe, test } from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import type { Pool } from "pg";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { accessManagementRoutes } from "../../routes/access.routes";
import { legacyCredentialsAllowed } from "../auth/authHttp";
import {
  AccessManagementService,
  lockAccessManagement,
  requireInvitationIssuerWithClient,
  validateMembershipScopeWithClient,
  type ManagementActor,
} from "./management.service";
import { AccessRepository } from "./repository";
import { resolveAccessContext } from "./policy";
import { resolveStoreScope } from "./scope";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();
const reason = "Synthetic permission test";
const proposal = (role: "owner" | "admin" | "viewer" = "viewer") => ({
  role,
  storeMode: role === "viewer" ? "selected" : "all_eligible",
  moduleMode: role === "viewer" ? "selected" : "all_approved",
  selectedStoreIds: [] as number[],
  selectedModuleIds: [] as string[],
});
async function seed(db: Pool) {
  const users = (
    await db.query(`INSERT INTO public.users(email,password_hash,role)
    VALUES('platform@example.invalid',NULL,'viewer'),('owner@example.invalid',NULL,'viewer'),
      ('admin@example.invalid',NULL,'viewer'),('viewer@example.invalid',NULL,'viewer'),
      ('target@example.invalid',NULL,'viewer'),('other@example.invalid',NULL,'viewer') RETURNING id`)
  ).rows.map((row) => Number(row.id));
  for (const userId of users)
    await db.query(
      "INSERT INTO public.authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
      [userId],
    );
  await db.query(
    "INSERT INTO public.platform_admin_assignments(user_id,is_active) VALUES($1,true)",
    [users[0]],
  );
  const owners = (
    await db.query(
      "INSERT INTO public.franchisees(name) VALUES('Synthetic A'),('Synthetic B') RETURNING id",
    )
  ).rows;
  const orgs = (
    await db.query(
      "INSERT INTO public.access_organizations(name,legacy_franchisee_id) VALUES('A',$1),('B',$2) RETURNING id",
      [owners[0].id, owners[1].id],
    )
  ).rows;
  const orgA = String(orgs[0].id),
    orgB = String(orgs[1].id);
  const stores = (
    await db.query(
      `INSERT INTO public.stores(store_key,brand_key,display_name,owner_franchisee_id)
    VALUES('001','rusty_taco','A',$1),('002','rusty_taco','B',$2) RETURNING id`,
      [owners[0].id, owners[1].id],
    )
  ).rows;
  const storeA = Number(stores[0].id),
    storeB = Number(stores[1].id);
  await db.query(
    `INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence)
    VALUES($1,$2,'2025-01-01',true,'synthetic'),($3,$4,'2025-01-01',true,'synthetic')`,
    [storeA, orgA, storeB, orgB],
  );
  await db.query(
    "INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES('rusty_taco','daily-sales',true)",
  );
  const members = (
    await db.query(
      `INSERT INTO public.organization_memberships(user_id,organization_id,role,store_mode,module_mode)
    VALUES($1,$2,'owner','all_eligible','all_approved'),($3,$2,'admin','all_eligible','all_approved'),
      ($4,$2,'viewer','selected','selected'),($5,$6,'owner','all_eligible','all_approved') RETURNING id`,
      [users[1], orgA, users[2], users[3], users[5], orgB],
    )
  ).rows;
  await db.query(
    "INSERT INTO public.membership_store_selections VALUES($1,$2)",
    [members[2].id, storeA],
  );
  await db.query(
    "INSERT INTO public.membership_module_selections VALUES($1,'daily-sales')",
    [members[2].id],
  );
  const actor = (userId: number, organizationId: string): ManagementActor => ({
    userId,
    contextHeader: `organization:${organizationId}`,
  });
  return {
    orgA,
    orgB,
    storeA,
    storeB,
    targetUserId: users[4],
    viewerUserId: users[3],
    adminUserId: users[2],
    adminMembershipId: String(members[1].id),
    viewerMembershipId: String(members[2].id),
    platform: {
      userId: users[0],
      contextHeader: "platform",
    } as ManagementActor,
    owner: actor(users[1], orgA),
    admin: actor(users[2], orgA),
    viewer: actor(users[3], orgA),
    other: actor(users[5], orgB),
  };
}
type Fixture = Awaited<ReturnType<typeof seed>>;
async function fixture(
  run: (
    db: Pool,
    service: AccessManagementService,
    f: Fixture,
  ) => Promise<void>,
) {
  const isolated = await createIsolatedAccessTestDatabase("management");
  const db = createAccessTestPool(isolated.databaseUrl);
  const connectionEnds: Promise<void>[] = [];
  const idleErrors: Error[] = [];
  db.on("connect", (client) => {
    connectionEnds.push(
      new Promise<void>((resolve) => client.once("end", resolve)),
    );
  });
  db.on("error", (error) => idleErrors.push(error));
  try {
    await run(db, new AccessManagementService(db), await seed(db));
  } finally {
    await db.end();
    await Promise.all(connectionEnds);
    await isolated.cleanup();
    assert.deepEqual(idleErrors, []);
  }
}
async function orgRevision(db: Pool, id: string): Promise<number> {
  return Number(
    (
      await db.query(
        "SELECT revision FROM public.access_organizations WHERE id=$1",
        [id],
      )
    ).rows[0].revision,
  );
}
async function memberRevision(db: Pool, id: string): Promise<number> {
  return Number(
    (
      await db.query(
        "SELECT revision FROM public.organization_memberships WHERE id=$1",
        [id],
      )
    ).rows[0].revision,
  );
}
function forbidden(work: Promise<unknown>) {
  return assert.rejects(work, { status: 403 });
}

describe(
  "Access management real PostgreSQL authority, races and atomicity",
  { skip: !accessDatabaseConfigured, concurrency: false },
  () => {
    test("owners/admins cannot activate known outsiders without acceptance but may propose their allowed invitation roles", async () => {
      await fixture(async (db, service, f) => {
        for (const [actor, role] of [
          [f.owner, "admin"],
          [f.owner, "viewer"],
          [f.admin, "viewer"],
        ] as const) {
          await forbidden(
            service.mutate(
              actor,
              "membership.create",
              { organizationId: f.orgA },
              {
                ...proposal(role),
                ...(role === "viewer"
                  ? {
                      selectedStoreIds: [f.storeA],
                      selectedModuleIds: ["daily-sales"],
                    }
                  : {}),
                userId: f.targetUserId,
                expectedRevision: await orgRevision(db, f.orgA),
                reason,
              },
            ),
          );
        }
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM organization_memberships WHERE user_id=$1",
              [f.targetUserId],
            )
          ).rows[0].n,
          0,
        );
        assert.equal(
          (await db.query("SELECT count(*)::int AS n FROM access_audit_events"))
            .rows[0].n,
          0,
        );
        for (const [actor, role, email] of [
          [f.owner, "admin", "target@example.invalid"],
          [f.admin, "viewer", "new-viewer@example.invalid"],
        ] as const) {
          const result = (await service.mutate(
            actor,
            "invitation.create",
            { organizationId: f.orgA },
            {
              ...proposal(role),
              email,
              expectedRevision: await orgRevision(db, f.orgA),
              reason,
            },
          )) as { invitation: { target_role: string; status: string } };
          assert.equal(result.invitation.target_role, role);
          assert.equal(result.invitation.status, "pending");
        }
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM organization_memberships WHERE user_id=$1",
              [f.targetUserId],
            )
          ).rows[0].n,
          0,
        );
      });
    });

    test("account management resolves the target business and never merges owner and viewer roles", async () => {
      await fixture(async (db, service, f) => {
        await db.query(
          "INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,'viewer','selected','selected')",
          [f.owner.userId, f.orgB],
        );
        const actor = { userId: f.owner.userId, contextHeader: undefined };
        const team = (await service.team(actor, f.orgA)) as {
          organization: { id: string };
        };
        assert.equal(team.organization.id, f.orgA);
        await assert.rejects(service.team(actor, f.orgB));
        const invitation = {
          ...proposal(),
          email: "account-invite@example.invalid",
          selectedStoreIds: [f.storeA],
          selectedModuleIds: ["daily-sales"],
          expectedRevision: await orgRevision(db, f.orgA),
          reason,
        };
        const created = (await service.mutate(
          actor,
          "invitation.create",
          { organizationId: f.orgA },
          invitation,
        )) as { invitation: { id: string; revision: number } };
        await assert.rejects(
          service.mutate(
            actor,
            "invitation.create",
            { organizationId: f.orgB },
            {
              ...invitation,
              selectedStoreIds: [f.storeB],
              expectedRevision: await orgRevision(db, f.orgB),
            },
          ),
        );
        await service.mutate(
          actor,
          "invitation.revoke",
          { invitationId: created.invitation.id },
          { expectedRevision: created.invitation.revision, reason },
        );
        assert.equal(
          (
            await db.query(
              "SELECT status FROM access_invitations WHERE id=$1",
              [created.invitation.id],
            )
          ).rows[0].status,
          "revoked",
        );
        await assert.rejects(service.overview(actor));
        const overview = (await service.overview({
          ...f.platform,
          contextHeader: "account",
        })) as { users: unknown[] };
        assert(overview.users.length > 0);
      });
    });

    test("platform people overview preserves every membership and safe invitation scope with current franchisee names", async () => {
      await fixture(async (db, service, f) => {
        await db.query(
          "INSERT INTO public.organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,'admin','all_eligible','all_approved')",
          [f.viewerUserId, f.orgB],
        );
        await service.mutate(
          f.platform,
          "staff.set",
          { userId: String(f.viewerUserId) },
          {
            expectedRevision: 0,
            reason,
            profileKind: "corporate_viewer",
            brandMode: "selected",
            brandKeys: ["rusty_taco"],
            moduleGrants: [{ moduleId: "daily-sales", action: "read" }],
            isActive: true,
          },
        );
        await db.query(
          "UPDATE public.franchisees SET name='Current franchisee name' WHERE id=(SELECT legacy_franchisee_id FROM public.access_organizations WHERE id=$1)",
          [f.orgA],
        );
        const franchiseeId = (
          await db.query(
            "SELECT legacy_franchisee_id FROM public.access_organizations WHERE id=$1",
            [f.orgA],
          )
        ).rows[0].legacy_franchisee_id;
        const organizationInvite = (await service.mutate(
          f.admin,
          "invitation.create",
          { organizationId: f.orgA },
          {
            ...proposal(),
            email: "invited-viewer@example.invalid",
            selectedStoreIds: [f.storeA],
            selectedModuleIds: ["daily-sales"],
            expectedRevision: await orgRevision(db, f.orgA),
            reason,
          },
        )) as { invitation: { id: string }; invitationToken: string };
        const staffInvite = (await service.mutate(
          f.platform,
          "invitation.staff.create",
          {},
          {
            expectedRevision: 0,
            reason,
            email: "invited-staff@example.invalid",
            profileKind: "corporate_viewer",
            brandMode: "selected",
            brandKeys: ["dunn_brothers"],
            moduleGrants: [{ moduleId: "daily-sales", action: "read" }],
            dbacAccess: "read",
          },
        )) as { invitation: { id: string }; invitationToken: string };
        const overview = (await service.overview(f.platform)) as {
          memberships: Record<string, unknown>[];
          organizations: { id: string; name: string }[];
          staffProfiles: { user_id: string }[];
          invitations: Record<string, unknown>[];
        };
        const memberships = overview.memberships.filter(
          (membership) => Number(membership.user_id) === f.viewerUserId,
        );
        assert.equal(memberships.length, 2);
        assert.deepEqual(
          memberships.find(
            (membership) => membership.organization_id === f.orgA,
          ),
          {
            id: f.viewerMembershipId,
            user_id: String(f.viewerUserId),
            organization_id: f.orgA,
            role: "viewer",
            status: "active",
            store_mode: "selected",
            module_mode: "selected",
            revision: String(await memberRevision(db, f.viewerMembershipId)),
            email: "viewer@example.invalid",
            account_active: true,
            organization_name: "Current franchisee name",
            franchisee_id: franchiseeId,
            organization_active: true,
            franchisee_active: true,
            selected_store_ids: [f.storeA],
            selected_module_ids: ["daily-sales"],
          },
        );
        const otherMembership = memberships.find(
          (membership) => membership.organization_id === f.orgB,
        )!;
        assert.equal(otherMembership.role, "admin");
        assert.equal(otherMembership.store_mode, "all_eligible");
        assert.equal(otherMembership.module_mode, "all_approved");
        assert.deepEqual(otherMembership.selected_store_ids, []);
        assert.deepEqual(otherMembership.selected_module_ids, []);
        assert.ok(
          overview.staffProfiles.some(
            (profile) => Number(profile.user_id) === f.viewerUserId,
          ),
        );
        assert.equal(
          overview.organizations.find((org) => org.id === f.orgA)?.name,
          "Current franchisee name",
        );
        const invitation = overview.invitations.find(
          (entry) => entry.id === organizationInvite.invitation.id,
        )!;
        assert.equal(invitation.organization_id, f.orgA);
        assert.equal(invitation.organization_name, "Current franchisee name");
        assert.equal(invitation.franchisee_id, franchiseeId);
        assert.equal(invitation.target_kind, "organization");
        assert.equal(invitation.target_role, "viewer");
        assert.equal(invitation.store_mode, "selected");
        assert.equal(invitation.module_mode, "selected");
        assert.deepEqual(invitation.selected_store_ids, [f.storeA]);
        assert.deepEqual(invitation.selected_module_ids, ["daily-sales"]);
        assert.equal(invitation.staff_profile_kind, null);
        const staffInvitation = overview.invitations.find(
          (entry) => entry.id === staffInvite.invitation.id,
        )!;
        assert.equal(staffInvitation.target_kind, "staff");
        assert.equal(staffInvitation.target_role, null);
        assert.equal(staffInvitation.organization_id, null);
        assert.equal(staffInvitation.organization_name, null);
        assert.equal(staffInvitation.franchisee_id, null);
        assert.equal(staffInvitation.staff_profile_kind, "corporate_viewer");
        assert.equal(staffInvitation.staff_brand_mode, "selected");
        assert.deepEqual(staffInvitation.staff_brand_keys, ["dunn_brothers"]);
        assert.deepEqual(staffInvitation.staff_module_grants, [
          { moduleId: "daily-sales", action: "read" },
        ]);
        assert.equal(staffInvitation.staff_dbac_access, "read");
        const team = (await service.team(f.admin, f.orgA)) as {
          members: { organization_id: string }[];
          invitations: Record<string, unknown>[];
        };
        assert.deepEqual(team.invitations, [invitation]);
        assert.ok(
          team.members.every((member) => member.organization_id === f.orgA),
        );
        for (const response of [overview, team]) {
          const serialized = JSON.stringify(response);
          assert.equal(serialized.includes("password_hash"), false);
          assert.equal(serialized.includes("token_hash"), false);
          for (const created of [organizationInvite, staffInvite]) {
            assert.equal(serialized.includes(created.invitationToken), false);
            assert.equal(
              serialized.includes(
                createHash("sha256")
                  .update(created.invitationToken)
                  .digest("hex"),
              ),
              false,
            );
          }
        }
        for (const actor of [
          f.owner,
          f.admin,
          f.viewer,
          f.other,
          { userId: f.viewerUserId, contextHeader: undefined },
          { userId: f.viewerUserId, contextHeader: "staff" },
        ]) {
          await forbidden(service.overview(actor));
        }
      });
    });

    test("real management HTTP routes deny outsider-ID bypass in business contexts and preserve platform assignment", async () => {
      await fixture(async (db, _service, f) => {
        const originalQuery = pool.query;
        const originalConnect = pool.connect;
        const oldOrigin = process.env.AUTH_PUBLIC_ORIGIN;
        const oldMode = process.env.AUTH_MODE;
        const origin = "http://localhost:3040";
        process.env.AUTH_PUBLIC_ORIGIN = origin;
        process.env.AUTH_MODE = "legacy";
        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        const app = express();
        app.use(cookieParser(), express.json());
        app.use("/api", accessManagementRoutes);
        const server = app.listen(0, "127.0.0.1");
        try {
          await once(server, "listening");
          const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
          const post = (actor: ManagementActor, suffix: string, body: object) =>
            fetch(`${url}/api/access/organizations/${f.orgA}/${suffix}`, {
              method: "POST",
              headers: {
                Origin: origin,
                "Content-Type": "application/json",
                Cookie: `${env.COOKIE_NAME}=${jwt.sign({ sub: actor.userId }, env.JWT_SECRET, { expiresIn: "5m" })}`,
                "X-Access-Context": String(actor.contextHeader),
              },
              body: JSON.stringify(body),
            });
          const body = {
            ...proposal(),
            userId: f.targetUserId,
            selectedStoreIds: [f.storeA],
            selectedModuleIds: ["daily-sales"],
            expectedRevision: await orgRevision(db, f.orgA),
            reason,
          };
          for (const actor of [f.owner, f.admin]) {
            const response = await post(actor, "members", body);
            assert.equal(response.status, 403);
            await response.arrayBuffer();
          }
          assert.equal(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM organization_memberships WHERE user_id=$1",
                [f.targetUserId],
              )
            ).rows[0].n,
            0,
          );
          const invitation = await post(f.owner, "invitations", {
            ...proposal("admin"),
            email: "target@example.invalid",
            expectedRevision: await orgRevision(db, f.orgA),
            reason,
          });
          assert.equal(invitation.status, 200);
          assert.equal((await invitation.json()).invitation.status, "pending");
          assert.equal(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM organization_memberships WHERE user_id=$1",
                [f.targetUserId],
              )
            ).rows[0].n,
            0,
          );
          const assigned = await post(f.platform, "members", {
            ...body,
            expectedRevision: await orgRevision(db, f.orgA),
          });
          assert.equal(assigned.status, 200);
          assert.equal(Number((await assigned.json()).user_id), f.targetUserId);
        } finally {
          server.closeAllConnections();
          await new Promise<void>((resolve) => server.close(() => resolve()));
          pool.query = originalQuery;
          pool.connect = originalConnect;
          if (oldOrigin === undefined) delete process.env.AUTH_PUBLIC_ORIGIN;
          else process.env.AUTH_PUBLIC_ORIGIN = oldOrigin;
          if (oldMode === undefined) delete process.env.AUTH_MODE;
          else process.env.AUTH_MODE = oldMode;
        }
      });
    });

    test("platform appoints owners, owners manage admins and admins manage viewers only", async () => {
      await fixture(async (db, service, f) => {
        const body = {
          ...proposal("owner"),
          userId: f.targetUserId,
          expectedRevision: await orgRevision(db, f.orgA),
          reason,
        };
        await forbidden(
          service.mutate(
            f.owner,
            "membership.create",
            { organizationId: f.orgA },
            body,
          ),
        );
        await forbidden(
          service.mutate(
            f.admin,
            "membership.create",
            { organizationId: f.orgA },
            { ...body, ...proposal("admin") },
          ),
        );
        let created = (await service.mutate(
          f.platform,
          "membership.create",
          { organizationId: f.orgA },
          { ...body, ...proposal("viewer") },
        )) as { id: string; revision: string; role: string };
        created = (await service.mutate(
          f.owner,
          "membership.update",
          { organizationId: f.orgA, membershipId: created.id },
          {
            ...proposal("admin"),
            expectedRevision: Number(created.revision),
            reason,
          },
        )) as typeof created;
        assert.equal(created.role, "admin");
        await forbidden(
          service.mutate(
            f.admin,
            "membership.revoke",
            { organizationId: f.orgA, membershipId: created.id },
            { expectedRevision: Number(created.revision), reason },
          ),
        );
        await service.mutate(
          f.owner,
          "membership.revoke",
          { organizationId: f.orgA, membershipId: created.id },
          { expectedRevision: Number(created.revision), reason },
        );
        const promoted = (await service.mutate(
          f.platform,
          "membership.update",
          { organizationId: f.orgA, membershipId: created.id },
          {
            ...proposal("owner"),
            status: "active",
            expectedRevision: await memberRevision(db, created.id),
            reason,
          },
        )) as { role: string };
        assert.equal(promoted.role, "owner");
        await service.mutate(
          f.admin,
          "membership.update",
          { organizationId: f.orgA, membershipId: f.viewerMembershipId },
          {
            ...proposal(),
            expectedRevision: await memberRevision(db, f.viewerMembershipId),
            reason,
          },
        );
      });
    });

    test("forged contexts, cross-business targets and unauthorized module/store grants fail without writes", async () => {
      await fixture(async (db, service, f) => {
        await forbidden(service.team(f.owner, f.orgB));
        await forbidden(service.overview(f.owner));
        await forbidden(
          service.team(
            { ...f.owner, contextHeader: `organization:${f.orgB}` },
            f.orgB,
          ),
        );
        await forbidden(service.team(f.viewer, f.orgA));
        const base = {
          ...proposal(),
          expectedRevision: await memberRevision(db, f.viewerMembershipId),
          reason,
        };
        await forbidden(
          service.mutate(
            f.admin,
            "membership.update",
            { organizationId: f.orgA, membershipId: f.viewerMembershipId },
            { ...base, selectedStoreIds: [f.storeB] },
          ),
        );
        await forbidden(
          service.mutate(
            f.admin,
            "membership.update",
            { organizationId: f.orgA, membershipId: f.viewerMembershipId },
            { ...base, selectedModuleIds: ["weekly-sales"] },
          ),
        );
        await assert.rejects(
          service.mutate(
            f.platform,
            "membership.create",
            { organizationId: f.orgA },
            { ...base, userId: f.targetUserId, isPlatformAdmin: true },
          ),
          { status: 400 },
        );
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.organization_memberships WHERE user_id=$1",
              [f.targetUserId],
            )
          ).rows[0].n,
          0,
        );
      });
    });

    test("explicit empty viewer selections stay empty and existing legacy/global-inactive targets cannot be silently activated", async () => {
      await fixture(async (db, service, f) => {
        const revision = await orgRevision(db, f.orgA);
        const created = (await service.mutate(
          f.platform,
          "membership.create",
          { organizationId: f.orgA },
          {
            ...proposal(),
            userId: f.targetUserId,
            expectedRevision: revision,
            reason,
          },
        )) as { id: string };
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.membership_store_selections WHERE membership_id=$1",
              [created.id],
            )
          ).rows[0].n,
          0,
        );
        const legacy = Number(
          (
            await db.query(
              "INSERT INTO public.users(email,password_hash,role) VALUES('legacy@example.invalid',NULL,'viewer') RETURNING id",
            )
          ).rows[0].id,
        );
        await forbidden(
          service.mutate(
            f.platform,
            "membership.create",
            { organizationId: f.orgA },
            {
              ...proposal(),
              userId: legacy,
              expectedRevision: revision,
              reason,
            },
          ),
        );
        assert.equal(
          (
            await db.query(
              "SELECT authorization_version FROM public.users WHERE id=$1",
              [legacy],
            )
          ).rows[0].authorization_version,
          1,
        );
        await db.query("UPDATE public.users SET is_active=false WHERE id=$1", [
          f.viewerUserId,
        ]);
        await forbidden(
          service.mutate(
            f.owner,
            "membership.update",
            { organizationId: f.orgA, membershipId: f.viewerMembershipId },
            {
              ...proposal(),
              status: "active",
              expectedRevision: await memberRevision(db, f.viewerMembershipId),
              reason,
            },
          ),
        );
      });
    });

    test("concurrent stale updates cannot overwrite the newer grant", async () => {
      await fixture(async (db, service, f) => {
        const revision = await memberRevision(db, f.viewerMembershipId);
        const target = {
          organizationId: f.orgA,
          membershipId: f.viewerMembershipId,
        };
        const payload = { ...proposal(), expectedRevision: revision, reason };
        const outcomes = await Promise.allSettled([
          service.mutate(f.owner, "membership.update", target, {
            ...payload,
            selectedStoreIds: [f.storeA],
            selectedModuleIds: ["daily-sales"],
          }),
          service.mutate(f.owner, "membership.update", target, payload),
        ]);
        assert.equal(
          outcomes.filter((r) => r.status === "fulfilled").length,
          1,
        );
        assert.equal(
          outcomes.filter(
            (r) => r.status === "rejected" && r.reason.status === 409,
          ).length,
          1,
        );
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.access_audit_events WHERE action='membership.update'",
            )
          ).rows[0].n,
          1,
        );
      });
    });

    test("queued management rechecks actor revocation after acquiring the transaction lock", async () => {
      await fixture(async (db, service, f) => {
        const blocker = await db.connect();
        try {
          await blocker.query("BEGIN");
          await lockAccessManagement(blocker);
          const request = service.mutate(
            f.admin,
            "membership.update",
            { organizationId: f.orgA, membershipId: f.viewerMembershipId },
            {
              ...proposal(),
              expectedRevision: await memberRevision(db, f.viewerMembershipId),
              reason,
            },
          );
          const denied = forbidden(request);
          await blocker.query(
            "UPDATE public.organization_memberships SET status='revoked' WHERE id=$1",
            [f.adminMembershipId],
          );
          await blocker.query("COMMIT");
          await denied;
          assert.equal(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.access_audit_events",
              )
            ).rows[0].n,
            0,
          );
        } finally {
          await blocker.query("ROLLBACK");
          blocker.release();
        }
      });
    });

    test("DBAC read/manage is independent, and restaurant roles cannot change it or global status", async () => {
      await fixture(async (db, service, f) => {
        const target = { userId: String(f.targetUserId) };
        await forbidden(
          service.mutate(f.owner, "dbac.set", target, {
            expectedRevision: 0,
            accessLevel: "manage",
            reason,
          }),
        );
        const grant = (await service.mutate(f.platform, "dbac.set", target, {
          expectedRevision: 0,
          accessLevel: "read",
          reason,
        })) as { access_level: string; revision: string };
        assert.equal(grant.access_level, "read");
        await service.mutate(f.platform, "dbac.set", target, {
          expectedRevision: Number(grant.revision),
          accessLevel: "manage",
          reason,
        });
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.organization_memberships WHERE user_id=$1",
              [f.targetUserId],
            )
          ).rows[0].n,
          0,
        );
        const revision = Number(
          (
            await db.query(
              "SELECT access_revision FROM public.users WHERE id=$1",
              [f.targetUserId],
            )
          ).rows[0].access_revision,
        );
        await forbidden(
          service.mutate(f.owner, "user.update", target, {
            expectedRevision: revision,
            isActive: false,
            reason,
          }),
        );
        await service.mutate(f.platform, "user.update", target, {
          expectedRevision: revision,
          isActive: false,
          reason,
        });
        assert.equal(
          (
            await db.query("SELECT is_active FROM public.users WHERE id=$1", [
              f.targetUserId,
            ])
          ).rows[0].is_active,
          false,
        );
      });
    });

    test("legacy session cutoff survives suspension and reactivation in hybrid mode", async () => {
      await fixture(async (db, service, f) => {
        const target = { userId: String(f.targetUserId) };
        const readAccount = async () =>
          (
            await db.query<{
              auth_policy: string;
              is_active: boolean;
              legacy_auth_valid_after: Date | null;
              access_revision: string;
            }>(
              "SELECT auth_policy,is_active,legacy_auth_valid_after,access_revision FROM public.users WHERE id=$1",
              [f.targetUserId],
            )
          ).rows[0];
        const before = await readAccount();
        assert.equal(before.legacy_auth_valid_after, null);
        await service.mutate(f.platform, "user.update", target, {
          expectedRevision: Number(before.access_revision),
          isActive: false,
          reason,
        });
        const suspended = await readAccount();
        assert.equal(suspended.is_active, false);
        assert.ok(suspended.legacy_auth_valid_after);
        await service.mutate(f.platform, "user.update", target, {
          expectedRevision: Number(suspended.access_revision),
          isActive: true,
          reason,
        });
        const active = await readAccount();
        assert.equal(active.is_active, true);
        assert.ok(active.legacy_auth_valid_after);
        assert.ok(
          active.legacy_auth_valid_after >= suspended.legacy_auth_valid_after,
        );
        const cutoffSecond = Math.floor(
          active.legacy_auth_valid_after.getTime() / 1000,
        );
        const oldMode = process.env.AUTH_MODE;
        try {
          process.env.AUTH_MODE = "hybrid";
          assert.equal(
            legacyCredentialsAllowed(active, cutoffSecond - 1),
            false,
          );
          assert.equal(legacyCredentialsAllowed(active, cutoffSecond), false);
          assert.equal(
            legacyCredentialsAllowed(active, cutoffSecond + 1),
            true,
          );
        } finally {
          if (oldMode === undefined) delete process.env.AUTH_MODE;
          else process.env.AUTH_MODE = oldMode;
        }
      });
    });

    test("last active platform administrator cannot be disabled or demoted", async () => {
      await fixture(async (db, service, f) => {
        const target = { userId: String(f.platform.userId) };
        await assert.rejects(
          service.mutate(f.platform, "platform.set", target, {
            expectedRevision: 1,
            isActive: false,
            reason,
          }),
          { status: 409, code: "last_platform_admin" },
        );
        const revision = Number(
          (
            await db.query(
              "SELECT access_revision FROM public.users WHERE id=$1",
              [f.platform.userId],
            )
          ).rows[0].access_revision,
        );
        await assert.rejects(
          service.mutate(f.platform, "user.update", target, {
            expectedRevision: revision,
            isActive: false,
            reason,
          }),
          { status: 409, code: "last_platform_admin" },
        );
      });
    });

    test("corporate staff grants are reporting-only and cannot smuggle DBAC or admin actions", async () => {
      await fixture(async (_db, service, f) => {
        const base = {
          expectedRevision: 0,
          profileKind: "corporate_viewer",
          brandMode: "selected",
          brandKeys: ["rusty_taco"],
          isActive: true,
          reason,
        };
        const target = { userId: String(f.targetUserId) };
        await assert.rejects(
          service.mutate(f.platform, "staff.set", target, {
            ...base,
            moduleGrants: [{ moduleId: "daily-sales", action: "manage" }],
          }),
          { status: 400 },
        );
        await forbidden(
          service.mutate(f.platform, "staff.set", target, {
            ...base,
            moduleGrants: [{ moduleId: "dbac-sales", action: "read" }],
          }),
        );
        await service.mutate(f.platform, "staff.set", target, {
          ...base,
          moduleGrants: [
            { moduleId: "daily-sales", action: "read" },
            { moduleId: "daily-sales", action: "export" },
          ],
        });
        const overview = await service.overview(f.platform);
        assert.equal(JSON.stringify(overview).includes("password_hash"), false);
      });
    });

    test("invitation tokens are hashed, list/audit omit secrets, and revoked proposals stay terminal", async () => {
      await fixture(async (db, service, f) => {
        const created = (await service.mutate(
          f.admin,
          "invitation.create",
          { organizationId: f.orgA },
          {
            ...proposal(),
            email: " New.Person@ANY-DOMAIN.example ",
            selectedStoreIds: [f.storeA],
            selectedModuleIds: ["daily-sales"],
            expectedRevision: await orgRevision(db, f.orgA),
            reason,
          },
        )) as {
          invitation: { id: string; revision: string };
          invitationToken: string;
          delivery: string;
        };
        assert.equal(created.delivery, "manual");
        const stored = (
          await db.query(
            "SELECT * FROM public.access_invitations WHERE id=$1",
            [created.invitation.id],
          )
        ).rows[0];
        assert.equal(
          stored.token_hash,
          createHash("sha256").update(created.invitationToken).digest("hex"),
        );
        assert.equal(stored.email, "new.person@any-domain.example");
        assert.equal(
          JSON.stringify(await service.team(f.admin, f.orgA)).includes(
            stored.token_hash,
          ),
          false,
        );
        assert.equal(
          JSON.stringify(
            (await db.query("SELECT * FROM public.access_audit_events")).rows,
          ).includes(created.invitationToken),
          false,
        );
        await service.mutate(
          f.admin,
          "invitation.revoke",
          { invitationId: stored.id },
          { expectedRevision: Number(stored.revision), reason },
        );
        await assert.rejects(
          service.mutate(
            f.admin,
            "invitation.revoke",
            { invitationId: stored.id },
            { expectedRevision: Number(stored.revision), reason },
          ),
          { status: 409 },
        );
      });
    });

    test("acceptance helpers recheck current issuer and organizational ceilings", async () => {
      await fixture(async (db, service, f) => {
        const created = (await service.mutate(
          f.admin,
          "invitation.create",
          { organizationId: f.orgA },
          {
            ...proposal(),
            email: "new@example.invalid",
            selectedStoreIds: [f.storeA],
            selectedModuleIds: ["daily-sales"],
            expectedRevision: await orgRevision(db, f.orgA),
            reason,
          },
        )) as { invitation: { id: string } };
        const row = (
          await db.query(
            "SELECT * FROM public.access_invitations WHERE id=$1",
            [created.invitation.id],
          )
        ).rows[0];
        const client = await db.connect();
        try {
          await client.query("BEGIN");
          await lockAccessManagement(client);
          await requireInvitationIssuerWithClient(
            client,
            new AccessRepository(db),
            row,
          );
          await client.query(
            "UPDATE public.organization_memberships SET status='revoked' WHERE id=$1",
            [f.adminMembershipId],
          );
          await forbidden(
            requireInvitationIssuerWithClient(
              client,
              new AccessRepository(db),
              row,
            ),
          );
          await client.query(
            "UPDATE public.brand_module_approvals SET enabled=false WHERE brand_key='rusty_taco' AND module_id='daily-sales'",
          );
          await forbidden(
            validateMembershipScopeWithClient(client, f.orgA, {
              role: "viewer",
              storeMode: "selected",
              moduleMode: "selected",
              selectedStoreIds: [f.storeA],
              selectedModuleIds: ["daily-sales"],
            }),
          );
        } finally {
          await client.query("ROLLBACK");
          client.release();
        }
      });
    });

    test("transfer changes all-history access to verified seller dates atomically", async () => {
      await fixture(async (db, service, f) => {
        await service.mutate(
          f.platform,
          "ownership.transfer",
          { storeId: String(f.storeA) },
          {
            expectedRevision: 1,
            organizationId: f.orgB,
            effectiveDate: "2026-01-01",
            evidence: "Synthetic signed transfer",
            reason,
          },
        );
        const repository = new AccessRepository(db);
        const former = await repository.load(f.owner.userId);
        assert.ok(former);
        const context = resolveAccessContext(former.snapshot, {
          kind: "organization",
          id: f.orgA,
        });
        assert.equal(context.ok, true);
        if (!context.ok) return;
        const scope = resolveStoreScope(
          context.value,
          {
            moduleId: "daily-sales",
            action: "read",
            brandKey: "rusty_taco",
            requestedStoreIds: [f.storeA],
          },
          former.stores,
        );
        assert.equal(scope.ok, true);
        if (scope.ok)
          assert.deepEqual(scope.value.windows, [
            {
              storeId: f.storeA,
              startDate: "2025-01-01",
              endDateExclusive: "2026-01-01",
            },
          ]);
        const buyer = await repository.load(f.other.userId);
        assert.ok(buyer);
        const buyerContext = resolveAccessContext(buyer.snapshot, {
          kind: "organization",
          id: f.orgB,
        });
        assert.equal(buyerContext.ok, true);
        if (buyerContext.ok) {
          const buyerScope = resolveStoreScope(
            buyerContext.value,
            {
              moduleId: "daily-sales",
              action: "read",
              brandKey: "rusty_taco",
              requestedStoreIds: [f.storeA],
            },
            buyer.stores,
          );
          assert.equal(buyerScope.ok, true);
          if (buyerScope.ok)
            assert.deepEqual(buyerScope.value.windows, [
              { storeId: f.storeA, startDate: null, endDateExclusive: null },
            ]);
        }
        await assert.rejects(
          service.mutate(
            f.platform,
            "ownership.history",
            { storeId: String(f.storeA) },
            {
              expectedRevision: 3,
              organizationId: f.orgA,
              startDate: "2025-06-01",
              endDateExclusive: "2026-02-01",
              evidence: "Overlapping claim",
              reason,
            },
          ),
          { status: 409 },
        );
      });
    });

    test("late validation failure rolls back grants and audit together", async () => {
      await fixture(async (db, service, f) => {
        await assert.rejects(
          service.mutate(
            f.platform,
            "dbac.set",
            { userId: String(f.targetUserId) },
            { expectedRevision: 0, accessLevel: "manage", reason: "" },
          ),
          { status: 400 },
        );
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.dbac_access_grants WHERE user_id=$1",
              [f.targetUserId],
            )
          ).rows[0].n,
          0,
        );
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.access_audit_events",
            )
          ).rows[0].n,
          0,
        );
      });
    });

    test("platform can invite new staff without a fake business; organization admins cannot", async () => {
      await fixture(async (db, service, f) => {
        const body = {
          expectedRevision: 0,
          reason,
          email: "new.staff@example.invalid",
          profileKind: "corporate_viewer",
          brandMode: "selected",
          brandKeys: ["dunn_brothers"],
          moduleGrants: [{ moduleId: "daily-sales", action: "read" }],
          dbacAccess: "read",
        };
        await forbidden(
          service.mutate(f.owner, "invitation.staff.create", {}, body),
        );
        await forbidden(
          service.mutate(f.admin, "invitation.staff.create", {}, body),
        );
        const result = (await service.mutate(
          f.platform,
          "invitation.staff.create",
          {},
          body,
        )) as { invitation: { id: string }; invitationToken: string };
        const row = (
          await db.query(
            "SELECT * FROM public.access_invitations WHERE id=$1",
            [result.invitation.id],
          )
        ).rows[0];
        assert.equal(row.target_kind, "staff");
        assert.equal(row.organization_id, null);
        assert.equal(row.target_role, null);
        assert.equal(row.staff_dbac_access, "read");
        assert.deepEqual(row.staff_brand_keys, ["dunn_brothers"]);
        assert.deepEqual(row.staff_module_grants, [
          { moduleId: "daily-sales", action: "read" },
        ]);
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.access_organizations",
            )
          ).rows[0].n,
          2,
        );
        await forbidden(
          service.mutate(
            f.owner,
            "invitation.revoke",
            { invitationId: row.id },
            { expectedRevision: Number(row.revision), reason },
          ),
        );
        await service.mutate(
          f.platform,
          "invitation.revoke",
          { invitationId: row.id },
          { expectedRevision: Number(row.revision), reason },
        );
      });
    });

    test("staff invites cannot replace an existing profile or DBAC grant or bypass a disabled account", async () => {
      await fixture(async (db, service, f) => {
        const body = {
          expectedRevision: 0,
          reason,
          email: "target@example.invalid",
          profileKind: "custom_staff",
          brandMode: "all",
          brandKeys: [],
          moduleGrants: [],
          dbacAccess: "manage",
        };
        await db.query(
          "INSERT INTO public.dbac_access_grants(user_id,access_level) VALUES($1,'read')",
          [f.targetUserId],
        );
        await assert.rejects(
          service.mutate(f.platform, "invitation.staff.create", {}, body),
          { status: 409, code: "dbac_grant_already_exists" },
        );
        // Omitting a new DBAC grant preserves the existing independent grant.
        await service.mutate(
          f.platform,
          "invitation.staff.create",
          {},
          { ...body, dbacAccess: null },
        );
        assert.equal(
          (
            await db.query(
              "SELECT access_level FROM public.dbac_access_grants WHERE user_id=$1",
              [f.targetUserId],
            )
          ).rows[0].access_level,
          "read",
        );
        await db.query(
          "INSERT INTO public.staff_access_profiles(user_id,profile_kind) VALUES($1,'custom_staff')",
          [f.targetUserId],
        );
        await assert.rejects(
          service.mutate(
            f.platform,
            "invitation.staff.create",
            {},
            { ...body, dbacAccess: null },
          ),
          { status: 409, code: "staff_profile_already_exists" },
        );
        await db.query("UPDATE public.users SET is_active=false WHERE id=$1", [
          f.targetUserId,
        ]);
        await forbidden(
          service.mutate(
            f.platform,
            "invitation.staff.create",
            {},
            { ...body, dbacAccess: null },
          ),
        );
      });
    });
  },
);
