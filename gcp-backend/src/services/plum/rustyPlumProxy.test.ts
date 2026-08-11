import assert from "node:assert/strict";
import test from "node:test";

import { formatPlumError, PlumProxyError } from "./rustyPlumProxy.service";

test("formats the host status and response body for Plum proxy errors", () => {
  const error = new PlumProxyError(
    "plum host service request failed",
    500,
    'url=http://127.0.0.1:8787 status=500 body={"error":"script_failed","detail":"session helper timed out"}',
  );

  assert.equal(
    formatPlumError(error),
    'plum host service request failed | status=500 | url=http://127.0.0.1:8787 status=500 body={"error":"script_failed","detail":"session helper timed out"}',
  );
});

test("formats ordinary errors without adding proxy metadata", () => {
  assert.equal(
    formatPlumError(new Error("database unavailable")),
    "database unavailable",
  );
});

test("bounds stored Plum error details", () => {
  const error = new PlumProxyError("failed", 500, "x".repeat(100));
  assert.equal(formatPlumError(error, 40).length, 40);
});
