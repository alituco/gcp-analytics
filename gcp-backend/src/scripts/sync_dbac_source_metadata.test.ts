import assert from "node:assert/strict";
import test from "node:test";
import {
  metadataDatabaseConfig,
  parseMetadataArgs,
} from "./sync_dbac_source_metadata";

const host = "ep-example-staging.neon.tech";
const environment = {
  PGHOST: host,
  PGDATABASE: "neondb",
  PGUSER: "test_user",
  PGPASSWORD: "synthetic-test-password",
};

test("CLI defaults to a bounded dry run and requires an explicit target host", () => {
  const options = parseMetadataArgs([`--expected-host=${host}`]);
  assert.equal(options.apply, false);
  assert.equal(options.maxOrders, 100);
  assert.equal(options.maxObjects, 50);
  assert.throws(() => parseMetadataArgs([]), /InvalidArguments/);
  for (const arg of [
    "--max-orders=501",
    "--max-objects=0",
    "--max-orders=1.5",
    "--unknown",
  ]) {
    assert.throws(() => parseMetadataArgs([`--expected-host=${host}`, arg]));
  }
});

test("host mismatches fail before connecting and TLS cannot be disabled by URL", () => {
  const options = parseMetadataArgs([`--expected-host=${host}`]);
  assert.throws(
    () =>
      metadataDatabaseConfig(options, { ...environment, PGHOST: "other-host" }),
    /DatabaseTargetMismatch/,
  );
  const config = metadataDatabaseConfig(options, {
    DATABASE_URL: `postgresql://test:synthetic@${host}/neondb?sslmode=disable`,
  });
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
  assert.equal(config.connectionString, undefined);
});

test("explicit staging PG configuration wins over a stray production URL", () => {
  const options = parseMetadataArgs([`--expected-host=${host}`]);
  const config = metadataDatabaseConfig(options, {
    ...environment,
    DATABASE_URL: "postgresql://test:synthetic@production.example/neondb",
  });
  assert.equal(config.host, host);
  assert.throws(
    () => metadataDatabaseConfig(options, { PGHOST: host }),
    /IncompleteDatabaseConfiguration/,
  );
});

test("applying to known production requires both apply and production flag", () => {
  const prodHost =
    "ep-patient-haze-ad4bd8tz-pooler.c-2.us-east-1.aws.neon.tech";
  const options = parseMetadataArgs([`--expected-host=${prodHost}`, "--apply"]);
  assert.throws(
    () => metadataDatabaseConfig(options, { ...environment, PGHOST: prodHost }),
    /ProductionApplyRequiresExplicitFlag/,
  );
  assert.doesNotThrow(() =>
    metadataDatabaseConfig(
      { ...options, allowProduction: true },
      { ...environment, PGHOST: prodHost },
    ),
  );
  assert.doesNotThrow(() =>
    metadataDatabaseConfig(
      { ...options, apply: false },
      { ...environment, PGHOST: prodHost },
    ),
  );
});

test("multi-batch execution is bounded, apply-only, and keeps the download cap", () => {
  const args = [
    `--expected-host=${host}`,
    "--apply",
    "--max-orders=500",
    "--max-objects=100",
    "--max-batches=100",
  ];
  const options = parseMetadataArgs(args);
  assert.equal(options.maxBatches, 100);
  assert.equal(options.maxTotalBytes, 1024 * 1024 * 1024);
  for (const invalid of [
    "--max-batches=0",
    "--max-batches=1001",
    "--max-batches=1.5",
    "--max-total-bytes=0",
    "--max-total-bytes=1073741825",
  ]) {
    assert.throws(
      () => parseMetadataArgs([...args, invalid]),
      /InvalidArguments/,
    );
  }
  assert.throws(
    () => parseMetadataArgs([`--expected-host=${host}`, "--max-batches=2"]),
    /InvalidArguments/,
  );
});
