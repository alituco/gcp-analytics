import assert from "node:assert/strict";
import test from "node:test";
import { stagingPreviewEnvironment } from "./serve_staging_preview";

const auth = {
  APP_ENV: "staging",
  APP_PRODUCTION: "false",
  AUTH_MODE: "hybrid",
  AUTH_PUBLIC_ORIGIN: "http://localhost:3040",
  COGNITO_REGION: "us-west-2",
  COGNITO_USER_POOL_ID: "us-west-2_preview",
  COGNITO_CLIENT_ID: "preview-client",
  COGNITO_CLIENT_SECRET: "synthetic-client-secret",
  COGNITO_DOMAIN: "https://preview.example.invalid",
  COGNITO_CALLBACK_URL: "http://localhost:3040/api/auth/cognito/callback",
  COGNITO_LOGOUT_URL: "http://localhost:3040/",
  AUTH_SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  COOKIE_NAME: "preview_cookie",
  PGHOST: "old.example.invalid",
  PGPASSWORD: "old-synthetic-password",
  PGSERVICE: "old-service",
  DATABASE_URL: "postgresql://old.example.invalid/old",
  DATABASE_URL_UNPOOLED: "postgresql://old-direct.example.invalid/old",
  RUSTY_PLUM_SCHEDULER_ENABLED: "true",
};
const database = {
  PGHOST: "staging.example.invalid",
  PGDATABASE: "staging",
  PGUSER: "preview",
  PGPASSWORD: "new-synthetic-password",
  PGSSLMODE: "verify-full",
  AUTH_MODE: "legacy",
  COOKIE_NAME: "wrong_cookie",
  FRANCHISEE_INVOICE_SCHEDULER_ENABLED: "true",
};
const input = {
  auth,
  database,
  expectedHost: database.PGHOST,
  expectedPool: auth.COGNITO_USER_POOL_ID,
  port: 4041,
};

test("explicit database overlay preserves auth and removes stale database configuration", () => {
  const environment = stagingPreviewEnvironment(input);
  assert.equal(environment.PGHOST, database.PGHOST);
  assert.equal(environment.PGPASSWORD, database.PGPASSWORD);
  assert.equal(environment.PGPORT, "5432");
  assert.equal(environment.DATABASE_URL, undefined);
  assert.equal(environment.DATABASE_URL_UNPOOLED, undefined);
  assert.equal(environment.PGSERVICE, undefined);
  assert.equal(environment.AUTH_MODE, auth.AUTH_MODE);
  assert.equal(environment.COOKIE_NAME, auth.COOKIE_NAME);
  assert.equal(
    environment.AUTH_SESSION_ENCRYPTION_KEY,
    auth.AUTH_SESSION_ENCRYPTION_KEY,
  );
  assert.equal(environment.RUSTY_PLUM_SCHEDULER_ENABLED, "false");
  assert.equal(environment.FRANCHISEE_INVOICE_SCHEDULER_ENABLED, "false");
  assert.equal(environment.PORT, "4041");
  assert.equal(environment.ACCESS_REQUIRE_V2, "true");
});

test("access preview cannot enable legacy authorization through supplied environment", () => {
  const environment = stagingPreviewEnvironment({
    ...input,
    auth: { ...auth, ACCESS_REQUIRE_V2: "false" },
    database: { ...database, ACCESS_REQUIRE_V2: "false" },
  });
  assert.equal(environment.ACCESS_REQUIRE_V2, "true");
});

test("required TLS is upgraded to verified TLS without modifying the supplied configuration", () => {
  const supplied = { ...database, PGSSLMODE: "require" };
  const environment = stagingPreviewEnvironment({
    ...input,
    database: supplied,
  });
  assert.equal(environment.PGSSLMODE, "verify-full");
  assert.equal(supplied.PGSSLMODE, "require");
});

test("target checks reject mismatched hosts, pools and unsafe TLS", () => {
  assert.throws(() =>
    stagingPreviewEnvironment({ ...input, expectedHost: "wrong" }),
  );
  assert.throws(() =>
    stagingPreviewEnvironment({ ...input, expectedPool: "wrong" }),
  );
  assert.throws(() =>
    stagingPreviewEnvironment({
      ...input,
      database: { ...database, PGSSLMODE: "disable" },
    }),
  );
  assert.throws(() =>
    stagingPreviewEnvironment({
      ...input,
      database: { ...database, PGPASSWORD: "" },
    }),
  );
});

test("production and nonlocal auth configuration cannot start a local preview", () => {
  assert.throws(() =>
    stagingPreviewEnvironment({
      ...input,
      auth: { ...auth, APP_PRODUCTION: "true" },
    }),
  );
  assert.throws(() =>
    stagingPreviewEnvironment({
      ...input,
      auth: { ...auth, APP_ENV: "production" },
    }),
  );
  assert.throws(() =>
    stagingPreviewEnvironment({
      ...input,
      auth: {
        ...auth,
        AUTH_PUBLIC_ORIGIN: "https://app.example.invalid",
        COGNITO_CALLBACK_URL:
          "https://app.example.invalid/api/auth/cognito/callback",
        COGNITO_LOGOUT_URL: "https://app.example.invalid/",
      },
    }),
  );
});

test("validation port override does not change the public authentication origin", () => {
  const environment = stagingPreviewEnvironment({ ...input, port: 4042 });
  assert.equal(environment.PORT, "4042");
  assert.equal(environment.AUTH_PUBLIC_ORIGIN, "http://localhost:3040");
  for (const port of [0, 80, 65536, 4041.2, NaN]) {
    assert.throws(() => stagingPreviewEnvironment({ ...input, port }));
  }
});
