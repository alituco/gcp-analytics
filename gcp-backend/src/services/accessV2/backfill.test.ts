import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createBackfillPool } from "./backfill";
import {
  BackfillError,
  parseBackfillManifest,
  parseBackfillTarget,
  backfillHash,
} from "./backfillInput";
const target = {
  label: "Synthetic target",
  host: "database.example.invalid",
  port: 5432,
  database: "access_test",
  user: "access_operator",
  cognitoPoolId: "us-west-2_TestPool",
  cognitoIssuer:
    "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_TestPool",
};
const manifest = () => ({
  version: 1,
  mode: "initial",
  target,
  actorUserId: 1,
  reason: "Reviewed synthetic mapping",
  evidenceReference: "fixture://review",
  accounts: [
    {
      userId: 1,
      expected: {
        email: "operator@example.invalid",
        isActive: true,
        authorizationVersion: 1,
        accessRevision: 1,
        sourceFactsHash: "a".repeat(64),
        dbac: null,
      },
      target: { kind: "platform" },
    },
  ],
  groups: [],
  ownership: [],
});
const code = (expected: string) => (error: unknown) =>
  error instanceof BackfillError && error.code === expected;
test("target is pinned to one exact database identity and matching Cognito issuer, with verified remote TLS", async () => {
  assert.throws(
    () =>
      parseBackfillTarget({
        ...target,
        cognitoIssuer:
          "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Other",
      }),
    code("INVALID_COGNITO_TARGET"),
  );
  for (const url of [
    "postgresql://access_operator:synthetic@wrong.example.invalid/access_test",
    "postgresql://access_operator:synthetic@database.example.invalid/wrong",
    "postgresql://other:synthetic@database.example.invalid/access_test",
    "postgresql://access_operator:synthetic@database.example.invalid/access_test?sslmode=disable",
  ])
    assert.throws(
      () => createBackfillPool(url, target),
      code("DATABASE_TARGET_MISMATCH"),
    );
  const db = createBackfillPool(
    "postgresql://access_operator:synthetic@database.example.invalid/access_test",
    target,
  );
  assert.deepEqual(db.options.ssl, { rejectUnauthorized: true });
  await db.end();
});
test("strict manifests reject unknown fields, duplicate accounts, unfinished source facts and unapproved corporate modules", () => {
  const parsed = parseBackfillManifest(manifest());
  assert.equal(
    backfillHash(parsed),
    backfillHash(parseBackfillManifest(JSON.parse(JSON.stringify(parsed)))),
  );
  assert.throws(
    () => parseBackfillManifest({ ...manifest(), admin: true }),
    code("INVALID_BACKFILL_MANIFEST"),
  );
  const duplicate = manifest();
  duplicate.accounts.push(duplicate.accounts[0]);
  assert.throws(
    () => parseBackfillManifest(duplicate),
    code("DUPLICATE_BACKFILL_ENTRY"),
  );
  assert.throws(() =>
    parseBackfillManifest({
      ...manifest(),
      accounts: [
        {
          ...manifest().accounts[0],
          expected: {
            ...manifest().accounts[0].expected,
            sourceFactsHash: null,
          },
        },
      ],
    }),
  );
  assert.throws(
    () =>
      parseBackfillManifest({
        ...manifest(),
        accounts: [
          {
            ...manifest().accounts[0],
            target: {
              kind: "staff",
              profileId: randomUUID(),
              profileKind: "corporate_viewer",
              brandMode: "all",
              brandKeys: [],
              moduleIds: ["data-validation"],
            },
          },
        ],
      }),
    code("UNAPPROVED_MODULE"),
  );
});
test("deferred groups cannot declare organization details or report approvals", () => {
  const group = {
    legacyFranchiseeId: 1,
    expectedName: "Unconfirmed owner",
    sourceFactsHash: "b".repeat(64),
    classification: "deferred",
    organizationId: null,
    organizationName: null,
    approvals: [],
  };
  for (const addition of [
    { organizationId: randomUUID() },
    { organizationName: "Guessed owner" },
    { approvals: [{ brandKey: "rusty_taco", moduleId: "daily-sales" }] },
  ]) {
    assert.throws(
      () =>
        parseBackfillManifest({
          ...manifest(),
          groups: [{ ...group, ...addition }],
        }),
      code("DEFERRED_GROUP_CANNOT_GRANT_ACCESS"),
    );
  }
});
test("corporate visibility cannot become ownership and undated former history is never accepted", () => {
  assert.throws(
    () =>
      parseBackfillManifest({
        ...manifest(),
        groups: [
          {
            legacyFranchiseeId: 1,
            expectedName: "Corporate scope",
            sourceFactsHash: "b".repeat(64),
            classification: "corporate_scope",
            organizationId: randomUUID(),
            organizationName: "Guessed owner",
            approvals: [],
          },
        ],
      }),
    code("VISIBILITY_IS_NOT_OWNERSHIP"),
  );
  const period = {
    periodId: randomUUID(),
    storeId: 1,
    expected: {
      brandKey: "rusty_taco",
      storeKey: "001",
      ownerFranchiseeId: 1,
      ownershipRevision: 0,
    },
    organizationId: randomUUID(),
    isCurrent: false,
    startDate: null,
    endDateExclusive: "2026-01-01",
    evidence: "Known former owner, unknown start",
  };
  assert.throws(
    () => parseBackfillManifest({ ...manifest(), ownership: [period] }),
    code("DATED_FORMER_OWNERSHIP_REQUIRED"),
  );
  const current = parseBackfillManifest({
    ...manifest(),
    ownership: [{ ...period, isCurrent: true, endDateExclusive: null }],
  });
  assert.equal(current.ownership[0].startDate, null);
  assert.throws(() =>
    parseBackfillManifest({
      ...manifest(),
      ownership: [{ ...period, startDate: "0000-01-01" }],
    }),
  );
  assert.throws(
    () =>
      parseBackfillManifest({
        ...manifest(),
        accounts: [
          {
            ...manifest().accounts[0],
            target: {
              kind: "membership",
              membershipId: randomUUID(),
              organizationId: randomUUID(),
              role: "owner",
              storeMode: "all_eligible",
              storeIds: [],
              moduleMode: "all_approved",
              moduleIds: [],
            },
          },
        ],
      }),
    code("MEMBERSHIP_AUTHORITY_EVIDENCE_REQUIRED"),
  );
});
test("blocked rollback is an explicit separate intent and cannot smuggle organization or staff changes", () => {
  assert.throws(() => parseBackfillManifest({ ...manifest(), mode: "block" }));
  const blocked = parseBackfillManifest({
    ...manifest(),
    mode: "block",
    accounts: [{ ...manifest().accounts[0], target: { kind: "block" } }],
  });
  assert.equal(blocked.mode, "block");
  assert.throws(() =>
    parseBackfillManifest({
      ...blocked,
      ownership: [
        {
          periodId: randomUUID(),
          storeId: 1,
          expected: {
            brandKey: "rusty_taco",
            storeKey: "001",
            ownerFranchiseeId: 1,
            ownershipRevision: 0,
          },
          organizationId: randomUUID(),
          isCurrent: true,
          startDate: null,
          endDateExclusive: null,
          evidence: "No side effects during rollback",
        },
      ],
    }),
  );
});

test("incremental translation is an explicit mode and cannot smuggle ownership edits", () => {
  const input = { ...manifest(), mode: "incremental" };
  assert.equal(parseBackfillManifest(input).mode, "incremental");
  assert.throws(
    () =>
      parseBackfillManifest({
        ...input,
        ownership: [
          {
            periodId: randomUUID(),
            storeId: 4,
            expected: {
              brandKey: "rusty_taco",
              storeKey: "004",
              ownerFranchiseeId: 3,
              ownershipRevision: 0,
            },
            organizationId: randomUUID(),
            isCurrent: true,
            startDate: null,
            endDateExclusive: null,
            evidence: "fixture://owner",
          },
        ],
      }),
    code("INCREMENTAL_OWNERSHIP_CHANGES_FORBIDDEN"),
  );
  assert.throws(
    () =>
      parseBackfillManifest({
        ...input,
        accounts: [{ ...input.accounts[0], target: { kind: "block" } }],
      }),
    code("INVALID_BACKFILL_MANIFEST"),
  );
});
