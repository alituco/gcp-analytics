import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { createAccessTestPool } from "../../../gcp-backend/src/services/accessV2/databaseTestSupport";

// Only the dedicated child created by this managed browser run can be mutated.
// This does not use the application DATABASE_URL or any cloud preview database.
export async function syntheticBrowserDatabase() {
  assert.equal(process.env.ACCESS_BROWSER_ALLOW_RUN, "synthetic-local-preview");
  assert.equal(process.env.ACCESS_BROWSER_MANAGE_SERVERS, "true");
  const filename = process.env.ACCESS_BROWSER_RUNTIME;
  assert.ok(filename);
  assert.match(
    filename,
    /^\/tmp\/gcp-access-preview-[a-zA-Z0-9]+\/runtime\.json$/,
  );
  assert.equal((await stat(filename)).mode & 0o077, 0);
  const runtime = JSON.parse(await readFile(filename, "utf8"));
  assert.equal(runtime.kind, "synthetic-access-preview");
  const url = new URL(runtime.databaseUrl);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "55439");
  assert.equal(url.username, "access_test");
  assert.equal(url.search, "");
  assert.match(url.pathname, /^\/access_v2_preview_[a-z0-9_]+$/);
  return createAccessTestPool(runtime.databaseUrl);
}
