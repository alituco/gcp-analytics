import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Dashboard } from "../api/types";
import { ConnectionPanel } from "./ConnectionPanel";

function render(worker: Dashboard["worker"], status = "disconnected") {
  // This panel reads only connection and worker metadata from the dashboard.
  const dashboard = {
    worker,
    connection: { status, checkedAt: null },
  } as Dashboard;
  return renderToStaticMarkup(
    <ConnectionPanel
      accountLabel="Rusty Taco"
      dashboard={dashboard}
      status={status}
      busy=""
      request={async () => {}}
      code="123456"
      setCode={() => {}}
      remember={true}
      setRemember={() => {}}
    />,
  );
}

test("idle worker permits Connect despite an expired heartbeat and shows no offline warning", () => {
  const html = render({
    state: "idle",
    online: false,
    heartbeatAt: null,
    nextWakeAt: "2026-11-03T00:00:00Z",
  });
  assert.ok(html.includes("Idle"));
  assert.ok(html.includes("Connect Rusty Taco"));
  assert.ok(!html.includes("disabled="));
  assert.ok(!html.includes("Queued jobs will wait"));
  assert.ok(
    !html.includes("2026-11-03"),
    "internal wake deadline is not product text",
  );
});

test("offline state and legacy offline both retain disabled Connect and warning", () => {
  for (const worker of [
    { state: "offline" as const, online: false, heartbeatAt: null },
    { online: false, heartbeatAt: null },
  ]) {
    const html = render(worker);
    assert.ok(html.includes("Offline"));
    assert.ok(html.includes("disabled="));
    assert.ok(html.includes("Queued jobs will wait"));
  }
});

test("verification and browser attention controls remain available in idle mode", () => {
  const worker = { state: "idle" as const, online: false, heartbeatAt: null };
  const verification = render(worker, "verification_required");
  assert.ok(verification.includes("Verify connection"));
  assert.ok(verification.includes("one-time-code"));
  assert.ok(!verification.includes("disabled="));
  assert.ok(
    render(worker, "browser_attention_required").includes(
      "complete the CAPTCHA",
    ),
  );
});
