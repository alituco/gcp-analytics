import assert from "node:assert/strict";
import { Module } from "node:module";
import test, { type TestContext } from "node:test";

function harness(t: TestContext) {
  const oldEnv = process.env.APP_ENV;
  process.env.APP_ENV = "staging";
  t.after(() => {
    if (oldEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = oldEnv;
  });
  type Incident = {
    account_key: string;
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
    dunn: {
      enabled: true,
      recipients: ["dunn@example.com"],
      connection: {
        status: "verification_required",
        verificationRequestedAt: "2026-09-14T20:00:00Z",
      },
    },
    records: [] as Incident[],
    sent: [] as { recipients: string[]; subject: string; text: string }[],
    queries: [] as string[],
  };
  const pool = {
    query: async (sql: string, p: unknown[] = []) => {
      state.queries.push(sql);
      const settings = (key: unknown) => {
        assert.ok(key === "rusty_taco" || key === "dunn_brothers");
        return key === "rusty_taco" ? state : state.dunn;
      };
      if (sql.startsWith("INSERT INTO public.ezcater_portal_settings")) {
        settings(p[0]);
        assert.match(sql, /ON CONFLICT\(account_key\) DO NOTHING/);
        return { rows: [] };
      }
      if (sql.startsWith("SELECT email_enabled"))
        return {
          rows: [
            {
              enabled: settings(p[0]).enabled,
              recipients: settings(p[0]).recipients,
            },
          ],
        };
      if (sql.startsWith("UPDATE public.ezcater_portal_settings")) {
        settings(p[3]).enabled = Boolean(p[0]);
        settings(p[3]).recipients = p[1] as string[];
        return { rows: [] };
      }
      if (sql.startsWith("INSERT INTO public.ezcater_portal_alerts")) {
        assert.match(
          sql,
          /WHERE ezcater_portal_alerts.resolved_at IS NOT NULL/,
        );
        assert.match(sql, /ON CONFLICT\(account_key,dedupe_key\)/);
        const existing = state.records.find(
          (r) => r.key === p[4] && r.account_key === p[5],
        );
        if (!existing)
          state.records.push({
            account_key: String(p[5]),
            id: String(p[0]),
            run_id: p[1] as string | null,
            kind: String(p[2]),
            message: String(p[3]),
            key: String(p[4]),
            notification_status: settings(p[5]).enabled
              ? "pending"
              : "local_only",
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
              r.account_key === p[0] &&
              (sql.includes("kind='worker_offline'")
                ? r.kind === "worker_offline"
                : r.kind !== "worker_offline") &&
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
            r.account_key === p[0] &&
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
        if (sql.includes("notification_status='pending'")) {
          for (const r of state.records)
            if (
              r.account_key === p[0] &&
              !r.resolved_at &&
              !r.acknowledged_at &&
              ["local_only", "pending", "failed"].includes(
                r.notification_status,
              )
            ) {
              r.notification_status = "pending";
              r.notification_attempts = 0;
            }
          return { rows: [] };
        }
        const r = state.records.find(
          (r) => r.id === p[0] && r.account_key === p.at(-1),
        );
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
    ["../../../config/db", { pool }],
    [
      "../auth/portalConnection.service",
      {
        enabled: () => true,
        connectionAction: async (accountKey: string) =>
          accountKey === "rusty_taco"
            ? state.connection
            : state.dunn.connection,
      },
    ],
    [
      "../../email/sesSmtp.service",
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
    require.resolve("../jobs/notifications.service"),
  ];
  const old = ids.map((id) => [id, require.cache[id]] as const);
  t.after(() => {
    for (const [id, m] of old) {
      if (m) require.cache[id] = m;
      else delete require.cache[id];
    }
  });
  delete require.cache[require.resolve("../jobs/notifications.service")];
  for (const [name, value] of mocks) {
    const id = require.resolve(name);
    const m = new Module(id);
    m.exports = value;
    m.loaded = true;
    require.cache[id] = m;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const api: typeof import("../jobs/notifications.service") = require("../jobs/notifications.service");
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
test("production emails link to the real site without a staging label", async (t) => {
  const { api, state } = harness(t);
  const oldUrl = process.env.EZCATER_PORTAL_PUBLIC_URL;
  t.after(() => {
    if (oldUrl === undefined) delete process.env.EZCATER_PORTAL_PUBLIC_URL;
    else process.env.EZCATER_PORTAL_PUBLIC_URL = oldUrl;
  });
  process.env.APP_ENV = "production";
  process.env.EZCATER_PORTAL_PUBLIC_URL = "https://analytics.example.com";
  await api.recordConnectionStatus("rusty_taco");
  await api.deliverNotifications("rusty_taco");
  assert.equal(state.sent.length, 1);
  assert.ok(!state.sent[0].subject.toLowerCase().includes("staging"));
  assert.ok(!state.sent[0].text.includes("localhost"));
  assert.ok(
    state.sent[0].text.includes(
      "https://analytics.example.com/admin/ezcater-connection?account=rusty_taco",
    ),
  );
});
test("offline monitor and scraper own separate alert queues without duplicate sends", async (t) => {
  const { api, state } = harness(t);
  await api.createNotification(
    "rusty_taco",
    "worker_offline",
    "Worker offline",
    null,
    "worker:offline",
  );
  await api.createNotification(
    "rusty_taco",
    "worker_offline",
    "Worker offline",
    null,
    "worker:offline",
  );
  await api.recordConnectionStatus("rusty_taco");
  await api.deliverNotifications("rusty_taco", true);
  await api.deliverNotifications("rusty_taco", true);
  assert.equal(state.sent.length, 1);
  await api.deliverNotifications("rusty_taco");
  assert.equal(state.sent.length, 2);
});
test("missing SMTP credentials are visible and do not consume send attempts", async (t) => {
  const { api, state } = harness(t);
  state.missing = ["SES_SMTP_USERNAME", "SES_SMTP_PASSWORD"];
  assert.equal(
    (await api.notificationSettings("rusty_taco")).transportReady,
    false,
  );
  await api.recordConnectionStatus("rusty_taco");
  await api.deliverNotifications("rusty_taco");
  assert.equal(state.sent.length, 0);
  assert.equal(state.records[0].notification_attempts, 0);
  assert.match(state.records[0].notification_error!, /SES_SMTP_USERNAME/);
  await assert.rejects(api.queueTestEmail("rusty_taco", 1), /Email not ready/);
});
test("verification polling creates one incident and delivers to configured recipients once", async (t) => {
  const { api, state } = harness(t);
  await api.recordConnectionStatus("rusty_taco");
  await api.recordConnectionStatus("rusty_taco");
  assert.equal(state.records.length, 1);
  await api.deliverNotifications("rusty_taco");
  await api.deliverNotifications("rusty_taco");
  assert.equal(state.sent.length, 1);
  assert.deepEqual(state.sent[0].recipients, ["a@example.com"]);
  assert.equal(state.records[0].notification_status, "sent");
  assert.ok(!state.sent[0].text.includes("verificationRequestedAt"));
});
test("acknowledged incidents and global delivery restrictions prevent email", async (t) => {
  const { api, state } = harness(t);
  await api.recordConnectionStatus("rusty_taco");
  state.records[0].acknowledged_at = "now";
  await api.deliverNotifications("rusty_taco");
  assert.equal(state.sent.length, 0);
  state.records[0].acknowledged_at = null;
  state.blocked = true;
  await api.deliverNotifications("rusty_taco");
  assert.equal(state.sent.length, 0);
  assert.match(state.records[0].notification_error!, /delivery policy/);
});
test("SMTP failure is recorded safely with bounded retries rather than reported sent", async (t) => {
  const { api, state } = harness(t);
  state.sendFailure = true;
  await api.recordConnectionStatus("rusty_taco");
  await api.deliverNotifications("rusty_taco");
  assert.equal(state.records[0].notification_status, "failed");
  assert.equal(state.records[0].notification_attempts, 1);
  assert.ok(state.queries.some((q) => q.includes("interval '5 minutes'")));
  assert.ok(!JSON.stringify(state.records).includes("private SMTP"));
});
test("test emails are deduplicated within a minute and disabling email prevents delivery", async (t) => {
  const { api, state } = harness(t);
  await api.queueTestEmail("rusty_taco", 1);
  await api.queueTestEmail("rusty_taco", 1);
  assert.equal(state.records.length, 1);
  await api.saveNotificationSettings("rusty_taco", 1, {
    enabled: false,
    recipients: ["b@example.com"],
  });
  await api.deliverNotifications("rusty_taco");
  assert.equal(state.sent.length, 0);
  await assert.rejects(
    api.saveNotificationSettings("rusty_taco", 1, {
      enabled: true,
      recipients: [],
    }),
    /at least one/,
  );
});

test("matching connection incidents remain separate and email only their account recipients", async (t) => {
  const { api, state } = harness(t);
  await api.recordConnectionStatus("rusty_taco");
  await api.recordConnectionStatus("dunn_brothers");
  await api.recordConnectionStatus("dunn_brothers");
  assert.equal(state.records.length, 2);
  await api.deliverNotifications("dunn_brothers");
  assert.equal(state.sent.length, 1);
  assert.deepEqual(state.sent[0].recipients, ["dunn@example.com"]);
  assert.match(state.sent[0].subject, /Dunn Brothers/);
  assert.match(state.sent[0].text, /account=dunn_brothers/);
  assert.equal(
    state.records.find((r) => r.account_key === "rusty_taco")!
      .notification_status,
    "pending",
  );
  state.connection.status = "connected";
  await api.recordConnectionStatus("rusty_taco");
  assert.equal(
    state.records.find((r) => r.account_key === "rusty_taco")!.resolved_at,
    "now",
  );
  assert.equal(
    state.records.find((r) => r.account_key === "dunn_brothers")!.resolved_at,
    null,
  );
});

test("enabling Dunn email requeues only Dunn alerts and preserves Rusty recipients", async (t) => {
  const { api, state } = harness(t);
  state.enabled = false;
  state.dunn.enabled = false;
  await api.recordConnectionStatus("rusty_taco");
  await api.recordConnectionStatus("dunn_brothers");
  await api.saveNotificationSettings("dunn_brothers", 1, {
    enabled: true,
    recipients: ["new-dunn@example.com"],
  });
  assert.deepEqual(state.recipients, ["a@example.com"]);
  assert.equal(state.enabled, false);
  assert.equal(
    state.records.find((r) => r.account_key === "rusty_taco")!
      .notification_status,
    "local_only",
  );
  assert.equal(
    state.records.find((r) => r.account_key === "dunn_brothers")!
      .notification_status,
    "pending",
  );
  await api.deliverNotifications("dunn_brothers");
  assert.deepEqual(state.sent[0].recipients, ["new-dunn@example.com"]);
});
