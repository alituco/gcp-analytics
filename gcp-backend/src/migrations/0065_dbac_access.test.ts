import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

test("DBAC migration defines explicit audited user grants without granting accounts or changing restaurant ACL", () => {
  const sql = readFileSync(join(__dirname, "0065_dbac_access.sql"), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.dbac_access_grants/);
  assert.match(
    sql,
    /user_id bigint PRIMARY KEY REFERENCES public\.users\(id\)/,
  );
  assert.match(sql, /CHECK \(access_level IN \('read', 'manage'\)\)/);
  assert.match(sql, /granted_by bigint REFERENCES public\.users\(id\)/);
  assert.match(sql, /granted_at timestamptz NOT NULL DEFAULT now\(\)/);
  assert.match(
    sql,
    /ALTER TABLE public\.users\s+ADD COLUMN IF NOT EXISTS access_profile text NOT NULL DEFAULT 'standard'/,
  );
  assert.match(
    sql,
    /CHECK \(access_profile IN \('standard', 'dbac_reporting'\)\)/,
  );
  assert.doesNotMatch(sql, /^\s*(?:INSERT|UPDATE|DELETE)\s/im);
  assert.doesNotMatch(
    sql,
    /(?:ALTER|CREATE) TABLE (?:public\.)?(?:stores|franchisees|franchisee_store_access)\b/i,
  );
});
