import assert from "node:assert/strict";
import test from "node:test";
import { stagingPoolConfig } from "./db";

test("explicit staging verify-full uses certificate and hostname verification without a URL override", () => {
  const config = stagingPoolConfig({
    PGHOST: "preview.example.invalid",
    PGDATABASE: "preview",
    PGUSER: "preview",
    PGPASSWORD: "synthetic-test-password",
    PGSSLMODE: "verify-full",
    DATABASE_URL:
      "postgres://unrelated.example.invalid/ignored?sslmode=disable",
  });
  assert.equal(config.host, "preview.example.invalid");
  assert.equal(config.connectionString, undefined);
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
});
