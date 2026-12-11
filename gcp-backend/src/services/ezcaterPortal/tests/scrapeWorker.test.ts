import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { Module } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { FinancialImportResult } from "../financials/paymentStorage.service";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const SNAPSHOT_RUN = "20260914T190000Z-abcdef12";
const SOURCE_SNAPSHOT_ID = "22222222-2222-4222-8222-222222222222";
const PORTAL_TIMEOUT_SQL =
  "SET LOCAL idle_in_transaction_session_timeout = '15min'";
type Payment = {
  run_id: string;
  payment_id: string;
  status: string;
  snapshot_path: string | null;
  source_snapshot_id: string | null;
  order_count: number;
  error: string | null;
};
type Run = {
  id: string;
  account_key: string;
  status: string;
  trigger: string;
  start: string;
  finish: string;
  through: string | null;
  payment_count: number | null;
  completed_payments: number;
  order_count: number;
  error: string | null;
  dry_run?: boolean;
};

/** Stateful orchestration double; no pg import or database configuration loads. */
class FakeDatabase {
  run: Run = {
    id: RUN_ID,
    account_key: "rusty_taco",
    status: "running",
    trigger: "manual",
    start: "2026-09-08",
    finish: "2026-09-08",
    through: "2026-09-08",
    payment_count: 1,
    completed_payments: 0,
    order_count: 0,
    error: null,
  };
  payments: Payment[] = [];
  queuedRuns: {
    id: string;
    accountKey: string;
    start: string;
    end: string;
    trigger: string;
    dryRun: boolean;
    notBefore: unknown;
    slot?: string;
  }[] = [];
  schedules = new Map<
    string,
    {
      enabled: boolean;
      weekday: number;
      timeLocal: string;
      timezone: string;
      cursor: string;
      dryRunSchedule?: {
        enabled: boolean;
        weekday: number;
        timeLocal: string;
        timezone: string;
      };
      dryRunCursor?: string;
    }
  >(
    ["mooyah", "rusty_taco", "dunn_brothers"].map((key) => [
      key,
      {
        enabled: false,
        weekday: 1,
        timeLocal: "10:00",
        timezone: "America/Phoenix",
        cursor: "2026-09-07",
      },
    ]),
  );
  statements: { sql: string; params: unknown[] }[] = [];
  alerts: unknown[][] = [];
  sourceValidation = new Map<string, string>();
  releases = 0;
  clients: {
    statements: string[];
    inTransaction: boolean;
    released: boolean;
  }[] = [];
  lockAvailable = true;
  failSql: RegExp | null = null;
  private beforeTransaction: { run: Run; payments: Payment[] } | undefined;
  pool = {
    query: (sql: string, params?: unknown[]) => this.query(sql, params),
    connect: async () => {
      const client = {
        statements: [] as string[],
        inTransaction: false,
        released: false,
      };
      this.clients.push(client);
      return {
        query: async (sql: string, params?: unknown[]) => {
          client.statements.push(sql);
          if (sql === "BEGIN") client.inTransaction = true;
          if (
            sql.startsWith("SELECT pg_try_advisory_xact_lock") ||
            sql === "SELECT 1" ||
            sql === PORTAL_TIMEOUT_SQL
          )
            assert.equal(
              client.inTransaction,
              true,
              "transaction lock and leader heartbeat use a pinned transaction",
            );
          const result = await this.query(sql, params);
          if (sql === "COMMIT" || sql === "ROLLBACK")
            client.inTransaction = false;
          return result;
        },
        on: () => undefined,
        release: () => {
          this.releases++;
          client.released = true;
        },
      };
    },
  };

  async query(
    rawSql: string,
    params: unknown[] = [],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    const sql = rawSql.replace(/\s+/g, " ").trim();
    this.statements.push({ sql, params });
    if (this.failSql?.test(sql)) throw new Error("simulated database failure");
    const result = (
      rows: Record<string, unknown>[] = [],
      rowCount = rows.length,
    ) => ({ rows, rowCount });
    if (sql === "BEGIN") {
      this.beforeTransaction = structuredClone({
        run: this.run,
        payments: this.payments,
      });
      return result();
    }
    if (sql === "COMMIT") {
      this.beforeTransaction = undefined;
      return result();
    }
    if (sql === "ROLLBACK") {
      if (this.beforeTransaction) {
        this.run = this.beforeTransaction.run;
        this.payments = this.beforeTransaction.payments;
      }
      this.beforeTransaction = undefined;
      return result();
    }
    if (sql.startsWith("SELECT pg_try_advisory_xact_lock"))
      return result([{ acquired: this.lockAvailable }]);
    if (sql.startsWith("SELECT pg_advisory_xact_lock")) return result();
    if (sql === PORTAL_TIMEOUT_SQL) return result();
    if (sql === "SELECT 1") return result([{ value: 1 }]);
    if (
      sql ===
      "SELECT id FROM public.ezcater_portal_runs WHERE account_key=$1 AND status='needs_verification'"
    )
      return result(
        this.run.account_key === params[0] &&
          this.run.status === "needs_verification"
          ? [{ id: this.run.id }]
          : [],
      );
    if (sql.startsWith("SELECT enabled,weekday,time_local"))
      return result([{ ...this.schedules.get(String(params[0])) }]);
    if (sql.startsWith("SELECT * FROM public.ezcater_portal_settings")) {
      const row = this.schedules.get(String(params[0]))!;
      return result([
        {
          ...row,
          time_local: row.timeLocal,
          schedule_cursor: row.cursor,
          dry_run_schedule: row.dryRunSchedule,
          dry_run_schedule_cursor: row.dryRunCursor,
        },
      ]);
    }
    if (sql.startsWith("UPDATE public.ezcater_portal_settings SET enabled=")) {
      Object.assign(this.schedules.get(String(params[6]))!, {
        enabled: params[0],
        weekday: params[1],
        timeLocal: params[2],
        timezone: params[3],
        cursor: params[4],
      });
      return result();
    }
    if (
      sql.startsWith(
        "UPDATE public.ezcater_portal_settings SET dry_run_schedule=",
      )
    ) {
      Object.assign(this.schedules.get(String(params[2]))!, {
        dryRunSchedule: JSON.parse(String(params[0])),
        dryRunCursor: params[1],
      });
      return result();
    }
    if (
      sql.startsWith(
        "UPDATE public.ezcater_portal_settings SET dry_run_schedule_cursor=",
      )
    ) {
      this.schedules.get(String(params[1]))!.dryRunCursor = String(params[0]);
      return result();
    }
    if (
      sql.startsWith(
        "UPDATE public.ezcater_portal_settings SET schedule_cursor=",
      )
    ) {
      this.schedules.get(String(params[1]))!.cursor = String(params[0]);
      return result([], 1);
    }
    if (sql.startsWith("INSERT INTO public.ezcater_portal_runs")) {
      const scheduled = sql.includes("schedule_slot");
      const run = {
        id: String(params[0]),
        accountKey: String(scheduled ? params[4] : params[8]),
        start: String(scheduled ? params[1] : params[2]),
        end: String(scheduled ? params[2] : params[3]),
        trigger: scheduled ? "scheduled" : String(params[1]),
        dryRun: Boolean(params[5]),
        notBefore: scheduled ? null : params[6],
        ...(scheduled ? { slot: String(params[3]) } : {}),
      };
      if (scheduled)
        assert.match(sql, /ON CONFLICT\(account_key,schedule_slot,dry_run\)/);
      if (
        !scheduled ||
        !this.queuedRuns.some(
          (r) =>
            r.accountKey === run.accountKey &&
            r.slot === run.slot &&
            r.dryRun === run.dryRun,
        )
      )
        this.queuedRuns.push(run);
      return result([], 1);
    }
    if (
      sql.startsWith("INSERT INTO public.ezcater_portal_worker") ||
      sql.startsWith("UPDATE public.ezcater_portal_worker")
    )
      return result([], 1);
    if (sql.startsWith("SELECT * FROM public.ezcater_portal_alerts"))
      return result();
    if (sql.startsWith("SELECT *,start_date::text"))
      return result([{ ...this.run }]);
    if (sql.startsWith("SELECT id FROM public.ezcater_portal_runs")) {
      if (sql.includes("ORDER BY created_at")) {
        assert.match(sql, /account_key=\$6/);
        const existing = this.queuedRuns.find(
          (r) =>
            r.accountKey === params[5] &&
            r.start === params[0] &&
            r.end === params[1] &&
            r.trigger === params[2] &&
            r.dryRun === params[3] &&
            r.notBefore === params[4],
        );
        return result(existing ? [{ id: existing.id }] : []);
      }
      assert.match(sql, /FOR UPDATE$/);
      return result(
        this.run.account_key === params[1] &&
          ["failed", "needs_review", "needs_verification"].includes(
            this.run.status,
          )
          ? [{ id: RUN_ID }]
          : [],
      );
    }
    if (
      sql.startsWith("UPDATE public.ezcater_portal_runs SET status='cancelled'")
    ) {
      if (
        this.run.account_key !== params[1] ||
        this.run.id !== params[0] ||
        !this.run.dry_run ||
        this.run.status !== "queued"
      )
        return result();
      this.run.status = "cancelled";
      return result([{ id: this.run.id }]);
    }
    if (
      sql.startsWith("UPDATE public.ezcater_portal_runs SET payment_count=")
    ) {
      this.run.payment_count = this.payments.length;
      return result([], 1);
    }
    if (sql.startsWith("SELECT * FROM public.ezcater_portal_run_payments")) {
      assert.match(sql, /status NOT IN \('imported','validated'\)/);
      return result(
        this.payments
          .filter((p) => !["imported", "validated"].includes(p.status))
          .map((p) => ({ ...p }))
          .sort((a, b) => a.payment_id.localeCompare(b.payment_id)),
      );
    }
    if (
      sql.startsWith(
        "UPDATE public.ezcater_portal_run_payments SET source_snapshot_id=",
      )
    ) {
      const item = this.payments.find((p) => p.payment_id === params[1]);
      assert.ok(item);
      item.source_snapshot_id = String(params[2]);
      return result([], 1);
    }
    if (
      sql.startsWith(
        "UPDATE public.ezcater_portal_run_payments SET status='pending'",
      )
    ) {
      assert.match(sql, /status IN \('failed','needs_review'\)/);
      for (const p of this.payments)
        if (["failed", "needs_review"].includes(p.status)) {
          p.status = "pending";
          p.snapshot_path = null;
          p.error = null;
        }
      return result([], 1);
    }
    if (
      sql.startsWith("UPDATE public.ezcater_portal_run_payments SET status=")
    ) {
      const item = this.payments.find((p) => p.payment_id === params[1]);
      assert.ok(item, "updates only a known run payment");
      if (sql.includes("status=$4")) {
        item.status = String(params[3]);
        item.order_count = Number(params[2]);
        item.error = null;
      } else if (sql.includes("status='downloaded'")) {
        item.status = "downloaded";
        item.snapshot_path = String(params[2]);
        item.source_snapshot_id = null;
        item.error = params[3] === null ? null : String(params[3]);
      } else if (sql.includes("status='needs_review'")) {
        item.status = "needs_review";
        item.error = sql.includes("error=$3") ? String(params[2]) : "review";
        if (sql.includes("snapshot_path=$3"))
          item.snapshot_path = String(params[2]);
      } else assert.fail(`Unexpected child update: ${sql}`);
      return result([], 1);
    }
    if (
      sql.startsWith(
        "UPDATE public.ezcater_portal_runs SET completed_payments=",
      )
    ) {
      assert.match(
        sql,
        /count\(\*\) FILTER\(WHERE status IN \('imported','validated'\)\)/,
      );
      assert.match(
        sql,
        /sum\(order_count\) FILTER\(WHERE status IN \('imported','validated'\)\)/,
      );
      const imported = this.payments.filter((p) =>
        ["imported", "validated"].includes(p.status),
      );
      this.run.completed_payments = imported.length;
      this.run.order_count = imported.reduce(
        (sum, p) => sum + p.order_count,
        0,
      );
      return result([], 1);
    }
    if (
      sql.startsWith("UPDATE public.ezcater_portal_runs SET status='succeeded'")
    ) {
      assert.match(sql, /completed_payments=payment_count/);
      if (this.run.completed_payments !== this.run.payment_count)
        return result();
      this.run.status = "succeeded";
      this.run.error = null;
      return result([{ id: RUN_ID }]);
    }
    if (
      sql.startsWith("UPDATE public.ezcater_portal_runs SET status='queued'")
    ) {
      if (
        sql.includes("WHERE status='running'") &&
        this.run.status !== "running"
      )
        return result();
      this.run.status = "queued";
      this.run.error = null;
      return result([], 1);
    }
    if (
      sql.startsWith("UPDATE public.ezcater_portal_runs SET status='running'")
    ) {
      if (this.run.status !== "queued") return result();
      this.run.status = "running";
      return result([{ id: RUN_ID }]);
    }
    if (sql.startsWith("UPDATE public.ezcater_portal_runs SET status=$2")) {
      this.run.status = String(params[1]);
      this.run.error = String(params[2]);
      return result([], 1);
    }
    if (sql.startsWith("INSERT INTO public.ezcater_portal_alerts")) {
      this.alerts.push(params);
      return result([], 1);
    }
    if (sql.startsWith("UPDATE public.ezcater_portal_alerts SET resolved_at="))
      return result([], 1);
    if (
      sql.startsWith(
        "UPDATE public.ezcater_portal_source_snapshots SET validation_status=",
      )
    ) {
      this.sourceValidation.set(
        String(params[0]),
        sql.includes("validation_status='matched'")
          ? "matched"
          : "needs_review",
      );
      return result([], 1);
    }
    if (sql.startsWith("SELECT id,status,start_date::text"))
      return result([{ ...this.run }]);
    if (sql.startsWith("SELECT payment_id AS id,status,order_count AS orders"))
      return result(
        this.payments.map((p) => ({
          id: p.payment_id,
          status: p.status,
          orders: p.order_count,
        })),
      );
    if (sql.startsWith("SELECT COALESCE(sum(payment_amount),0)"))
      return result([{ total: "12.34" }]);
    if (sql.startsWith("UPDATE public.ezcater_portal_runs SET result="))
      return result([], 1);
    assert.fail(`Unexpected orchestration SQL: ${sql}`);
  }
}

async function harness(t: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), "ezcater-runner-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const db = new FakeDatabase();
  const portalCalls: {
    accountKey: string;
    action: string;
    input: Record<string, unknown>;
  }[] = [];
  const imports: string[] = [];
  const importOptions: {
    accountKey: string;
    validateOnly?: boolean;
    sourceSnapshotId?: string;
  }[] = [];
  const archives: {
    accountKey: string;
    folder: string;
    paymentId: string;
    runId?: string;
  }[] = [];
  const notificationChecks: string[] = [];
  const notificationChecksAtImport: number[] = [];
  const settingsSeeds: string[] = [];
  const events: string[] = [];
  const state = {
    connection: "disconnected",
    importFailure: null as Error | null,
    portalFailure: null as Error | null,
    importOrderCount: 3,
    archiveEnabled: false,
    archiveFailure: null as Error | null,
    reconciliationStatus: "matched",
    scrapeError: null as {
      error: string;
      errorKind: string;
      status?: string;
    } | null,
  };
  const freshDirectory = path.join(
    directory,
    "accounts",
    "rusty_taco",
    "payments",
    "102",
    SNAPSHOT_RUN,
  );
  await mkdir(freshDirectory, { recursive: true });
  await writeFile(
    path.join(freshDirectory, "manifest.json"),
    JSON.stringify({ paymentId: "102" }),
  );

  // Replace dependencies before loading either production module. In particular,
  // config/db never executes, so tests cannot load credentials or create a pool.
  const replacements: [string, Record<string, unknown>][] = [
    ["../../../config/db", { pool: db.pool }],
    [
      "../config/accounts",
      {
        getPortalAccount: (key: string) => {
          if (!["mooyah", "rusty_taco", "dunn_brothers"].includes(key))
            throw new Error("Choose a configured ezCater account.");
          return {
            key,
            label:
              key === "mooyah"
                ? "Mooyah"
                : key === "rusty_taco"
                  ? "Rusty Taco"
                  : "Dunn Brothers",
            brandKey: key,
            expectedPortalAccountId:
              key === "mooyah"
                ? "945902"
                : key === "rusty_taco"
                  ? "943610"
                  : "945312",
          };
        },
        listPortalAccounts: () => [
          { key: "rusty_taco" },
          { key: "dunn_brothers" },
        ],
        accountStorage: (key: string) => path.join(directory, "accounts", key),
        legacyStorageRoot: () => directory,
      },
    ],
    [
      "../jobs/notifications.service",
      {
        createNotification: async (
          accountKey: string,
          kind: string,
          message: string,
          runId: string | null,
          key: string,
        ) => {
          db.alerts.push([null, runId, kind, message, key, accountKey]);
        },
        notificationSettings: async () => ({
          enabled: false,
          recipients: [],
          transportReady: false,
        }),
        ensureAccountSettings: async (accountKey: string) => {
          settingsSeeds.push(accountKey);
        },
        recordConnectionStatus: async () => {},
        deliverNotifications: async (accountKey: string) => {
          notificationChecks.push(accountKey);
        },
      },
    ],
    [
      "../auth/portalConnection.service",
      {
        enabled: () => true,
        connectionAction: async (
          accountKey: string,
          _actor: number,
          action: string,
          input: Record<string, unknown> = {},
        ) => {
          // Ticks inspect queued login state; keep the scrape-call assertions separate.
          if (action === "login_tick") return { status: state.connection };
          portalCalls.push({ accountKey, action, input });
          if (state.portalFailure) throw state.portalFailure;
          if (action === "status") return { status: state.connection };
          if (action === "recover") return { status: "connecting" };
          if (action === "scrape") {
            assert.equal(input.paymentId, "102");
            return {
              status: "connected",
              runId: SNAPSHOT_RUN,
              reconciliation: { status: state.reconciliationStatus },
              ...state.scrapeError,
            };
          }
          assert.fail(`Unexpected portal action: ${action}`);
        },
      },
    ],
    [
      "../financials/paymentStorage.service",
      {
        importFinancialSnapshot: async (
          folder: string,
          options: {
            accountKey: string;
            validateOnly?: boolean;
            sourceSnapshotId?: string;
          },
        ): Promise<FinancialImportResult> => {
          imports.push(folder);
          notificationChecksAtImport.push(notificationChecks.length);
          importOptions.push(options);
          events.push("import");
          if (state.importFailure) throw state.importFailure;
          return {
            accountKey: options.accountKey,
            paymentId: "102",
            orderCount: state.importOrderCount,
            adSpendCount: 0,
            paymentAmount: "12.34",
          };
        },
        listFinancialPayments: async () => [],
      },
    ],
    [
      "../financials/sourceArchive.service",
      {
        isSourceArchiveEnabled: () => state.archiveEnabled,
        archiveSourceSnapshot: async (
          folder: string,
          options: { accountKey: string; paymentId: string; runId?: string },
        ) => {
          archives.push({ folder, ...options });
          events.push("archive");
          if (state.archiveFailure) throw state.archiveFailure;
          return {
            id: SOURCE_SNAPSHOT_ID,
            uploadStatus: "uploaded",
            validationStatus: state.reconciliationStatus,
          };
        },
      },
    ],
    [
      "../../email/sesSmtp.service",
      {
        sendSesSmtpEmail: async () =>
          assert.fail("Tests must never send email"),
      },
    ],
  ];
  const moduleNames = [
    ...replacements.map(([name]) => name),
    "../jobs/portalOperations.service",
    "../jobs/scrapeWorker.service",
    "../../../repositories/ezcaterJobs.repo",
    "../jobs/legacySnapshots.service",
    "../financials/snapshotValidation.service",
  ];
  const oldCache = new Map(
    moduleNames.map((name) => {
      const id = require.resolve(name);
      return [id, require.cache[id]];
    }),
  );
  t.after(() => {
    for (const [id, value] of oldCache) {
      if (value) require.cache[id] = value;
      else delete require.cache[id];
    }
  });
  for (const name of [
    "../jobs/portalOperations.service",
    "../jobs/scrapeWorker.service",
    "../../../repositories/ezcaterJobs.repo",
    "../jobs/legacySnapshots.service",
    "../financials/snapshotValidation.service",
  ])
    delete require.cache[require.resolve(name)];
  for (const [name, value] of replacements) {
    const id = require.resolve(name),
      replacement = new Module(id);
    replacement.filename = id;
    replacement.loaded = true;
    if (name === "../financials/paymentStorage.service") {
      // Exercise the real account/path validation with our isolated account roots.
      // Financial imports stay mocked, so no database module or credentials load.
      delete require.cache[id];
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const validators: typeof import("../financials/paymentStorage.service") = require("../financials/paymentStorage.service");
      replacement.exports = {
        ...value,
        snapshotAccountPath: validators.snapshotAccountPath,
        assertSnapshotAccount: validators.assertSnapshotAccount,
      };
    } else replacement.exports = value;
    require.cache[id] = replacement;
  }
  // Load synchronously only after replacing dependency caches; dynamic imports
  // can retain previously loaded ESM namespaces between these isolated cases.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const runner: typeof import("../jobs/scrapeWorker.service") = require("../jobs/scrapeWorker.service");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const jobs: typeof import("../jobs/portalOperations.service") = require("../jobs/portalOperations.service");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const validation: typeof import("../financials/snapshotValidation.service") = require("../financials/snapshotValidation.service");
  async function checkpoint(
    paymentId = "102",
    manifestPaymentId = paymentId,
    accountKey?: string,
  ) {
    const folder = path.join(directory, "saved", paymentId);
    await mkdir(folder, { recursive: true });
    await writeFile(
      path.join(folder, "manifest.json"),
      JSON.stringify({
        paymentId: manifestPaymentId,
        ...(accountKey ? { accountKey } : {}),
      }),
    );
    return folder;
  }
  return {
    db,
    state,
    portalCalls,
    imports,
    importOptions,
    archives,
    events,
    notificationChecks,
    notificationChecksAtImport,
    settingsSeeds,
    directory,
    runner,
    jobs,
    validation,
    checkpoint,
    freshDirectory,
  };
}

function payment(
  id: string,
  status: string,
  folder: string | null,
  orderCount = 0,
): Payment {
  return {
    run_id: RUN_ID,
    payment_id: id,
    status,
    snapshot_path: folder,
    source_snapshot_id: null,
    order_count: orderCount,
    error: null,
  };
}

test(
  "a saved downloaded checkpoint imports without a portal connection or new verification",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [payment("102", "downloaded", folder)];
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "succeeded");
    assert.equal(h.db.run.completed_payments, 1);
    assert.equal(h.db.run.order_count, 3);
    assert.deepEqual(h.imports, [folder]);
    assert.deepEqual(h.portalCalls, []);
    assert.equal(h.db.alerts.length, 0);
  },
);

test(
  "invalid saved evidence pauses for review and resume fetches fresh evidence",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [
      payment("101", "imported", null, 7),
      payment("102", "downloaded", folder, 99),
    ];
    h.state.importFailure = new Error(
      "Invalid ezCater financial snapshot: independent financial sums do not match",
    );
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "needs_review");
    assert.equal(h.db.payments[1].status, "needs_review");
    assert.equal(h.db.payments[1].snapshot_path, folder);
    assert.equal(h.db.run.completed_payments, 1);
    assert.equal(h.db.run.order_count, 7);
    assert.equal(h.db.alerts.length, 1);
    assert.equal(h.portalCalls.length, 0);

    assert.deepEqual(await h.jobs.resumeRun("rusty_taco", RUN_ID), {
      runId: RUN_ID,
    });
    assert.equal(h.db.run.status, "queued");
    assert.equal(h.db.payments[1].status, "pending");
    assert.equal(h.db.payments[1].snapshot_path, null);
    assert.equal(h.db.payments[0].status, "imported");
    h.db.run.status = "running";
    h.state.connection = "connected";
    h.state.importFailure = null;
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "succeeded");
    assert.deepEqual(h.imports, [folder, h.freshDirectory]);
    assert.deepEqual(
      h.portalCalls.map((call) => call.action),
      ["status", "scrape"],
    );
    assert.equal(h.db.run.completed_payments, 2);
    assert.equal(h.db.run.order_count, 10);
  },
);

test(
  "missing food-item detail shows a safe count and still pauses without importing",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [
      payment("101", "imported", null, 7),
      payment("102", "downloaded", folder, 99),
    ];
    h.db.payments[1].source_snapshot_id = SOURCE_SNAPSHOT_ID;
    h.state.importFailure = new h.validation.MissingFoodItemDetailsError(13);
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "needs_review");
    assert.equal(h.db.payments[1].status, "needs_review");
    assert.equal(h.db.payments[1].snapshot_path, folder);
    assert.equal(h.db.sourceValidation.get(SOURCE_SNAPSHOT_ID), "needs_review");
    assert.equal(h.db.run.completed_payments, 1);
    assert.equal(h.db.run.order_count, 7);
    assert.equal(
      h.db.run.error,
      "Payment 102: the saved capture reports missing food-item details for 13 paid orders. Import is paused; previously verified data was retained.",
    );
    assert.equal(h.db.alerts.length, 1);
    assert.deepEqual(h.portalCalls, []);
  },
);

test(
  "untyped validation errors never expose vendor payloads or guess a food-detail diagnosis",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [payment("102", "downloaded", folder)];
    h.state.importFailure = new Error(
      "Invalid ezCater financial snapshot: missing food-item details; private-vendor-payload",
    );
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "needs_review");
    assert.equal(h.db.run.completed_payments, 0);
    assert.equal(
      h.db.run.error,
      "Payment 102: saved snapshot is invalid or older than the imported data. Resume to fetch a fresh snapshot; verified data was retained.",
    );
    assert.doesNotMatch(h.db.run.error ?? "", /private-vendor-payload/);
  },
);

test(
  "a stale checkpoint is not marked imported and cannot bypass financial storage protection",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [
      payment("101", "imported", null, 7),
      payment("102", "downloaded", folder, 99),
    ];
    h.state.importFailure = new Error("Stale ezCater financial snapshot");
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "needs_review");
    assert.equal(h.db.payments[1].status, "needs_review");
    assert.equal(h.db.run.completed_payments, 1);
    assert.equal(h.db.run.order_count, 7);
    assert.deepEqual(h.imports, [folder]);
    assert.deepEqual(h.portalCalls, []);
    assert.equal(
      h.db.statements.some(({ sql }) =>
        /(?:INSERT INTO|UPDATE|DELETE FROM) public\.ezcater_portal_payments\b/.test(
          sql,
        ),
      ),
      false,
    );
    assert.equal(
      h.db.statements.some(({ sql }) =>
        /status='imported',order_count=/.test(sql),
      ),
      false,
    );
  },
);

test(
  "wrong-payment evidence is rejected before invoking the financial importer",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint("102", "999");
    h.db.payments = [payment("102", "downloaded", folder)];
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "needs_review");
    assert.equal(h.db.payments[0].status, "needs_review");
    assert.deepEqual(h.imports, []);
    assert.deepEqual(h.portalCalls, []);
  },
);

test(
  "database failures retain downloaded evidence and resume retries it without login",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [payment("102", "downloaded", folder)];
    h.state.importFailure = new Error("simulated database outage");
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "failed");
    assert.equal(h.db.payments[0].status, "downloaded");
    assert.equal(h.db.run.completed_payments, 0);
    await h.jobs.resumeRun("rusty_taco", RUN_ID);
    assert.equal(h.db.payments[0].snapshot_path, folder);
    assert.equal(h.db.payments[0].status, "downloaded");
    h.db.run.status = "running";
    h.state.importFailure = null;
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "succeeded");
    assert.deepEqual(h.imports, [folder, folder]);
    assert.deepEqual(h.portalCalls, []);
  },
);

test(
  "real runs archive downloaded evidence before import and link both records",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [payment("102", "downloaded", folder)];
    h.state.archiveEnabled = true;
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "succeeded");
    assert.deepEqual(h.events, ["archive", "import"]);
    assert.deepEqual(h.archives, [
      { accountKey: "rusty_taco", folder, paymentId: "102", runId: RUN_ID },
    ]);
    assert.equal(h.db.payments[0].source_snapshot_id, SOURCE_SNAPSHOT_ID);
    assert.deepEqual(h.importOptions, [
      {
        accountKey: "rusty_taco",
        validateOnly: false,
        sourceSnapshotId: SOURCE_SNAPSHOT_ID,
      },
    ]);
    assert.equal(h.db.sourceValidation.get(SOURCE_SNAPSHOT_ID), "matched");
    assert.deepEqual(h.portalCalls, []);
  },
);

test(
  "upload failures preserve downloaded evidence and retry without importing or revealing errors",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [payment("102", "downloaded", folder)];
    h.state.archiveEnabled = true;
    h.state.archiveFailure = new Error("private credential or signed URL");
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "failed");
    assert.match(h.db.run.error!, /source archive failed/);
    assert.equal(
      JSON.stringify(h.db.alerts).includes("private credential"),
      false,
    );
    assert.equal(h.db.payments[0].status, "downloaded");
    assert.equal(h.db.payments[0].snapshot_path, folder);
    assert.equal(h.db.payments[0].source_snapshot_id, null);
    assert.deepEqual(h.imports, []);
    await h.jobs.resumeRun("rusty_taco", RUN_ID);
    h.db.run.status = "running";
    h.state.archiveFailure = null;
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "succeeded");
    assert.deepEqual(
      h.archives.map((a) => a.folder),
      [folder, folder],
    );
    assert.deepEqual(h.imports, [folder]);
    assert.deepEqual(h.portalCalls, []);
  },
);

test(
  "unmatched fresh snapshots are archived and linked before pausing for review",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    h.db.payments = [payment("102", "pending", null)];
    h.state.archiveEnabled = true;
    h.state.connection = "connected";
    h.state.reconciliationStatus = "needs_review";
    h.state.importFailure = new Error(
      "Invalid ezCater financial snapshot: incomplete order evidence",
    );
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "needs_review");
    assert.equal(h.db.payments[0].status, "needs_review");
    assert.equal(h.db.payments[0].snapshot_path, h.freshDirectory);
    assert.equal(h.db.payments[0].source_snapshot_id, SOURCE_SNAPSHOT_ID);
    assert.deepEqual(h.events, ["archive", "import"]);
    assert.deepEqual(h.imports, [h.freshDirectory]);
    assert.equal(h.db.sourceValidation.get(SOURCE_SNAPSHOT_ID), "needs_review");
  },
);

test(
  "independent validation failure changes an archived manifest's matched status to needs review",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [payment("102", "downloaded", folder)];
    h.state.archiveEnabled = true;
    h.state.importFailure = new Error(
      "Invalid ezCater financial snapshot: source sum mismatch",
    );
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "needs_review");
    assert.equal(h.db.sourceValidation.get(SOURCE_SNAPSHOT_ID), "needs_review");
    assert.equal(h.db.payments[0].source_snapshot_id, SOURCE_SNAPSHOT_ID);
  },
);

test(
  "database import retry revalidates the archive and preserves its checkpoint link",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [payment("102", "downloaded", folder)];
    h.state.archiveEnabled = true;
    h.state.importFailure = new Error("database outage");
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "failed");
    assert.equal(h.db.payments[0].source_snapshot_id, SOURCE_SNAPSHOT_ID);
    await h.jobs.resumeRun("rusty_taco", RUN_ID);
    h.db.run.status = "running";
    h.state.importFailure = null;
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "succeeded");
    assert.deepEqual(
      h.importOptions.map((o) => o.sourceSnapshotId),
      [SOURCE_SNAPSHOT_ID, SOURCE_SNAPSHOT_ID],
    );
    assert.deepEqual(h.events, ["archive", "import", "archive", "import"]);
    assert.deepEqual(h.portalCalls, []);
  },
);

for (const errorKind of ["extraction_failed", "auth_required", "transient"])
  test(
    `partial ${errorKind} captures archive before pausing and never import`,
    { concurrency: false },
    async (t) => {
      const h = await harness(t);
      h.db.payments = [payment("102", "pending", null)];
      h.state.archiveEnabled = true;
      h.state.connection = "connected";
      h.state.scrapeError = { error: "private exception details", errorKind };
      await h.runner.processRun(RUN_ID);
      assert.equal(
        h.db.run.status,
        errorKind === "auth_required" ? "needs_verification" : "needs_review",
      );
      assert.equal(h.db.payments[0].status, "needs_review");
      assert.equal(h.db.payments[0].source_snapshot_id, SOURCE_SNAPSHOT_ID);
      assert.equal(h.db.payments[0].snapshot_path, h.freshDirectory);
      assert.deepEqual(h.events, ["archive"]);
      assert.deepEqual(h.imports, []);
      assert.equal(
        JSON.stringify(h.db.alerts).includes("private exception"),
        false,
      );
      assert.deepEqual(
        h.portalCalls.map((call) => call.action),
        errorKind === "auth_required"
          ? ["status", "scrape", "recover"]
          : ["status", "scrape"],
      );
      await h.jobs.resumeRun("rusty_taco", RUN_ID);
      assert.equal(h.db.payments[0].status, "pending");
      assert.equal(h.db.payments[0].snapshot_path, null);
    },
  );

test(
  "a failed scrape with a complete manifest remains nonimportable after upload retry",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    await writeFile(
      path.join(h.freshDirectory, "manifest.json"),
      JSON.stringify({
        paymentId: "102",
        status: "complete",
        reconciliationStatus: "matched",
      }),
    );
    h.db.payments = [payment("102", "pending", null)];
    h.state.archiveEnabled = true;
    h.state.connection = "connected";
    h.state.scrapeError = {
      error: "extraction failed",
      errorKind: "extraction_failed",
    };
    h.state.archiveFailure = new Error("S3 unavailable");
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "failed");
    assert.equal(h.db.payments[0].status, "downloaded");
    assert.match(h.db.payments[0].error!, /Extraction failed/);
    await h.jobs.resumeRun("rusty_taco", RUN_ID);
    h.db.run.status = "running";
    h.state.archiveFailure = null;
    h.state.connection = "disconnected";
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "needs_review");
    assert.equal(h.db.payments[0].source_snapshot_id, SOURCE_SNAPSHOT_ID);
    assert.equal(h.db.payments[0].snapshot_path, h.freshDirectory);
    assert.deepEqual(h.events, ["archive", "archive"]);
    assert.deepEqual(h.imports, []);
    assert.deepEqual(
      h.portalCalls.map((call) => call.action),
      ["status", "scrape"],
    );
  },
);

test(
  "partial dry runs retain local files without archiving or importing",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    h.db.payments = [payment("102", "pending", null)];
    h.db.run.dry_run = true;
    h.state.archiveEnabled = true;
    h.state.connection = "connected";
    h.state.scrapeError = {
      error: "extraction failed",
      errorKind: "transient",
    };
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "needs_review");
    assert.equal(h.db.payments[0].snapshot_path, h.freshDirectory);
    assert.deepEqual(h.archives, []);
    assert.deepEqual(h.imports, []);
  },
);

test(
  "dry runs never call the archive service even when S3 uploads are enabled",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.payments = [payment("102", "downloaded", folder)];
    h.db.run.dry_run = true;
    h.state.archiveEnabled = true;
    h.state.archiveFailure = new Error("S3 must not be contacted");
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "succeeded");
    assert.equal(h.db.payments[0].status, "validated");
    assert.equal(h.db.payments[0].source_snapshot_id, null);
    assert.deepEqual(h.archives, []);
    assert.deepEqual(h.importOptions, [
      {
        accountKey: "rusty_taco",
        validateOnly: true,
        sourceSnapshotId: undefined,
      },
    ]);
  },
);

test(
  "pending remote work queues connection recovery and pauses for authentication",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    h.db.payments = [
      payment("101", "imported", null, 7),
      payment("102", "pending", null, 99),
      payment("103", "failed", null, 88),
    ];
    await h.runner.processRun(RUN_ID);
    assert.equal(h.db.run.status, "needs_verification");
    assert.deepEqual(
      h.portalCalls.map((call) => call.action),
      ["status", "recover"],
    );
    assert.deepEqual(h.imports, []);
    assert.equal(h.db.run.completed_payments, 1);
    assert.equal(h.db.run.order_count, 7);
    assert.equal(h.db.payments[1].status, "pending");
  },
);

test(
  "resume rolls back child resets if requeueing the run fails",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    const folder = await h.checkpoint();
    h.db.run.status = "needs_review";
    h.db.payments = [
      payment("101", "imported", null, 7),
      payment("102", "needs_review", folder),
    ];
    const before = structuredClone({ run: h.db.run, payments: h.db.payments });
    h.db.failSql = /UPDATE public\.ezcater_portal_runs SET status='queued'/;
    await assert.rejects(
      h.jobs.resumeRun("rusty_taco", RUN_ID),
      /simulated database failure/,
    );
    assert.deepEqual({ run: h.db.run, payments: h.db.payments }, before);
    assert.equal(h.db.statements.at(-1)?.sql, "ROLLBACK");
    assert.equal(h.db.releases, 1);
  },
);

test(
  "a busy portal lock rejects remote work and always releases its client",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    h.db.lockAvailable = false;
    await assert.rejects(
      h.jobs.portalAction("rusty_taco", 1, "scrape", { paymentId: "102" }),
      /already running/,
    );
    assert.deepEqual(h.portalCalls, []);
    assert.equal(h.db.releases, 1);
    assert.deepEqual(h.db.clients[0].statements, [
      "BEGIN",
      PORTAL_TIMEOUT_SQL,
      "SELECT pg_try_advisory_xact_lock($1,hashtext($2)) AS acquired",
      "ROLLBACK",
    ]);
    assert.equal(h.db.clients[0].inTransaction, false);
  },
);

test(
  "a failed portal transaction commit rolls back and releases its client",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    h.db.failSql = /^COMMIT$/;
    await assert.rejects(
      h.jobs.portalAction("rusty_taco", 1, "scrape", { paymentId: "102" }),
      /simulated database failure/,
    );
    assert.deepEqual(
      h.portalCalls.map((call) => call.action),
      ["scrape"],
    );
    assert.equal(h.db.releases, 1);
    assert.deepEqual(h.db.clients[0].statements, [
      "BEGIN",
      PORTAL_TIMEOUT_SQL,
      "SELECT pg_try_advisory_xact_lock($1,hashtext($2)) AS acquired",
      "COMMIT",
      "ROLLBACK",
    ]);
    assert.equal(h.db.clients[0].inTransaction, false);
  },
);

test(
  "a successful portal call commits its transaction lock before releasing the client",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    await h.jobs.portalAction("rusty_taco", 1, "scrape", { paymentId: "102" });
    assert.deepEqual(h.db.clients[0].statements, [
      "BEGIN",
      PORTAL_TIMEOUT_SQL,
      "SELECT pg_try_advisory_xact_lock($1,hashtext($2)) AS acquired",
      "COMMIT",
    ]);
    assert.deepEqual(h.db.statements[2].params, [72261001, "rusty_taco"]);
    assert.equal(h.db.clients[0].inTransaction, false);
    assert.equal(h.db.clients[0].released, true);
    assert.equal(h.db.releases, 1);
  },
);

test(
  "a portal operation error rolls back its transaction lock and releases the client",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    h.state.portalFailure = new Error("simulated portal failure");
    await assert.rejects(
      h.jobs.portalAction("rusty_taco", 1, "scrape", { paymentId: "102" }),
      /simulated portal failure/,
    );
    assert.deepEqual(h.db.clients[0].statements, [
      "BEGIN",
      PORTAL_TIMEOUT_SQL,
      "SELECT pg_try_advisory_xact_lock($1,hashtext($2)) AS acquired",
      "ROLLBACK",
    ]);
    assert.equal(h.db.clients[0].inTransaction, false);
    assert.equal(h.db.clients[0].released, true);
  },
);

test(
  "a busy worker leader lock rolls back and releases its pinned transaction",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    h.db.lockAvailable = false;
    await assert.rejects(
      h.runner.runWorker({ once: true }),
      /Another ezCater worker/,
    );
    assert.deepEqual(h.db.clients[0].statements, [
      "BEGIN",
      "SELECT pg_try_advisory_xact_lock($1) AS acquired",
      "ROLLBACK",
    ]);
    assert.deepEqual(h.db.statements[1].params, [72261002]);
    assert.equal(h.db.clients[0].inTransaction, false);
    assert.equal(h.db.clients[0].released, true);
    assert.deepEqual(h.portalCalls, []);
  },
);

test(
  "the worker heartbeats on its pinned leader transaction and rolls it back on exit",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    h.db.run.status = "succeeded";
    await h.runner.runWorker({ once: true });
    assert.deepEqual(h.db.clients[0].statements, [
      "BEGIN",
      "SELECT pg_try_advisory_xact_lock($1) AS acquired",
      "SELECT 1",
      "SELECT 1",
      "ROLLBACK",
    ]);
    assert.equal(h.db.clients[0].inTransaction, false);
    assert.equal(h.db.clients[0].released, true);
    assert.equal(h.db.clients[1].released, true);
    assert.equal(h.db.releases, 5);
    assert.deepEqual(h.portalCalls, []);
  },
);

test("identical manual ranges create independent account jobs and deduplicate only within that account", async (t) => {
  const h = await harness(t);
  const rusty = await h.jobs.enqueueRun(
    "rusty_taco",
    1,
    "2026-09-08",
    "2026-09-08",
  );
  const dunn = await h.jobs.enqueueRun(
    "dunn_brothers",
    1,
    "2026-09-08",
    "2026-09-08",
  );
  assert.notEqual(rusty.runId, dunn.runId);
  assert.deepEqual(
    await h.jobs.enqueueRun("dunn_brothers", 1, "2026-09-08", "2026-09-08"),
    dunn,
  );
  assert.equal(h.db.queuedRuns.length, 2);
  assert.deepEqual(
    h.db.queuedRuns.map((r) => r.accountKey),
    ["rusty_taco", "dunn_brothers"],
  );
});

test("Mooyah can enqueue the same dates as the other accounts without sharing their run", async (t) => {
  const h = await harness(t);
  const keys = ["rusty_taco", "dunn_brothers", "mooyah"];
  const runs = [];
  for (const key of keys)
    runs.push(await h.jobs.enqueueRun(key, 1, "2026-09-15", "2026-09-15"));
  assert.equal(new Set(runs.map((r) => r.runId)).size, 3);
  assert.deepEqual(
    await h.jobs.enqueueRun("mooyah", 1, "2026-09-15", "2026-09-15"),
    runs[2],
  );
  assert.deepEqual(
    h.db.queuedRuns.map((r) => r.accountKey),
    keys,
  );
});

test("the first direct enqueue seeds the selected account before opening its run transaction", async (t) => {
  const h = await harness(t);
  const connect = h.db.pool.connect;
  h.db.pool.connect = async () => {
    assert.deepEqual(h.settingsSeeds, ["dunn_brothers"]);
    return connect();
  };
  await h.jobs.enqueueRun("dunn_brothers", 1, "2026-09-08", "2026-09-08");
  assert.equal(h.db.queuedRuns[0].accountKey, "dunn_brothers");
});

test("invalid newer account provenance cannot hide a valid legacy Rusty local snapshot", async (t) => {
  const h = await harness(t);
  async function snapshot(
    root: string,
    stamp: string,
    provenance: Record<string, unknown>,
  ) {
    const folder = path.join(root, "payments", "102", stamp);
    await mkdir(folder, { recursive: true });
    await writeFile(
      path.join(folder, "manifest.json"),
      JSON.stringify({
        paymentId: "102",
        status: "complete",
        reconciliationStatus: "matched",
        ...provenance,
      }),
    );
    await writeFile(
      path.join(folder, "payment.json"),
      JSON.stringify({ sentOn: "2026-09-08" }),
    );
    return folder;
  }
  const validLegacy = await snapshot(h.directory, "20260913T190000Z-abcdef12", {
    schemaVersion: 1,
  });
  const scopedRoot = path.join(h.directory, "accounts", "rusty_taco");
  await snapshot(scopedRoot, "20260914T190000Z-abcdef12", { schemaVersion: 1 });
  await snapshot(scopedRoot, "20260915T190000Z-abcdef12", {
    schemaVersion: 2,
    portalAccountId: "943610",
  });
  await snapshot(scopedRoot, "20260916T190000Z-abcdef12", {
    schemaVersion: 2,
    accountKey: "rusty_taco",
    portalAccountId: "945312",
  });
  const candidates = await h.jobs.localSnapshots("rusty_taco");
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].directory, await realpath(validLegacy));
  assert.deepEqual(await h.jobs.localSnapshots("dunn_brothers"), []);
});

test("Dunn local discovery accepts its bound schema2 capture and skips wrong-account evidence", async (t) => {
  const h = await harness(t);
  const base = path.join(
    h.directory,
    "accounts",
    "dunn_brothers",
    "payments",
    "102",
  );
  for (const [stamp, accountKey] of [
    ["20260914T190000Z-abcdef12", "dunn_brothers"],
    ["20260915T190000Z-abcdef12", "rusty_taco"],
  ]) {
    const folder = path.join(base, stamp);
    await mkdir(folder, { recursive: true });
    await writeFile(
      path.join(folder, "manifest.json"),
      JSON.stringify({
        schemaVersion: 2,
        accountKey,
        portalAccountId: "945312",
        paymentId: "102",
        status: "complete",
        reconciliationStatus: "matched",
      }),
    );
    await writeFile(
      path.join(folder, "payment.json"),
      JSON.stringify({ sentOn: "2026-09-08" }),
    );
  }
  const candidates = await h.jobs.localSnapshots("dunn_brothers");
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].runId, "20260914T190000Z-abcdef12");
});

test("weekly dry runs have independent timing, deduplicate, and coexist with real scrapes", async (t) => {
  const h = await harness(t);
  const rusty = h.db.schedules.get("rusty_taco")!;
  rusty.enabled = true;
  rusty.dryRunSchedule = {
    enabled: true,
    weekday: 1,
    timeLocal: "11:00",
    timezone: "America/Phoenix",
  };
  rusty.dryRunCursor = "2026-09-07";
  await h.jobs.enqueueDueSchedules(new Date("2026-09-14T17:30:00Z"));
  assert.deepEqual(
    h.db.queuedRuns.map((r) => r.dryRun),
    [false],
  );
  await h.jobs.enqueueDueSchedules(new Date("2026-09-14T18:00:00Z"));
  await h.jobs.enqueueDueSchedules(new Date("2026-09-14T19:00:00Z"));
  assert.deepEqual(
    h.db.queuedRuns.map((r) => r.dryRun),
    [false, true],
  );
  assert.equal(h.db.queuedRuns[1].start, "2026-09-07");
  assert.equal(h.db.queuedRuns[1].end, "2026-09-14");
  assert.equal(h.db.queuedRuns[1].accountKey, "rusty_taco");
  await h.jobs.enqueueDueSchedules(new Date("2026-09-21T18:00:00Z"));
  assert.equal(h.db.queuedRuns.filter((r) => r.dryRun).length, 2);
});

test("saving weekly dry schedule validates it and does not backfill before activation", async (t) => {
  const h = await harness(t);
  const input = {
    enabled: false,
    weekday: 1,
    timeLocal: "10:00",
    timezone: "America/Phoenix",
    dryRunSchedule: {
      enabled: true,
      weekday: 4,
      timeLocal: "09:00",
      timezone: "America/Chicago",
    },
  };
  await assert.rejects(
    h.jobs.saveSettings("rusty_taco", 1, {
      ...input,
      dryRunSchedule: { ...input.dryRunSchedule, weekday: 9 },
    }),
    /valid weekday/,
  );
  await h.jobs.saveSettings("rusty_taco", 1, input);
  await h.jobs.enqueueDueSchedules(new Date());
  assert.equal(h.db.queuedRuns.length, 0);
  assert.equal(h.db.schedules.get("rusty_taco")!.enabled, false);
  assert.deepEqual(
    h.db.schedules.get("rusty_taco")!.dryRunSchedule,
    input.dryRunSchedule,
  );
  await h.jobs.saveSettings("rusty_taco", 1, {
    ...input,
    dryRunSchedule: { ...input.dryRunSchedule, enabled: false },
  });
  await h.jobs.enqueueDueSchedules(new Date(Date.now() + 14 * 86400000));
  assert.equal(h.db.queuedRuns.length, 0);
});

test("both accounts can schedule the same weekly slot without suppressing each other", async (t) => {
  const h = await harness(t);
  for (const schedule of h.db.schedules.values()) schedule.enabled = true;
  await h.jobs.enqueueDueSchedules(new Date("2026-09-14T18:00:00Z"));
  await h.jobs.enqueueDueSchedules(new Date("2026-09-14T19:00:00Z"));
  assert.equal(h.db.queuedRuns.length, 2);
  assert.deepEqual(
    h.db.queuedRuns.map((r) => ({
      account: r.accountKey,
      slot: r.slot,
      start: r.start,
      end: r.end,
    })),
    [
      {
        account: "rusty_taco",
        slot: "2026-09-14",
        start: "2026-09-07",
        end: "2026-09-14",
      },
      {
        account: "dunn_brothers",
        slot: "2026-09-14",
        start: "2026-09-07",
        end: "2026-09-14",
      },
    ],
  );
});

test("Tuesday scheduled scrapes include the payout day", async (t) => {
  const h = await harness(t);
  for (const key of ["rusty_taco", "dunn_brothers"]) {
    const schedule = h.db.schedules.get(key)!;
    schedule.enabled = true;
    schedule.weekday = 2;
    schedule.timeLocal = "13:30";
    schedule.cursor = "2026-09-15";
  }
  await h.jobs.enqueueDueSchedules(new Date("2026-09-22T20:29:00Z"));
  assert.equal(h.db.queuedRuns.length, 0);
  await h.jobs.enqueueDueSchedules(new Date("2026-09-22T20:30:00Z"));
  await h.jobs.enqueueDueSchedules(new Date("2026-09-22T20:31:00Z"));
  assert.deepEqual(
    h.db.queuedRuns.map((run) => ({
      account: run.accountKey,
      slot: run.slot,
      start: run.start,
      end: run.end,
    })),
    ["rusty_taco", "dunn_brothers"].map((account) => ({
      account,
      slot: "2026-09-22",
      start: "2026-09-14",
      end: "2026-09-22",
    })),
  );
});

test("resume and cancel reject run IDs owned by another account", async (t) => {
  const h = await harness(t);
  h.db.run.status = "needs_review";
  h.db.payments = [payment("102", "needs_review", await h.checkpoint())];
  await assert.rejects(
    h.jobs.resumeRun("dunn_brothers", RUN_ID),
    /Choose a failed or paused run/,
  );
  assert.equal(h.db.run.status, "needs_review");
  assert.equal(h.db.payments[0].status, "needs_review");
  h.db.run.status = "queued";
  h.db.run.dry_run = true;
  await assert.rejects(
    h.jobs.cancelDryRun("dunn_brothers", RUN_ID),
    /Choose a queued dry run/,
  );
  assert.equal(h.db.run.status, "queued");
  await h.jobs.cancelDryRun("rusty_taco", RUN_ID);
  assert.equal(h.db.run.status, "cancelled");
});

test("session advisory locks include account identity while worker leadership remains global", async (t) => {
  const h = await harness(t);
  await h.jobs.portalAction("rusty_taco", 1, "scrape", { paymentId: "102" });
  await h.jobs.portalAction("dunn_brothers", 1, "scrape", { paymentId: "102" });
  assert.deepEqual(
    h.db.statements
      .filter((s) => s.sql.startsWith("SELECT pg_try_advisory_xact_lock"))
      .map((s) => s.params),
    [
      [72261001, "rusty_taco"],
      [72261001, "dunn_brothers"],
    ],
  );
  assert.deepEqual(
    h.portalCalls.map((p) => p.accountKey),
    ["rusty_taco", "dunn_brothers"],
  );
});

test("a Dunn checkpoint passes immutable run ownership through archive and import", async (t) => {
  const h = await harness(t);
  h.db.run.account_key = "dunn_brothers";
  h.state.archiveEnabled = true;
  h.db.payments = [
    payment(
      "102",
      "downloaded",
      await h.checkpoint("102", "102", "dunn_brothers"),
    ),
  ];
  await h.runner.processRun(RUN_ID);
  assert.equal(h.db.run.status, "succeeded");
  assert.equal(h.archives[0].accountKey, "dunn_brothers");
  assert.equal(h.importOptions[0].accountKey, "dunn_brothers");
  assert.deepEqual(h.portalCalls, []);
});

test("Dunn cannot import an unbound legacy Rusty checkpoint", async (t) => {
  const h = await harness(t);
  h.db.run.account_key = "dunn_brothers";
  h.db.payments = [payment("102", "downloaded", await h.checkpoint())];
  await h.runner.processRun(RUN_ID);
  assert.equal(h.db.run.status, "needs_review");
  assert.deepEqual(h.imports, []);
  assert.equal(h.db.alerts[0][5], "dunn_brothers");
});

test("pausing Dunn for login does not prevent a Rusty run from completing", async (t) => {
  const h = await harness(t);
  h.db.run.account_key = "dunn_brothers";
  h.db.payments = [payment("102", "pending", null)];
  await h.runner.processRun(RUN_ID);
  const dunn = h.db.run;
  assert.equal(dunn.status, "needs_verification");
  h.db.run = { ...dunn, account_key: "rusty_taco", status: "running" };
  h.db.payments = [payment("102", "downloaded", await h.checkpoint())];
  await h.runner.processRun(RUN_ID);
  assert.equal(h.db.run.status, "succeeded");
  assert.equal(dunn.status, "needs_verification");
  assert.deepEqual(
    h.portalCalls.map((p) => [p.accountKey, p.action]),
    [
      ["dunn_brothers", "status"],
      ["dunn_brothers", "recover"],
    ],
  );
});

test("both accounts' notifications are delivered between payment checkpoints", async (t) => {
  const h = await harness(t);
  h.db.payments = [
    payment("101", "downloaded", await h.checkpoint("101")),
    payment("102", "downloaded", await h.checkpoint("102")),
  ];
  await h.runner.processRun(RUN_ID);
  assert.equal(h.db.run.status, "succeeded");
  assert.deepEqual(h.notificationChecksAtImport, [0, 2]);
  assert.deepEqual(h.notificationChecks, [
    "rusty_taco",
    "dunn_brothers",
    "rusty_taco",
    "dunn_brothers",
  ]);
});

test("all interactive login phases keep the idle worker awake", async (t) => {
  const h = await harness(t);
  for (const status of [
    "connecting",
    "verifying",
    "verification_required",
    "browser_attention_required",
  ]) {
    h.state.connection = status;
    assert.equal(await h.runner.deliverAlerts(), true, status);
  }
  for (const status of ["connected", "disconnected", "reconnect_required"]) {
    h.state.connection = status;
    assert.equal(await h.runner.deliverAlerts(), false, status);
  }
});

test("connected worker resumes authentication-paused jobs and resets partial captures", async (t) => {
  const h = await harness(t);
  h.db.run.status = "needs_verification";
  h.db.payments = [payment("102", "needs_review", await h.checkpoint())];
  h.state.connection = "connected";
  await h.runner.runWorker({ once: true });
  assert.equal(h.db.run.status, "queued");
  assert.equal(h.db.payments[0].status, "pending");
  assert.equal(h.db.payments[0].snapshot_path, null);
  assert.equal(h.imports.length, 0);
});
