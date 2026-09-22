import assert from "node:assert/strict";
import test from "node:test";

import {
  describeDunnHotColdBackfillTarget,
  parseDunnHotColdBackfillArgs,
  validateDunnHotColdBackfillPlan,
} from "./backfill_dunn_hot_cold";

test("backfill is a bounded, explicitly confirmed dry-run by default", () => {
  const dryRun = parseDunnHotColdBackfillArgs(["2026-08-10", "2026-08-24"]);
  assert.equal(dryRun.apply, false);
  assert.deepEqual(
    validateDunnHotColdBackfillPlan(dryRun, new Date("2026-09-21T12:00:00Z")),
    ["2026-08-10", "2026-08-17", "2026-08-24"],
  );

  const unconfirmed = parseDunnHotColdBackfillArgs([
    "2026-08-10",
    "2026-08-24",
    "--apply",
  ]);
  assert.throws(
    () =>
      validateDunnHotColdBackfillPlan(
        unconfirmed,
        new Date("2026-09-21T12:00:00Z"),
      ),
    /--apply requires --confirm-range/,
  );

  assert.throws(
    () =>
      validateDunnHotColdBackfillPlan(
        parseDunnHotColdBackfillArgs(["2025-01-06", "2026-01-12"]),
        new Date("2027-01-04T12:00:00Z"),
      ),
    /53-week safety cap/,
  );
  assert.throws(
    () =>
      validateDunnHotColdBackfillPlan(
        parseDunnHotColdBackfillArgs(["2026-09-21", "2026-09-21"]),
        new Date("2026-09-21T12:00:00Z"),
      ),
    /completed weeks only/,
  );
});

test("production writes require a second explicit production acknowledgement", () => {
  const previousAppEnv = process.env.APP_ENV;
  process.env.APP_ENV = "production";
  try {
    const blocked = parseDunnHotColdBackfillArgs([
      "2026-08-10",
      "2026-08-10",
      "--apply",
      "--confirm-range",
    ]);
    assert.throws(
      () =>
        validateDunnHotColdBackfillPlan(
          blocked,
          new Date("2026-09-21T12:00:00Z"),
        ),
      /without --allow-production/,
    );

    const allowed = parseDunnHotColdBackfillArgs([
      "2026-08-10",
      "2026-08-10",
      "--apply",
      "--confirm-range",
      "--allow-production",
    ]);
    assert.deepEqual(
      validateDunnHotColdBackfillPlan(
        allowed,
        new Date("2026-09-21T12:00:00Z"),
      ),
      ["2026-08-10"],
    );
  } finally {
    if (previousAppEnv == null) delete process.env.APP_ENV;
    else process.env.APP_ENV = previousAppEnv;
  }
});

test("target summary omits database credentials and URL parameters", () => {
  const target = describeDunnHotColdBackfillTarget({
    APP_ENV: "production",
    DATABASE_URL:
      "postgresql://secret-user:secret-password@db.example.com:5432/analytics?sslmode=require",
  });
  assert.deepEqual(target, {
    environment: "production",
    databaseHost: "db.example.com",
    databaseName: "analytics",
  });
  assert.doesNotMatch(JSON.stringify(target), /secret|sslmode|5432/);
});

test("backfill requires an explicit start and end Monday", () => {
  assert.throws(
    () => parseDunnHotColdBackfillArgs(["2026-08-10"]),
    /START_MONDAY END_MONDAY/,
  );
  assert.throws(
    () =>
      validateDunnHotColdBackfillPlan(
        parseDunnHotColdBackfillArgs(["2026-08-11", "2026-08-17"]),
        new Date("2026-09-21T12:00:00Z"),
      ),
    /must be Mondays/,
  );
});
