import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseBackfillArguments, runBackfillCli } from "./backfill_access";
import { BackfillError } from "../services/accessV2/backfillInput";
const target = {
  label: "CLI fixture",
  host: "127.0.0.1",
  port: 1,
  database: "access_test_cli",
  user: "access_test",
  cognitoPoolId: "us-west-2_Test",
  cognitoIssuer: "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_Test",
};
const args = (manifest: string, out: string) => [
  "--manifest",
  manifest,
  "--out",
  out,
  "--expected-host",
  target.host,
  "--expected-port",
  String(target.port),
  "--expected-database",
  target.database,
  "--expected-user",
  target.user,
  "--expected-pool-id",
  target.cognitoPoolId,
  "--expected-issuer",
  target.cognitoIssuer,
];
test("CLI defaults to dry run and requires independent exact target flags", () => {
  const parsed = parseBackfillArguments(args("fixture.json", "report.json"));
  assert.equal(parsed.inspect, false);
  assert.equal(parsed.values["--apply"], undefined);
  assert.throws(() =>
    parseBackfillArguments([
      "--manifest",
      "fixture.json",
      "--out",
      "report.json",
    ]),
  );
  assert.throws(() =>
    parseBackfillArguments([
      ...args("fixture.json", "report.json"),
      "--inspect",
      "--apply",
      "a".repeat(64),
    ]),
  );
  assert.throws(() =>
    parseBackfillArguments([
      ...args("fixture.json", "report.json"),
      "--expected-host",
      "other",
    ]),
  );
});
test("CLI reserves a private non-overwriting receipt before any database connection", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "access-backfill-cli-"));
  const original = {
    url: process.env.ACCESS_BACKFILL_DATABASE_URL,
    guard: process.env.ACCESS_TEST_ALLOW_WRITES,
    host: process.env.ACCESS_TEST_DATABASE_HOST,
  };
  try {
    process.env.ACCESS_BACKFILL_DATABASE_URL =
      "postgresql://access_test@127.0.0.1:1/access_test_cli";
    process.env.ACCESS_TEST_ALLOW_WRITES = "access-test";
    process.env.ACCESS_TEST_DATABASE_HOST = "127.0.0.1";
    const file = path.join(dir, "manifest.json"),
      out = path.join(dir, "receipt.json");
    await writeFile(file, JSON.stringify({ target }), { mode: 0o600 });
    await writeFile(out, "existing receipt", { mode: 0o600 });
    await assert.rejects(
      runBackfillCli([...args(file, out), "--inspect"]),
      (error: unknown) => (error as { code?: string }).code === "EEXIST",
    );
    assert.equal(await readFile(out, "utf8"), "existing receipt");
    const unsafe = path.join(dir, "unsafe");
    await mkdir(unsafe, { mode: 0o755 });
    await assert.rejects(
      runBackfillCli([
        ...args(file, path.join(unsafe, "receipt.json")),
        "--inspect",
      ]),
      (error: unknown) =>
        error instanceof BackfillError &&
        error.code === "PRIVATE_OUTPUT_DIRECTORY_REQUIRED",
    );
  } finally {
    for (const [key, value] of [
      ["ACCESS_BACKFILL_DATABASE_URL", original.url],
      ["ACCESS_TEST_ALLOW_WRITES", original.guard],
      ["ACCESS_TEST_DATABASE_HOST", original.host],
    ]) {
      if (value === undefined) delete process.env[key!];
      else process.env[key!] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
});
