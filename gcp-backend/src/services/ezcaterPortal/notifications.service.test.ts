import assert from "node:assert/strict";
import { Module } from "node:module";
import test, { type TestContext } from "node:test";

function harness(t: TestContext) {
  type Incident = {
    id: string;
    run_id: string | null;
    kind: string;
    message: string;
    key: string;
    notification_status: string;
    notification_attempts: number;
    resolved_at: string | null;
    acknowledged_at: string | null;
    notification_error?: string | null;
  };
  const state = {
    enabled: true,
    recipients: ["a@example.com"],
    missing: [] as string[],
    blocked: false,
    sendFailure: false,
    connection: {
      status: "verification_required",
      verificationRequestedAt: "2026-09-14T20:00:00Z",
    },
    records: [] as Incident[],
    sent: [] as { recipients: string[]; subject: string; text: string }[],
    queries: [] as string[],
  };
  const pool = {
    query: async (sql: string, p: unknown[] = []) => {
      state.queries.push(sql);
      if (sql.startsWith("SELECT email_enabled"))
        return {
          rows: [{ enabled: state.enabled, recipients: state.recipients }],
        };
      if (sql.startsWith("UPDATE public.ezcater_portal_settings")) {
        state.enabled = Boolean(p[0]);
        state.recipients = p[1] as string[];
        return { rows: [] };
      }
      if (sql.startsWith("INSERT INTO public.ezcater_portal_alerts")) {
        assert.match(
          sql,
          /WHERE ezcater_portal_alerts.resolved_at IS NOT NULL/,
        );
        const existing = state.records.find((r) => r.key === p[4]);
        if (!existing)
          state.records.push({
            id: String(p[0]),
            run_id: p[1] as string | null,
            kind: String(p[2]),
            message: String(p[3]),
            key: String(p[4]),
            notification_status: state.enabled ? "pending" : "local_only",
            notification_attempts: 0,
            resolved_at: null,
            acknowledged_at: null,
          });
        return { rows: [] };
      }
      if (sql.startsWith("SELECT * FROM public.ezcater_portal_alerts")) {
        assert.match(sql, /notification_attempts<3/);
        assert.match(sql, /next_attempt_at<=now\(\)/);
        return {
          rows: state.records.filter(
            (r) =>
              ["pending", "failed"].includes(r.notification_status) &&
              r.notification_attempts < 3 &&
              !r.resolved_at &&
              !r.acknowledged_at,
          ),
        };
      }
      if (sql.includes("SET resolved_at=now()")) {
        for (const r of state.records)
          if (
            [
              "verification_required",
              "connection_failed",
              "reconnect_required",
            ].includes(r.kind)
          )
            r.resolved_at = "now";
        return { rows: [] };
      }
      if (sql.startsWith("UPDATE public.ezcater_portal_alerts")) {
        const r = state.records.find((r) => r.id === p[0]);
        if (r) {
          if (sql.includes("notification_status='sent'")) {
            r.notification_status = "sent";
            r.notification_attempts++;
            r.notification_error = null;
          } else if (sql.includes("notification_status='failed'")) {
            r.notification_status = "failed";
            r.notification_attempts++;
            r.notification_error = "Email delivery failed";
          } else if (sql.includes("notification_error=$2"))
            r.notification_error = String(p[1]);
        }
        return { rows: [] };
      }
      assert.fail("Unexpected notification SQL");
    },
  };
  const mocks: [string, unknown][] = [
    ["../../config/db", { pool }],
    [
      "./connection.service",
      { enabled: () => true, connectionAction: async () => state.connection },
    ],
    [
      "../email/sesSmtp.service",
      {
        missingSesSmtpEnvironment: () => state.missing,
        assertEmailDeliveryAllowed: () => {
          if (state.blocked) throw new Error("blocked");
        },
        sendSesSmtpEmail: async (input: {
          recipients: string[];
          subject: string;
          text: string;
        }) => {
          if (state.sendFailure) throw new Error("private SMTP diagnostic");
          state.sent.push(input);
          return "mail-id";
        },
      },
    ],
  ];
  const ids = [
    ...mocks.map(([n]) => require.resolve(n)),
    require.resolve("./notifications.service"),
  ];
  const old = ids.map((id) => [id, require.cache[id]] as const);
  t.after(() => {
    for (const [id, m] of old) {
      if (m) require.cache[id] = m;
      else delete require.cache[id];
    }
  });
  delete require.cache[require.resolve("./notifications.service")];
  for (const [name, value] of mocks) {
    const id = require.resolve(name);
    const m = new Module(id);
    m.exports = value;
    m.loaded = true;
    require.cache[id] = m;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const api: typeof import("./notifications.service") = require("./notifications.service");
  return { state, api };
}
test("email recipients are normalized and reject header injection or oversized lists", (t) => {
  const { api } = harness(t);
  assert.deepEqual(api.validateRecipients(["A@EXAMPLE.com", "a@example.com"]), [
    "a@example.com",
  ]);
  for (const bad of [
    ["a@example.com\r\nBcc: other@example.com"],
    ["invalid"],
    Array(21).fill("a@example.com"),
  ])
    assert.throws(() => api.validateRecipients(bad));
});
test("missing SMTP credentials are visible and do not consume send attempts", async (t) => {
  const { api, state } = harness(t);
  state.missing = ["SES_SMTP_USERNAME", "SES_SMTP_PASSWORD"];
  assert.equal((await api.notificationSettings()).transportReady, false);
  await api.recordConnectionStatus();
  await api.deliverNotifications();
  assert.equal(state.sent.length, 0);
  assert.equal(state.records[0].notification_attempts, 0);
  assert.match(state.records[0].notification_error!, /SES_SMTP_USERNAME/);
  await assert.rejects(api.queueTestEmail(1), /Email not ready/);
});
test("verification polling creates one incident and delivers to configured recipients once", async (t) => {
  const { api, state } = harness(t);
  await api.recordConnectionStatus();
  await api.recordConnectionStatus();
  assert.equal(state.records.length, 1);
  await api.deliverNotifications();
  await api.deliverNotifications();
  assert.equal(state.sent.length, 1);
  assert.deepEqual(state.sent[0].recipients, ["a@example.com"]);
  assert.equal(state.records[0].notification_status, "sent");
  assert.ok(!state.sent[0].text.includes("verificationRequestedAt"));
});
test("acknowledged incidents and global delivery restrictions prevent email", async (t) => {
  const { api, state } = harness(t);
  await api.recordConnectionStatus();
  state.records[0].acknowledged_at = "now";
  await api.deliverNotifications();
  assert.equal(state.sent.length, 0);
  state.records[0].acknowledged_at = null;
  state.blocked = true;
  await api.deliverNotifications();
  assert.equal(state.sent.length, 0);
  assert.match(state.records[0].notification_error!, /delivery policy/);
});
test("SMTP failure is recorded safely with bounded retries rather than reported sent", async (t) => {
  const { api, state } = harness(t);
  state.sendFailure = true;
  await api.recordConnectionStatus();
  await api.deliverNotifications();
  assert.equal(state.records[0].notification_status, "failed");
  assert.equal(state.records[0].notification_attempts, 1);
  assert.ok(state.queries.some((q) => q.includes("interval '5 minutes'")));
  assert.ok(!JSON.stringify(state.records).includes("private SMTP"));
});
test("test emails are deduplicated within a minute and disabling email prevents delivery", async (t) => {
  const { api, state } = harness(t);
  await api.queueTestEmail(1);
  await api.queueTestEmail(1);
  assert.equal(state.records.length, 1);
  await api.saveNotificationSettings(1, {
    enabled: false,
    recipients: ["b@example.com"],
  });
  await api.deliverNotifications();
  assert.equal(state.sent.length, 0);
  await assert.rejects(
    api.saveNotificationSettings(1, { enabled: true, recipients: [] }),
    /at least one/,
  );
});
