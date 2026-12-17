import { parseArgs } from "node:util";
import { pool } from "../config/db";
import {
  collectHourly,
  hourlyCandidates,
  nextBatch,
  rustyHourly,
  dunnHourly,
} from "../services/plum/plumHourlyIngestion.service";

async function main() {
  const { values } = parseArgs({
    options: {
      brand: { type: "string", default: rustyHourly.brand },
      from: { type: "string" },
      to: { type: "string" },
      store: { type: "string" },
      apply: { type: "boolean" },
      probe: { type: "boolean" },
      refresh: { type: "boolean" },
    },
  });
  const { from, to, store, refresh } = values;
  if (
    ![rustyHourly.brand, dunnHourly.brand].includes(values.brand) ||
    !from ||
    !to ||
    ![from, to].every(
      (day) =>
        /^\d{4}-\d\d-\d\d$/.test(day) &&
        Number.isFinite(Date.parse(day)) &&
        new Date(day).toISOString().slice(0, 10) === day,
    ) ||
    from > to ||
    (store !== undefined && !/^[1-9]\d*$/.test(store)) ||
    (values.apply && values.probe)
  )
    throw Error(
      "Use [--brand rusty_taco|dunn_brothers] --from YYYY-MM-DD --to YYYY-MM-DD [--store 3769] [--refresh] [--probe | --apply]",
    );
  const range = { from, to, store, refresh };
  const adapter = values.brand === dunnHourly.brand ? dunnHourly : rustyHourly;
  if (values.apply) {
    const result = await collectHourly(adapter, range, false);
    console.log(JSON.stringify(result));
    if (result.status === "partial" || result.status === "deferred")
      process.exitCode = 2;
    return;
  }
  const candidates = await hourlyCandidates(pool, adapter.brand, range, false);
  const batch = nextBatch(candidates);
  console.log(
    JSON.stringify({
      eligible: candidates.length,
      stores: new Set(candidates.map((r) => r.storeId)).size,
      next: batch.map(({ storeKey, businessDate }) => ({
        storeKey,
        businessDate,
      })),
    }),
  );
  if (!values.probe || !batch.length) return;
  const result = await adapter.fetch(
    batch.map(({ storeKey, businessDate }) => ({ storeKey, businessDate })),
  );
  for (const row of result.hourlyReports) {
    console.log(
      row.storeKey,
      row.businessDate,
      row.hours.length,
      "bins",
      row.hours.reduce((n, h) => n + h.netCents, 0),
      "cents",
      row.hours.reduce((n, h) => n + h.checks, 0),
      "checks",
    );
  }
  if (result.hourlyErrors.length) {
    console.warn(result.hourlyErrors);
    process.exitCode = 2;
  }
}
main()
  .catch((e: unknown) => {
    console.error(
      "Plum hourly command failed",
      e instanceof Error ? e.message : "unexpected failure",
    );
    process.exitCode = 1;
  })
  .finally(() => pool.end());
