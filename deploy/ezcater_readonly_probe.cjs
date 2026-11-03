/* Read-only production audit. No application startup, action handlers, or writes.
 * Docker: docker compose exec -T backend node - --local-state < audit.cjs
 * Local:  node audit.cjs --dsn-env-file /path/to/gcp-backend/.env
 * Run from a backend directory with pg installed. Output contains aggregates only.
 */
const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const readline = require("node:readline");
const path = require("node:path");
const { createRequire } = require("node:module");
const { createDecipheriv } = require("node:crypto");
const appRequire = createRequire(path.join(process.cwd(), "package.json"));
const { Client } = appRequire("pg");
const accountKeys = ["mooyah", "rusty_taco", "dunn_brothers"];
let stage = "configuration";

function datePlus(date, days) {
  return new Date(Date.parse(date) + days * 86400000)
    .toISOString()
    .slice(0, 10);
}
function latestSlot(now, schedule) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: schedule.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  const date = `${p.year}-${p.month}-${p.day}`;
  let days = (new Date(date).getUTCDay() - schedule.weekday + 7) % 7;
  if (days === 0 && `${p.hour}:${p.minute}` < schedule.timeLocal) days = 7;
  return datePlus(date, -days);
}
function scheduleAudit(schedule, cursor, now) {
  if (!schedule?.enabled)
    return {
      ...schedule,
      cursor,
      enabled: false,
      dueNow: false,
      dueWithin30Minutes: false,
    };
  const latest = latestSlot(now, schedule);
  const nextSlot = datePlus(cursor || latest, 7);
  const dueNow = nextSlot <= latest;
  let nextDueWithin30Minutes = dueNow ? now.toISOString() : null;
  for (
    let ms = Math.floor(now.getTime() / 60000) * 60000 + 60000;
    !nextDueWithin30Minutes && ms <= now.getTime() + 30 * 60000;
    ms += 60000
  ) {
    if (nextSlot <= latestSlot(new Date(ms), schedule))
      nextDueWithin30Minutes = new Date(ms).toISOString();
  }
  return {
    ...schedule,
    cursor,
    latestDueSlot: latest,
    initializesWithoutBackfill: !cursor,
    dueNow,
    dueWithin30Minutes: !!nextDueWithin30Minutes,
    nextDueWithin30Minutes,
  };
}
async function readDsn() {
  const at = process.argv.indexOf("--dsn-env-file");
  if (at < 0) return process.env.DATABASE_URL;
  const stream = createReadStream(process.argv[at + 1], { encoding: "utf8" });
  const lines = readline.createInterface({
    input: stream,
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (/^\s*(?:export\s+)?DATABASE_URL\s*=/.test(line))
        return appRequire("dotenv").parse(line).DATABASE_URL;
    }
  } finally {
    lines.close();
    stream.destroy();
  }
}
async function localState() {
  const root = process.env.EZCATER_PORTAL_STATE_DIR;
  if (!root || !path.isAbsolute(root))
    throw new Error("LOCAL_STATE_ROOT_REQUIRED");
  const result = [];
  for (const accountKey of accountKeys) {
    const directory = path.join(root, "accounts", accountKey);
    let encrypted;
    try {
      encrypted = await fs.readFile(path.join(directory, "portal.enc"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      result.push({
        accountKey,
        status: "disconnected",
        sessionPresent: false,
        hasLoginJob: false,
        hasPendingVerification: false,
      });
      continue;
    }
    try {
      const key = await fs.readFile(path.join(directory, "encryption.key"));
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        encrypted.subarray(0, 12),
      );
      decipher.setAuthTag(encrypted.subarray(12, 28));
      const s = JSON.parse(
        Buffer.concat([
          decipher.update(encrypted.subarray(28)),
          decipher.final(),
        ]).toString(),
      );
      const expired =
        !!s.challenge && Date.now() / 1000 - s.challenge.created > 600;
      const effectiveStatus = expired
        ? "reconnect_required"
        : s.status || "disconnected";
      const status = [
        "connected",
        "disconnected",
        "connecting",
        "verifying",
        "verification_required",
        "browser_attention_required",
        "reconnect_required",
      ].includes(effectiveStatus)
        ? effectiveStatus
        : "unknown";
      result.push({
        accountKey,
        status,
        sessionPresent: true,
        hasLoginJob: !!s.loginJob,
        loginPhase: ["http", "browser"].includes(s.loginJob?.phase)
          ? s.loginJob.phase
          : null,
        loginAgeSeconds:
          typeof s.loginJob?.created === "number"
            ? Math.floor((Date.now() - s.loginJob.created) / 1000)
            : null,
        hasPendingVerification: !!s.pendingVerification,
        hasChallenge: !!s.challenge,
        challengeExpired: expired,
        hasLoginError: !!s.loginError,
        savedAccountMatches: !s.accountKey || s.accountKey === accountKey,
        checkedAt:
          typeof s.checkedAt === "number"
            ? new Date(s.checkedAt * 1000).toISOString()
            : null,
      });
    } catch {
      result.push({
        accountKey,
        sessionPresent: true,
        status: "unreadable",
        hasLoginJob: null,
      });
    }
  }
  let worker = { available: false };
  const moduleFile = path.join(
    process.cwd(),
    "dist/services/ezcaterPortal/jobs/workerControl.service.js",
  );
  try {
    await fs.access(moduleFile);
    // This exported status reader performs only local filesystem/socket reads.
    worker = {
      available: true,
      ...(await require(moduleFile).readWorkerStatus()),
    };
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "MODULE_NOT_FOUND")
      worker = { available: true, readFailed: true };
  }
  return { auth: result, worker };
}
async function collectSnapshot(options = {}) {
  const dsn = await readDsn();
  if (!dsn) throw new Error("DATABASE_URL_MISSING");
  const url = new URL(dsn);
  if (
    !url.hostname.endsWith(".neon.tech") ||
    decodeURIComponent(url.pathname.slice(1)) !== "neondb"
  )
    throw new Error("UNEXPECTED_DATABASE_TARGET");
  const target = {
    hostname: url.hostname,
    database: decodeURIComponent(url.pathname.slice(1)),
  };
  url.searchParams.set("application_name", "ezcater-idle-readonly-audit");
  url.searchParams.set("options", "-c default_transaction_read_only=on");
  const client = new Client({
    connectionString: url.toString(),
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
    query_timeout: 20000,
  });
  client.on("error", () => {});
  const snapshot = {
    schema: "ezcater-readonly-v1",
    ok: true,
    probe: "read-only",
    target,
    observedAt: new Date().toISOString(),
    flags: {
      portalEnabled: process.env.EZCATER_PORTAL_ENABLED === "true",
      idleSchedulerEnabled:
        process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED === "true",
    },
  };
  try {
    stage = "database-connect";
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '15s'");
    const meta = (
      await client.query(
        "SELECT current_database() AS database, current_setting('transaction_read_only') AS read_only, current_setting('default_transaction_read_only') AS default_read_only, current_setting('idle_in_transaction_session_timeout') AS idle_transaction_timeout, now() AS snapshot_at",
      )
    ).rows[0];
    if (meta.read_only !== "on" || meta.default_read_only !== "on")
      throw new Error("READ_ONLY_GUARD_FAILED");
    snapshot.guards = meta;
    const now = new Date(meta.snapshot_at);
    stage = "settings";
    const settings = (
      await client.query(`SELECT account_key,enabled,weekday,time_local AS "timeLocal",timezone,
      schedule_cursor::text AS cursor,dry_run_schedule_cursor::text AS "dryRunCursor",
      jsonb_build_object('enabled',dry_run_schedule->'enabled','weekday',dry_run_schedule->'weekday',
        'timeLocal',dry_run_schedule->'timeLocal','timezone',dry_run_schedule->'timezone') AS "dryRunSchedule",
      email_enabled,cardinality(email_recipients) AS recipient_count,updated_at
      FROM public.ezcater_portal_settings ORDER BY account_key`)
    ).rows;
    snapshot.settings = settings.map((s) => ({
      accountKey: s.account_key,
      real: scheduleAudit(
        {
          enabled: s.enabled,
          weekday: s.weekday,
          timeLocal: s.timeLocal,
          timezone: s.timezone,
        },
        s.cursor,
        now,
      ),
      dry: scheduleAudit(s.dryRunSchedule, s.dryRunCursor, now),
      emailEnabled: s.email_enabled,
      recipientCount: s.recipient_count,
      updatedAt: s.updated_at,
    }));
    stage = "runs";
    snapshot.runSummary = (
      await client.query(`SELECT account_key,status,count(*)::int AS count,
      max(created_at) AS last_created_at,max(started_at) AS last_started_at,max(finished_at) AS last_finished_at,
      sum(attempt)::text AS attempts FROM public.ezcater_portal_runs GROUP BY account_key,status ORDER BY account_key,status`)
    ).rows;
    snapshot.openRuns = (
      await client.query(`SELECT id,account_key,status,trigger,dry_run,not_before,start_date,end_date,
      created_at,started_at,heartbeat_at,attempt FROM public.ezcater_portal_runs
      WHERE status IN ('queued','running','needs_verification') ORDER BY created_at LIMIT 100`)
    ).rows;
    snapshot.recentRuns = (
      await client.query(`SELECT id,account_key,status,trigger,dry_run,created_at,started_at,finished_at,attempt,
      payment_count,completed_payments,order_count FROM public.ezcater_portal_runs ORDER BY created_at DESC LIMIT 9`)
    ).rows;
    stage = "notifications";
    snapshot.notifications = (
      await client.query(`SELECT a.account_key,a.kind,a.notification_status,
      count(*)::int AS count,sum(a.notification_attempts)::text AS attempts,min(a.next_attempt_at) AS next_attempt_at,
      max(a.created_at) AS last_created_at,
      count(*) FILTER(WHERE s.email_enabled AND a.notification_status IN ('pending','failed') AND a.notification_attempts<3
        AND a.resolved_at IS NULL AND a.acknowledged_at IS NULL)::int AS eligible,
      count(*) FILTER(WHERE s.email_enabled AND a.notification_status IN ('pending','failed') AND a.notification_attempts<3
        AND a.resolved_at IS NULL AND a.acknowledged_at IS NULL AND a.next_attempt_at<=now()+interval '30 minutes')::int AS eligible_within_30_minutes
      FROM public.ezcater_portal_alerts a JOIN public.ezcater_portal_settings s USING(account_key)
      GROUP BY a.account_key,a.kind,a.notification_status ORDER BY a.account_key,a.kind,a.notification_status`)
    ).rows;
    stage = "financial-aggregates";
    snapshot.financial = {};
    snapshot.financial.payments = (
      await client.query(`SELECT account_key,count(*)::int AS count,sum(amount)::text AS amount,
      sum(order_payout_total)::text AS order_payout_total,sum(advertising_total)::text AS advertising_total,
      sum(order_count)::text AS declared_order_count,max(imported_at) AS last_imported_at,max(updated_at) AS last_updated_at,
      max(fetched_at) AS last_fetched_at FROM public.ezcater_portal_payments GROUP BY account_key ORDER BY account_key`)
    ).rows;
    snapshot.financial.paymentOrders = (
      await client.query(`SELECT account_key,count(*)::int AS count,
      sum(amount_paid)::text AS amount_paid,sum(caterer_total_due)::text AS raw_repeated_order_total
      FROM public.ezcater_portal_payment_orders GROUP BY account_key ORDER BY account_key`)
    ).rows;
    snapshot.financial.adSpend = (
      await client.query(`SELECT account_key,count(*)::int AS count,sum(total)::text AS total
      FROM public.ezcater_portal_payment_ad_spend GROUP BY account_key ORDER BY account_key`)
    ).rows;
    snapshot.financial.sourceSnapshots = (
      await client.query(`SELECT account_key,upload_status,validation_status,count(*)::int AS count,
      sum(attempts)::text AS attempts,max(uploaded_at) AS last_uploaded_at,max(updated_at) AS last_updated_at
      FROM public.ezcater_portal_source_snapshots GROUP BY account_key,upload_status,validation_status ORDER BY account_key,upload_status,validation_status`)
    ).rows;
    snapshot.financial.runPayments = (
      await client.query(`SELECT account_key,status,count(*)::int AS count,max(updated_at) AS last_updated_at
      FROM public.ezcater_portal_run_payments GROUP BY account_key,status ORDER BY account_key,status`)
    ).rows;
    stage = "worker";
    snapshot.databaseWorker = (
      await client.query(
        "SELECT heartbeat_at,instance_id FROM public.ezcater_portal_worker WHERE id=true",
      )
    ).rows;
    snapshot.workerActivity = (
      await client.query(`SELECT application_name,state,count(*)::int AS connections,
      max(query_start) AS last_query_start,min(xact_start) AS oldest_transaction,max(state_change) AS last_state_change
      FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
      AND (application_name='ezcater-portal-worker' OR query LIKE '%ezcater_portal_worker%')
      GROUP BY application_name,state ORDER BY application_name,state`)
    ).rows;
    await client.query("ROLLBACK");
  } finally {
    await client.end().catch(() => {});
  }
  if (options.includeLocal || process.argv.includes("--local-state")) {
    stage = "local-state";
    snapshot.local = await localState();
  }
  snapshot.quietDatabasePreflight =
    snapshot.settings.length === 3 &&
    accountKeys.every((key) =>
      snapshot.settings.some((s) => s.accountKey === key),
    ) &&
    snapshot.settings.every(
      (s) => !s.real.dueWithin30Minutes && !s.dry.dueWithin30Minutes,
    ) &&
    snapshot.runSummary.every(
      (r) => !["queued", "running"].includes(r.status) || r.count === 0,
    ) &&
    snapshot.notifications.every((n) => n.eligible_within_30_minutes === 0);
  Object.assign(snapshot, quietAssessment(snapshot));
  return snapshot;
}

function quietAssessment(snapshot) {
  const reasons = [];
  if (!snapshot.quietDatabasePreflight)
    reasons.push("database_work_due_or_pending");
  const auth = snapshot.local?.auth;
  if (!auth || auth.length !== 3) reasons.push("local_auth_not_checked");
  else {
    for (const account of auth) {
      if (
        account.hasLoginJob !== false ||
        account.hasPendingVerification ||
        [
          "unknown",
          "unreadable",
          "connecting",
          "verifying",
          "verification_required",
          "browser_attention_required",
        ].includes(account.status)
      )
        reasons.push(`active_or_unknown_auth:${account.accountKey}`);
      if (account.savedAccountMatches === false)
        reasons.push(`unexpected_auth_identity:${account.accountKey}`);
      if (
        account.status === "connected" &&
        snapshot.runSummary.some(
          (run) =>
            run.account_key === account.accountKey &&
            run.status === "needs_verification" &&
            run.count > 0,
        )
      )
        reasons.push(`auth_would_resume_run:${account.accountKey}`);
    }
  }
  return { quiescent: reasons.length === 0, quietReasons: reasons };
}
function reportFailure(error) {
  console.error(
    JSON.stringify({
      schema: "ezcater-readonly-v1",
      ok: false,
      auditFailed: true,
      stage,
      code: /^[A-Z0-9_]{3,60}$/.test(String(error.code || error.message))
        ? String(error.code || error.message)
        : "AUDIT_FAILED",
    }),
  );
  process.exitCode = 1;
}
module.exports = {
  scheduleAudit,
  localState,
  quietAssessment,
  collectSnapshot,
};
if (require.main === module || module.id === "[stdin]")
  collectSnapshot()
    .then((snapshot) => console.log(JSON.stringify(snapshot, null, 2)))
    .catch(reportFailure);
