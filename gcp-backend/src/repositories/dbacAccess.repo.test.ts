import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../config/db";
import { getDbacAccessLevel } from "./dbacAccess.repo";

test("absent/invalid DBAC grants and an absent grant table deny access", async (t) => {
  for (const level of [undefined, "admin", "read", "manage"]) {
    t.mock.method(pool, "query", async () => ({
      rows: level ? [{ access_level: level }] : [],
    }));
    assert.equal(
      await getDbacAccessLevel(72),
      level === "read" || level === "manage" ? level : null,
    );
  }
  t.mock.method(pool, "query", async () => {
    throw Object.assign(new Error("missing table"), { code: "42P01" });
  });
  assert.equal(await getDbacAccessLevel(72), null);
});

test("unexpected DBAC lookup failures propagate instead of granting access", async (t) => {
  const error = Object.assign(new Error("connection unavailable"), {
    code: "ECONNRESET",
  });
  t.mock.method(pool, "query", async () => {
    throw error;
  });
  await assert.rejects(getDbacAccessLevel(72), error);
});
