import "dotenv/config";

import {
  CogsValidationError,
  rebuildCogsFactForDateRange,
} from "../services/cogs/cogs.service";

const BRAND_KEY = process.env.COGS_BRAND_KEY ?? "rusty_taco";
const SOURCE_SYSTEM =
  process.env.COGS_DEFAULT_SOURCE_SYSTEM ?? "plum_items_latest_v2";

function isYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toYmd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return toYmd(d);
}

function resolveDateRange(): { startDate: string; endDate: string } {
  const argStart = (process.argv[2] ?? "").trim();
  const argEnd = (process.argv[3] ?? "").trim();

  if (argStart && argEnd) {
    if (!isYmd(argStart) || !isYmd(argEnd)) {
      throw new Error(
        "Usage: npm run cogs:rebuild-fact -- YYYY-MM-DD YYYY-MM-DD",
      );
    }
    if (argStart > argEnd) {
      throw new Error("startDate cannot be greater than endDate");
    }
    return { startDate: argStart, endDate: argEnd };
  }

  const yesterday = addDays(toYmd(new Date()), -1);
  return {
    startDate: yesterday,
    endDate: yesterday,
  };
}

async function main() {
  const { startDate, endDate } = resolveDateRange();

  console.log(
    `[cogs:rebuild-fact] start brand=${BRAND_KEY} source=${SOURCE_SYSTEM} range=${startDate}..${endDate}`,
  );

  const result = await rebuildCogsFactForDateRange({
    brandKey: BRAND_KEY,
    sourceSystem: SOURCE_SYSTEM,
    startDate,
    endDate,
  });

  console.log(
    `[cogs:rebuild-fact] done deleted_rows=${result.deletedRows} upserted_rows=${result.upsertedRows}`,
  );
}

main().catch((error) => {
  if (error instanceof CogsValidationError) {
    console.error(`[cogs:rebuild-fact] validation_error ${error.message}`);
    process.exit(2);
  }
  console.error("[cogs:rebuild-fact] failed", error);
  process.exit(1);
});
