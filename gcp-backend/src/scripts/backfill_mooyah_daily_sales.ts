import {
  mooyahHourlySourceFailures,
  nativeMooyahHourlyDays,
  publishMooyahNativeHours,
} from "../services/plum/mooyahHourlySales.service";
import { parseArgs } from "node:util";
import { pool } from "../config/db";
import {
  createPlumIngestionRun,
  claimPlumIngestionRun,
  markPlumIngestionRunFailed,
  markPlumIngestionRunPartial,
  markPlumIngestionRunSucceeded,
  upsertPlumDailyStoreSales,
  type DbPlumIngestionRunFailedRow,
  type DbPlumIngestionRunUpsertedRow,
} from "../repositories/plumIngestion.repo";
import { validatePlumSalesRows } from "../services/plum/plumSalesWindow.service";
import {
  runMooyahPlumDailySalesReport,
  type PlumSessionPayload,
} from "../services/plum/rustyPlumProxy.service";

export type BackfillStore = {
  store_id: number;
  store_key: string;
  missing_dates: string[];
  hourly_dates?: string[];
};
type Mode = "plan" | "probe" | "apply";

export function parseDailyBackfillArgs(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      "window-days": { type: "string" },
      "hourly-only": { type: "boolean" },
      "max-windows": { type: "string" },
      apply: { type: "boolean" },
      probe: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
  });
  const parseDay = (s: string | undefined) => {
    if (
      !s ||
      !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
      !Number.isFinite(Date.parse(s)) ||
      new Date(s).toISOString().slice(0, 10) !== s
    )
      throw Error("--from and --to must be valid YYYY-MM-DD dates");
    return s;
  };
  const from = parseDay(values.from),
    to = parseDay(values.to);
  if (
    from > to ||
    (!values["hourly-only"] && from < "2025-01-01") ||
    to >=
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Los_Angeles",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date())
  )
    throw Error(
      "Choose completed business dates (daily sales start at 2025-01-01)",
    );
  const parsePositive = (s: string) => {
    if (!/^[1-9]\d*$/.test(s) || !Number.isSafeInteger(Number(s)))
      throw Error("Window limits must be positive whole numbers");
    return Number(s);
  };
  const hourlyOnly = values["hourly-only"] === true;
  const windowDays = parsePositive(
    values["window-days"] ?? (hourlyOnly ? "7" : "28"),
  );
  if (windowDays > 35) throw Error("Plum supports up to 35 days per window");
  if (
    [values.apply, values.probe, values["dry-run"]].filter(Boolean).length > 1
  )
    throw Error("Choose only one of --apply, --probe or --dry-run");
  return {
    from,
    to,
    windowDays,
    hourlyOnly,
    maxWindows: values["max-windows"]
      ? parsePositive(values["max-windows"])
      : Infinity,
    mode: (values.apply ? "apply" : values.probe ? "probe" : "plan") as Mode,
  };
}

function shift(ymd: string, days: number) {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export async function loadDailyGaps(
  dates: string[],
  hourlyOnly = false,
): Promise<BackfillStore[]> {
  const { rows } = await pool.query<BackfillStore>(
    `SELECT s.id::integer as store_id,ltrim(s.store_key,'0') AS store_key,
       COALESCE(array_agg(d.day::text ORDER BY d.day) FILTER (WHERE f.id IS NULL OR (f.no_data AND f.source='plum_pos' AND (f.net_sales,f.gross_sales,f.tax,f.trans_count) IS DISTINCT FROM (0::numeric,0::numeric,0::numeric,0))),ARRAY[]::text[]) missing_dates,
       COALESCE(array_agg(d.day::text ORDER BY d.day) FILTER (WHERE h.store_id IS NULL),ARRAY[]::text[]) hourly_dates
     FROM public.stores s
     JOIN ${hourlyOnly ? "public.mooyah_plum_franchisees r ON r.store_key=ltrim(s.store_key,'0')" : "public.mooyah_sales_reporting_stores r ON r.store_id=s.id"}
     CROSS JOIN unnest($1::date[]) d(day)
     LEFT JOIN public.plum_daily_store_sales f ON f.store_id=s.id AND f.brand_key=s.brand_key AND f.business_date=d.day
     LEFT JOIN public.mooyah_plum_hourly_reports h ON h.store_id=s.id AND h.business_date=d.day
     WHERE s.brand_key='mooyah'
     GROUP BY s.id,s.store_key ORDER BY s.store_key`,
    [dates],
  );
  if (!rows.length)
    throw Error("No approved MOOYAH sales reporting stores are configured");
  return rows;
}

export function historicalDailyRows(
  payload: PlumSessionPayload,
  dates: string[],
  scope: BackfillStore[],
) {
  const requested = scope.filter(
    (s) => s.missing_dates.length || s.hourly_dates?.length,
  );
  const expectedStoreKeys = requested.map((s) => s.store_key);
  const wanted = new Set(expectedStoreKeys);
  const reported = payload.expectedStoreKeys ?? [];
  const discovered = payload.discoveredStores ?? [];
  if (
    payload.reportType !== "mooyah_daily_sales" ||
    payload.windowStart !== dates[0] ||
    payload.windowEnd !== dates.at(-1) ||
    payload.stores.some(
      (r) =>
        r.org !== "mooyah" || !wanted.has(r.store_id.replace(/^0+(?=\d)/, "")),
    ) ||
    reported.length !== wanted.size ||
    new Set(reported).size !== wanted.size ||
    reported.some((s) => !wanted.has(s)) ||
    discovered.some((s) => !wanted.has(s.storeKey)) ||
    new Set(discovered.map((s) => s.storeKey)).size !== discovered.length
  )
    throw Error(
      "Historical Plum response did not match the requested brand, window and store subset",
    );
  const failures = new Map<string, DbPlumIngestionRunFailedRow>();
  const { rows } = validatePlumSalesRows({
    brandKey: "mooyah",
    payload,
    expectedByKey: new Map(requested.map((s) => [s.store_key, s])),
    expectedStoreKeys,
    allowedMooyahSites: new Map(
      discovered.map((s) => [s.storeKey, new Set(s.siteIds)]),
    ),
    windowDates: dates,
    failures,
  });
  const needed = new Set(
    requested.flatMap((s) => s.missing_dates.map((d) => s.store_key + "/" + d)),
  );
  // The host emits a dated row from one of these cash reports only after
  // finding the store's rollup and validating all four measures. Missing
  // source history is reported separately and supplies no observation.
  const cashActions = new Set([
    "EOSiteCSGroup_weeklyCashReportData",
    "EOSiteMain_posDashBoard",
  ]);
  const sourceDays = new Set(
    payload.stores
      .filter((row) => cashActions.has(row.action_used))
      .map((row) => row.store_id.replace(/^0+(?=\d)/, "") + "/" + row.busiDate),
  );
  return rows.filter((r) => {
    const key = r.storeKey + "/" + r.businessDate;
    return (
      needed.has(key) &&
      (!r.noData ||
        (sourceDays.has(key) &&
          r.netSales === "0.00" &&
          r.grossSales === "0.00" &&
          r.tax === "0.00" &&
          r.transCount === 0))
    );
  });
}

export async function runDailyBackfill(
  args: ReturnType<typeof parseDailyBackfillArgs>,
  fetchReport = runMooyahPlumDailySalesReport,
) {
  let hourlyNeeded = 0,
    hourlyFound = 0;
  let nextFrom: string | null = null;
  let windows = 0,
    checked = 0,
    filled = 0,
    unavailable = 0;
  for (
    let start = args.from;
    start <= args.to;
    start = shift(start, args.windowDays)
  ) {
    const dates: string[] = [];
    for (
      let d = start;
      dates.length < args.windowDays && d <= args.to;
      d = shift(d, 1)
    )
      dates.push(d);
    const end = dates[dates.length - 1];
    const loaded = await loadDailyGaps(dates, args.hourlyOnly);
    const scope = args.hourlyOnly
      ? loaded.map((store) => ({ ...store, missing_dates: [] }))
      : loaded;
    const selected = scope.filter(
      (s) => s.missing_dates.length || s.hourly_dates?.length,
    );
    const attempted = selected.reduce(
      (sum, s) => sum + s.missing_dates.length,
      0,
    );
    const wantedHours = new Set(
      selected.flatMap((s) =>
        (s.hourly_dates ?? []).map((d) => s.store_key + "/" + d),
      ),
    );
    hourlyNeeded += wantedHours.size;
    if (!attempted && !wantedHours.size) continue;
    console.log(
      `${start}..${end}: ${attempted} missing daily, ${wantedHours.size} missing hourly store-days (${selected.map((s) => s.store_key).join(", ")})`,
    );
    ++windows;
    checked += attempted;
    if (args.mode !== "plan") {
      const counts = {
        rowsAttempted: attempted,
        rowsUpserted: 0,
        rowsFailed: 0,
      };
      let runId: number | undefined;
      const written: DbPlumIngestionRunUpsertedRow[] = [];
      if (args.mode === "apply") {
        const run = await createPlumIngestionRun({
          brandKey: "mooyah",
          triggerType: "manual",
          targetBusiDate: end,
          requestedByUserId: null,
        });
        if (!(await claimPlumIngestionRun(run.id, "mooyah", end)))
          throw Error("Historical run could not claim its pending window");
        runId = run.id;
      }
      try {
        const payload = await fetchReport(
          end,
          args.hourlyOnly
            ? undefined
            : selected.map((s) => Number(s.store_key)),
          {
            lookbackDays: dates.length,
            queuePriority: "dry_run",
            hourlyStoreKeys: selected
              .filter((s) => s.hourly_dates?.length)
              .map((s) => s.store_key),
          },
        );
        if (
          payload.reportType !== "mooyah_daily_sales" ||
          payload.windowStart !== start ||
          payload.windowEnd !== end
        )
          throw Error(
            "Historical Plum response did not match the requested brand and window",
          );
        const eligible = args.hourlyOnly
          ? []
          : historicalDailyRows(payload, dates, scope);
        const hourlyKeys = selected
          .filter((s) => s.hourly_dates?.length)
          .map((s) => s.store_key);
        // A host date window can include days already completed on a previous
        // run. Only persist the requested gaps; regular ingestion handles updates.
        const hourlyReports = nativeMooyahHourlyDays(
          payload,
          dates,
          hourlyKeys,
        ).filter((d) => wantedHours.has(d.storeKey + "/" + d.businessDate));
        const nativeCount =
          runId === undefined
            ? hourlyReports.length
            : await publishMooyahNativeHours(
                runId,
                hourlyReports,
                payload.generatedAt,
              );
        hourlyFound += nativeCount;
        const hourlyFailures = mooyahHourlySourceFailures(
          payload,
          dates,
          hourlyKeys,
          wantedHours,
        );
        if (hourlyFailures.length)
          console.log(`  ${hourlyFailures.length} hourly source issues`);
        if (runId === undefined) {
          filled += eligible.length;
          unavailable += attempted - eligible.length;
          console.log(
            `  source supports ${eligible.length}/${attempted} missing store-days`,
          );
        } else {
          const keyById = new Map(scope.map((s) => [s.store_id, s.store_key]));
          const saved = await upsertPlumDailyStoreSales(
            eligible,
            runId,
            "mooyah_missing",
          );
          for (const r of saved)
            written.push({
              storeId: r.store_id,
              storeKey: keyById.get(Number(r.store_id))!,
              businessDate: r.business_date,
              transCount: r.trans_count,
              netSales: r.net_sales,
              grossSales: r.gross_sales,
              tax: r.tax,
              noData: r.no_data,
              source: r.source,
            });
          counts.rowsUpserted = written.length;
          filled += written.length;
          const stillMissing = args.hourlyOnly
            ? []
            : await loadDailyGaps(dates);
          const failures = stillMissing.flatMap((s) =>
            s.missing_dates.map((d) => ({
              storeKey: s.store_key,
              reason: d + ":historical_sales_unavailable",
            })),
          );
          counts.rowsFailed = failures.length;
          unavailable += failures.length;
          failures.push(...hourlyFailures);
          const details = {
            onlyWhileRunning: true,
            failedRows: failures,
            upsertedRows: written,
            sourceUsed: "plum_pos" as const,
          };
          const finalized = failures.length
            ? await markPlumIngestionRunPartial(
                runId,
                counts,
                "Some historical daily or hourly reports were unavailable",
                details,
              )
            : await markPlumIngestionRunSucceeded(
                runId,
                counts,
                "plum_pos",
                details,
              );
          if (!finalized)
            throw Error("Historical run was superseded before completion");
          console.log(
            `  run ${runId}: ${nativeCount} hourly store-days saved, ${written.length} daily store-days saved, ${counts.rowsFailed} daily store-days still missing`,
          );
        }
      } catch (e) {
        if (runId !== undefined)
          await markPlumIngestionRunFailed(
            runId,
            "Historical daily source request or persistence failed",
            counts,
            { onlyWhileRunning: true, upsertedRows: written },
          );
        throw e;
      }
    }
    if (windows >= args.maxWindows) {
      nextFrom = end < args.to ? shift(end, 1) : null;
      break;
    }
  }
  return {
    mode: args.mode,
    windows,
    missingChecked: checked,
    hourlyNeeded,
    hourlyStillMissing:
      args.mode === "plan" ? hourlyNeeded : hourlyNeeded - hourlyFound,
    nativeHourlyFound: args.mode === "plan" ? null : hourlyFound,
    verifiedOrSaved: args.mode === "plan" ? null : filled,
    stillMissing: args.mode === "plan" ? checked : unavailable,
    nextFrom,
  };
}

if (require.main === module) {
  runDailyBackfill(parseDailyBackfillArgs(process.argv.slice(2)))
    .then((r) => console.log(JSON.stringify(r)))
    .catch((e) => {
      console.error(
        e instanceof Error ? e.message : "Historical daily backfill failed",
      );
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
