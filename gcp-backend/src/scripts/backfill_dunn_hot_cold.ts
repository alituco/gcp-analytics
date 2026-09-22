import { loadEnvironment } from "../config/loadEnvironment";

loadEnvironment();

import { pool } from "../config/db";
import {
  currentMonday,
  dunnHotColdSnapshotDirectory,
  mondayForYmd,
  refreshDunnHotColdWeeks,
} from "../services/dunn/hotCold/analysis.service";

export const MAX_DUNN_HOT_COLD_BACKFILL_WEEKS = 53;

export type DunnHotColdBackfillOptions = Readonly<{
  startWeek: string;
  endWeek: string;
  apply: boolean;
  confirmRange: boolean;
  allowProduction: boolean;
  snapshotDirectory: string | null;
}>;

function addDays(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function normalizedEnvironmentName(environment = process.env): string {
  const value = String(environment.APP_ENV ?? environment.NODE_ENV ?? "")
    .trim()
    .toLowerCase();
  if (value === "prod") return "production";
  return value || "development";
}

function databaseUrlTarget(raw: string): {
  databaseHost: string;
  databaseName: string;
} {
  try {
    const parsed = new URL(raw);
    return {
      databaseHost: parsed.hostname || "(not configured)",
      databaseName:
        decodeURIComponent(parsed.pathname.replace(/^\//, "")) ||
        "(not configured)",
    };
  } catch {
    return {
      databaseHost: "(invalid DATABASE_URL)",
      databaseName: "(invalid DATABASE_URL)",
    };
  }
}

/** A connection target summary that never includes credentials or URL params. */
export function describeDunnHotColdBackfillTarget(
  environment: NodeJS.ProcessEnv = process.env,
): {
  environment: string;
  databaseHost: string;
  databaseName: string;
} {
  const appEnvironment = normalizedEnvironmentName(environment);
  if (appEnvironment === "staging") {
    return {
      environment: appEnvironment,
      databaseHost:
        String(environment.PGHOST ?? "").trim() || "(not configured)",
      databaseName:
        String(environment.PGDATABASE ?? "").trim() || "(not configured)",
    };
  }
  const target = databaseUrlTarget(String(environment.DATABASE_URL ?? ""));
  return { environment: appEnvironment, ...target };
}

export function parseDunnHotColdBackfillArgs(
  argv: readonly string[],
): DunnHotColdBackfillOptions {
  const dates: string[] = [];
  let apply = false;
  let confirmRange = false;
  let allowProduction = false;
  let snapshotDirectory: string | null = null;

  for (const arg of argv) {
    if (arg === "--apply") apply = true;
    else if (arg === "--confirm-range") confirmRange = true;
    else if (arg === "--allow-production") allowProduction = true;
    else if (arg.startsWith("--snapshot-dir=")) {
      snapshotDirectory = arg.slice("--snapshot-dir=".length).trim() || null;
    } else if (arg.startsWith("--"))
      throw new Error(`Unknown argument: ${arg}`);
    else dates.push(arg.trim());
  }

  if (dates.length !== 2 || !dates[0] || !dates[1]) {
    throw new Error(
      "Usage: backfill_dunn_hot_cold.ts START_MONDAY END_MONDAY [--apply --confirm-range] [--allow-production] [--snapshot-dir=PATH]",
    );
  }
  return {
    startWeek: dates[0],
    endWeek: dates[1],
    apply,
    confirmRange,
    allowProduction,
    snapshotDirectory,
  };
}

export function validateDunnHotColdBackfillPlan(
  options: DunnHotColdBackfillOptions,
  now = new Date(),
): string[] {
  if (
    mondayForYmd(options.startWeek) !== options.startWeek ||
    mondayForYmd(options.endWeek) !== options.endWeek
  ) {
    throw new Error("start and end weeks must be Mondays");
  }
  if (options.startWeek > options.endWeek) {
    throw new Error("start week cannot follow end week");
  }
  if (options.endWeek >= currentMonday(now)) {
    throw new Error("backfill range must contain completed weeks only");
  }

  const weekStarts: string[] = [];
  for (
    let weekStart = options.startWeek;
    weekStart <= options.endWeek;
    weekStart = addDays(weekStart, 7)
  ) {
    weekStarts.push(weekStart);
  }
  if (weekStarts.length > MAX_DUNN_HOT_COLD_BACKFILL_WEEKS) {
    throw new Error(
      `backfill range exceeds the ${MAX_DUNN_HOT_COLD_BACKFILL_WEEKS}-week safety cap`,
    );
  }
  if (options.apply && !options.confirmRange) {
    throw new Error("--apply requires --confirm-range");
  }

  const environment = normalizedEnvironmentName();
  if (
    options.apply &&
    environment === "production" &&
    !options.allowProduction
  ) {
    throw new Error(
      "Refusing a production backfill without --allow-production",
    );
  }
  return weekStarts;
}

async function main(): Promise<void> {
  const options = parseDunnHotColdBackfillArgs(process.argv.slice(2));
  const weekStarts = validateDunnHotColdBackfillPlan(options);
  console.log(
    JSON.stringify(
      {
        mode: options.apply ? "apply" : "dry-run",
        target: describeDunnHotColdBackfillTarget(),
        startWeek: options.startWeek,
        endWeek: options.endWeek,
        weekCount: weekStarts.length,
        snapshotDirectory:
          options.snapshotDirectory ??
          dunnHotColdSnapshotDirectory(
            options.startWeek,
            addDays(options.endWeek, 6),
          ),
      },
      null,
      2,
    ),
  );

  if (!options.apply) {
    console.log(
      "Dry run only. Re-run with --apply --confirm-range to publish this range.",
    );
    return;
  }

  const results = await refreshDunnHotColdWeeks({
    weekStarts,
    triggerType: "backfill",
    confirmedHistoricalBackfill: true,
    snapshotDirectory: options.snapshotDirectory ?? undefined,
  });
  for (const result of results) {
    console.log(
      `[dunn/hot-cold] published ${result.weekStart}: ${result.rowCount} item rows (run ${result.runId})`,
    );
  }
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}
