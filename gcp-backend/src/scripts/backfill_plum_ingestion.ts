import "dotenv/config";
import { pool } from "../config/db";
import { createPlumIngestionRun } from "../repositories/plumIngestion.repo";
import { executePlumIngestion } from "../services/rusty/plumIngestionExecutor.service";

const BRAND_KEY = "rusty_taco";
const DEFAULT_START_DATE = "2025-01-01";
const DEFAULT_TIMEZONE = "America/Phoenix";
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

type CliOptions = {
  startDate: string;
  endDate: string;
  timezone: string;
  force: boolean;
  dryRun: boolean;
  sleepMs: number;
};

function parseArgValue(args: string[], name: string): string | null {
  const index = args.indexOf(name);
  if (index === -1) return null;
  return args[index + 1] ?? null;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function getTodayInTimezone(timezone: string): string {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(now); // YYYY-MM-DD for en-CA
}

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function dateRangeInclusive(startYmd: string, endYmd: string): string[] {
  const out: string[] = [];
  let cur = startYmd;
  while (cur <= endYmd) {
    out.push(cur);
    cur = shiftDateYmd(cur, 1);
  }
  return out;
}

function assertYmd(value: string, field: string): void {
  if (!YMD_RE.test(value)) {
    throw new Error(`${field} must be YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`${field} must be a valid date`);
  }
}

function parseNonNegativeInt(raw: string | null, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

function parseCli(): CliOptions {
  const args = process.argv.slice(2);
  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    console.log(`
Backfill Rusty Plum ingestion (sales + labor) day-by-day.

Usage:
  npm run backfill:plum -- --start-date 2025-01-01 --end-date 2026-04-01

Options:
  --start-date YYYY-MM-DD   default: ${DEFAULT_START_DATE}
  --end-date YYYY-MM-DD     default: yesterday in ${DEFAULT_TIMEZONE}
  --timezone IANA           default: ${DEFAULT_TIMEZONE}
  --sleep-ms N              delay between days (default: 0)
  --force                   re-run even if date already succeeded
  --dry-run                 print what would run without executing
`);
    process.exit(0);
  }

  const timezone = parseArgValue(args, "--timezone") || DEFAULT_TIMEZONE;
  const startDate = parseArgValue(args, "--start-date") || DEFAULT_START_DATE;
  const endDate =
    parseArgValue(args, "--end-date") ||
    shiftDateYmd(getTodayInTimezone(timezone), -1);
  const sleepMs = parseNonNegativeInt(parseArgValue(args, "--sleep-ms"), 0);

  assertYmd(startDate, "start-date");
  assertYmd(endDate, "end-date");
  if (startDate > endDate) {
    throw new Error("start-date must be <= end-date");
  }

  return {
    startDate,
    endDate,
    timezone,
    force: hasFlag(args, "--force"),
    dryRun: hasFlag(args, "--dry-run"),
    sleepMs,
  };
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureLaborTableExists(): Promise<void> {
  const { rows } = await pool.query<{ rel: string | null }>(
    `SELECT to_regclass('public.plum_daily_store_labor')::text AS rel`,
  );
  const rel = rows[0]?.rel ?? null;
  if (!rel) {
    throw new Error(
      "Missing table public.plum_daily_store_labor. Run docs/db/plum_daily_store_labor.sql first.",
    );
  }
}

type RunStatusRow = {
  id: number;
  status: "pending" | "running" | "succeeded" | "failed";
  created_at: Date;
  error_text: string | null;
};

async function getLatestRunForDate(
  targetDate: string,
): Promise<RunStatusRow | null> {
  const { rows } = await pool.query<RunStatusRow>(
    `
      SELECT id, status, created_at, error_text
      FROM plum_ingestion_runs
      WHERE brand_key = $1
        AND target_busi_date = $2::date
      ORDER BY created_at DESC
      LIMIT 1
    `,
    [BRAND_KEY, targetDate],
  );
  return rows[0] ?? null;
}

async function getRunById(runId: number): Promise<RunStatusRow | null> {
  const { rows } = await pool.query<RunStatusRow>(
    `
      SELECT id, status, created_at, error_text
      FROM plum_ingestion_runs
      WHERE id = $1
      LIMIT 1
    `,
    [runId],
  );
  return rows[0] ?? null;
}

async function main(): Promise<void> {
  const opts = parseCli();
  await ensureLaborTableExists();

  const dates = dateRangeInclusive(opts.startDate, opts.endDate);
  console.log(
    `[backfill:plum] range=${opts.startDate}..${opts.endDate} days=${dates.length} tz=${opts.timezone} force=${opts.force} dry_run=${opts.dryRun}`,
  );

  let skipped = 0;
  let succeeded = 0;
  let failed = 0;

  for (let i = 0; i < dates.length; i += 1) {
    const date = dates[i];
    const progress = `${i + 1}/${dates.length}`;
    const latest = await getLatestRunForDate(date);

    if (!opts.force && latest?.status === "succeeded") {
      skipped += 1;
      console.log(
        `[backfill:plum] ${progress} date=${date} skip=already_succeeded run_id=${latest.id}`,
      );
      continue;
    }

    if (
      !opts.force &&
      (latest?.status === "running" || latest?.status === "pending")
    ) {
      skipped += 1;
      console.log(
        `[backfill:plum] ${progress} date=${date} skip=status_${latest.status} run_id=${latest.id}`,
      );
      continue;
    }

    if (opts.dryRun) {
      console.log(
        `[backfill:plum] ${progress} date=${date} dry_run=would_execute`,
      );
      continue;
    }

    const run = await createPlumIngestionRun({
      brandKey: BRAND_KEY,
      triggerType: "manual",
      targetBusiDate: date,
      requestedByUserId: null,
    });

    console.log(
      `[backfill:plum] ${progress} date=${date} run_id=${run.id} start`,
    );

    try {
      await executePlumIngestion(run.id, date);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      failed += 1;
      console.error(
        `[backfill:plum] ${progress} date=${date} run_id=${run.id} thrown_error=${detail}`,
      );
      await sleep(opts.sleepMs);
      continue;
    }

    const finalRun = await getRunById(run.id);
    if (finalRun?.status === "succeeded") {
      succeeded += 1;
      console.log(
        `[backfill:plum] ${progress} date=${date} run_id=${run.id} status=succeeded`,
      );
    } else {
      failed += 1;
      console.error(
        `[backfill:plum] ${progress} date=${date} run_id=${run.id} status=${finalRun?.status ?? "unknown"} error=${finalRun?.error_text ?? ""}`,
      );
    }

    await sleep(opts.sleepMs);
  }

  console.log(
    `[backfill:plum] done succeeded=${succeeded} failed=${failed} skipped=${skipped} total=${dates.length}`,
  );
}

main()
  .catch((err) => {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(`[backfill:plum] fatal=${detail}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => undefined);
  });
