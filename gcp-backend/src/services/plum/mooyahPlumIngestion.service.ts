import {
  claimPlumIngestionRun,
  markPlumIngestionRunFailed,
  markPlumIngestionRunPartial,
  markPlumIngestionRunSucceeded,
} from "../../repositories/plumIngestion.repo";
import { sendPlumFailureAlert } from "../rusty/rustyOpsAlert.service";
import {
  mooyahHourlySourceFailures,
  recordMooyahHourlyFailure,
  saveMooyahNativeHours,
  mooyahHourlyStoreKeys,
} from "./mooyahHourlySales.service";
import { formatPlumError } from "./rustyPlumProxy.service";
import {
  addFailure,
  buildWindowDates,
  createSalesWindowAudit,
  ingestPlumSalesWindow,
  type PlumWindowRunOptions,
} from "./plumSalesWindow.service";

export async function executeMooyahPlumIngestion(
  runId: number,
  targetBusiDate: string,
  options: PlumWindowRunOptions = {},
  refreshHourly = saveMooyahNativeHours,
): Promise<void> {
  const brandKey = "mooyah";
  const audit = createSalesWindowAudit();
  const { failures, counts, upsertedRows } = audit;
  const alert = {
    brandKey,
    recipients: options.alertRecipients,
    metadata: { runId, targetBusiDate, dryRun: options.dryRun === true },
  } as const;

  try {
    if (!(await claimPlumIngestionRun(runId, brandKey, targetBusiDate))) return;
  } catch (error) {
    await sendPlumFailureAlert({
      ...alert,
      source: "plum_ingestion_claim_failed",
      summary: "MOOYAH sales ingestion could not start",
      detail: formatPlumError(error),
      dedupeKey: `mooyah_plum_claim:${runId}`,
    });
    return;
  }

  try {
    const windowDates = buildWindowDates(
      targetBusiDate,
      options.lookbackDays ?? 7,
    );
    let storeKeys: string[] = [];
    try {
      storeKeys = await mooyahHourlyStoreKeys();
    } catch {
      addFailure(
        failures,
        "Hourly sales",
        "Could not load the hourly reporting store list.",
      );
      await recordMooyahHourlyFailure(runId, "hourly_roster_failed");
    }
    await ingestPlumSalesWindow({
      brandKey,
      runId,
      targetBusiDate,
      windowDates,
      dryRun: options.dryRun,
      audit,
      nativeHourly: {
        storeKeys,
        capture: async (payload) => {
          const hourlyFailures = mooyahHourlySourceFailures(
            payload,
            windowDates,
            storeKeys,
          );
          for (const issue of hourlyFailures)
            addFailure(failures, issue.storeKey, issue.reason);
          if (hourlyFailures.length)
            await recordMooyahHourlyFailure(runId, "hourly_source_failed");
          try {
            await refreshHourly(runId, payload, windowDates, storeKeys);
          } catch {
            addFailure(
              failures,
              "Hourly sales",
              "Could not save the hourly reports for this run.",
            );
            await recordMooyahHourlyFailure(runId, "hourly_storage_failed");
          }
        },
      },
    });
    counts.rowsFailed = counts.rowsAttempted - counts.rowsUpserted;
    const failedRows = [...failures.values()];
    if (counts.rowsUpserted === 0)
      throw new Error("MOOYAH sales ingestion wrote no store-days");
    if (failedRows.length) {
      const summary = `MOOYAH sales ingestion saved ${counts.rowsUpserted} of ${counts.rowsAttempted} expected store-days with ${failedRows.length} reported issues`;
      const finalized = await markPlumIngestionRunPartial(
        runId,
        counts,
        summary,
        {
          onlyWhileRunning: true,
          failedRows,
          upsertedRows,
          sourceUsed: "plum_pos",
        },
      );
      if (!finalized) return;
      await sendPlumFailureAlert({
        ...alert,
        source: "plum_ingestion_partial",
        summary,
        detail: failedRows
          .slice(0, 100)
          .map((row) => `${row.storeKey}: ${row.reason}`)
          .join("\n"),
        dedupeKey: `mooyah_plum_partial:${runId}`,
      });
      return;
    }
    await markPlumIngestionRunSucceeded(runId, counts, "plum_pos", {
      onlyWhileRunning: true,
      failedRows,
      upsertedRows,
    });
  } catch (error) {
    const detail = formatPlumError(error);
    counts.rowsFailed = counts.rowsAttempted - counts.rowsUpserted;
    const finalized = await markPlumIngestionRunFailed(runId, detail, counts, {
      onlyWhileRunning: true,
      failedRows: [...failures.values()],
      upsertedRows,
    }).catch((markError) => {
      console.error(
        `[mooyah-plum-ingestion] could not finalize run ${runId}`,
        markError,
      );
      return true; // The database error itself still warrants an alert.
    });
    if (!finalized) return;
    await sendPlumFailureAlert({
      ...alert,
      source: "plum_ingestion_run_failed",
      summary: "MOOYAH sales ingestion failed",
      detail,
      dedupeKey: `mooyah_plum_failed:${runId}`,
    });
  }
}
