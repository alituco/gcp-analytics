import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  portalEnabled,
  portalPageUrl,
  validateRuntimeConfiguration,
} from "../config/runtime";
import { diagnostic } from "../diagnostics";
import { orderBreakdown } from "../financials/orderBreakdown";

function production(t: TestContext) {
  const settings: Record<string, string> = {
    APP_ENV: "production",
    EZCATER_PORTAL_ENABLED: "true",
    DATABASE_URL: "postgresql://test:synthetic@localhost/test",
    EZCATER_PORTAL_STATE_DIR: "/var/lib/ezcater",
    EZCATER_PORTAL_CREDENTIALS_FILE: "/run/ezcater/credentials.env",
    EZCATER_BROWSER_HOST_URL:
      "http://host.docker.internal:8787/ezcater_browser_login",
    EZCATER_BROWSER_HOST_TOKEN: "x".repeat(32),
    EZCATER_PORTAL_PUBLIC_URL: "https://analytics.example.com",
    EZCATER_FINANCIALS_UPLOAD_ENABLED: "true",
    EZCATER_FINANCIALS_UPLOADER_AWS_ACCESS_KEY_ID: "synthetic",
    EZCATER_FINANCIALS_UPLOADER_AWS_SECRET_ACCESS_KEY: "synthetic",
  };
  const before = Object.fromEntries(
    Object.keys(settings).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  return settings;
}
test("production is opt-in and requires persistent state, host and upload configuration", (t) => {
  const settings = production(t);
  assert.equal(portalEnabled(), true);
  assert.doesNotThrow(validateRuntimeConfiguration);
  for (const key of Object.keys(settings).filter(
    (k) => !["APP_ENV", "EZCATER_PORTAL_ENABLED"].includes(k),
  )) {
    delete process.env[key];
    assert.throws(validateRuntimeConfiguration, Error, key);
    process.env[key] = settings[key];
  }
  process.env.EZCATER_PORTAL_ENABLED = "false";
  assert.equal(portalEnabled(), false);
  assert.throws(validateRuntimeConfiguration, /disabled/);
});
test("production rejects relative storage, short host tokens and unsafe email origins", (t) => {
  const settings = production(t);
  for (const [key, bad] of [
    ["EZCATER_PORTAL_STATE_DIR", "scratch"],
    ["EZCATER_PORTAL_CREDENTIALS_FILE", "credentials.env"],
    ["EZCATER_BROWSER_HOST_TOKEN", "short"],
    ["EZCATER_BROWSER_HOST_URL", "http://host:8787/wrong"],
    ["EZCATER_PORTAL_PUBLIC_URL", "http://localhost:3000"],
    ["EZCATER_PORTAL_PUBLIC_URL", "https://user:password@example.com"],
  ]) {
    process.env[key] = bad;
    assert.throws(validateRuntimeConfiguration);
    process.env[key] = settings[key];
  }
  assert.equal(
    portalPageUrl("mooyah"),
    "https://analytics.example.com/admin/ezcater-connection?account=mooyah",
  );
});
test("diagnostics preserve identifiers and safe codes, never exception details", (t) => {
  const records: string[] = [];
  t.mock.method(console, "warn", (v: string) => records.push(v));
  diagnostic(
    {
      accountKey: "dunn_brothers",
      runId: "run-1",
      paymentId: "16853001",
      stage: "source_upload",
    },
    "UPLOAD_FAILED",
  );
  diagnostic(
    {
      accountKey: "cookie=secret",
      runId: "https://token@host/",
      stage: "password\nvalue",
    },
    "AWS key secret",
  );
  assert.deepEqual(JSON.parse(records[0]), {
    event: "ezcater_failure",
    accountKey: "dunn_brothers",
    runId: "run-1",
    paymentId: "16853001",
    stage: "source_upload",
    code: "UPLOAD_FAILED",
  });
  assert.deepEqual(JSON.parse(records[1]), {
    event: "ezcater_failure",
    stage: "unknown",
    code: "INTERNAL",
  });
});
test("order financial breakdown includes earnings components but excludes customer data and settlement timing", () => {
  const lines = orderBreakdown({
    "Food Total": "43.98",
    Tip: "6.60",
    Rewards: "-2.20",
    Adjustments: "1.76",
    "Delivery Fee": "0.00",
    "Caterer Total Due": "42.14",
    "Paid Separately": "20.19",
    "Customer Email": "private@example.com",
  });
  assert.deepEqual(Object.fromEntries(lines.map((l) => [l.label, l.amount])), {
    "Food Total": "43.98",
    Tip: "6.60",
    Rewards: "-2.20",
    Adjustments: "1.76",
    "Delivery Fee": "0.00",
    "Caterer Total Due": "42.14",
  });
});
