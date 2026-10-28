import assert from "node:assert/strict";
import test from "node:test";
import { assertLocalRecoveryConnectionString } from "./recipe_catalog_recovery";

test("recovery permits explicit PostgreSQL loopback targets", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"])
    for (const protocol of ["postgres", "postgresql"])
      assert.doesNotThrow(() =>
        assertLocalRecoveryConnectionString(
          `${protocol}://${host}:55439/recovery`,
        ),
      );
});

test("recovery rejects pg query overrides before connecting to a database", () => {
  for (const query of [
    "host=production.example",
    "hostaddr=192.0.2.1",
    "service=production",
    "options=-c%20search_path%3Dpublic",
  ])
    assert.throws(
      () =>
        assertLocalRecoveryConnectionString(
          `postgresql://localhost/recovery?${query}`,
        ),
      /must not contain query parameters/,
    );
});

test("recovery rejects remote hosts and non-PostgreSQL protocols", () => {
  assert.throws(
    () =>
      assertLocalRecoveryConnectionString(
        "postgresql://production.example/recovery",
      ),
    /restricted to localhost/,
  );
  assert.throws(
    () =>
      assertLocalRecoveryConnectionString("postgresql://127.0.0.2/recovery"),
    /restricted to localhost/,
  );
  assert.throws(
    () => assertLocalRecoveryConnectionString("https://localhost/recovery"),
    /PostgreSQL connection URL/,
  );
});
