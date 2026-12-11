import {
  createPlumIngestionRun,
  getPlumIngestionConfig,
} from "../../repositories/plumIngestion.repo";
import {
  refreshDunnBiForSlot,
  type BiRefreshSlot,
} from "../dunn/itemSales/biRefresh";
import { sendPlumFailureAlert } from "../rusty/rustyOpsAlert.service";
import { formatPlumError } from "./rustyPlumProxy.service";
import { executeDunnPlumIngestion } from "../dunn/dunnPlumIngestionExecutor.service";
import { executeMooyahPlumIngestion } from "./mooyahPlumIngestion.service";

export const chainedPlumBrands = {
  dunn_brothers: { label: "Dunn Brothers", execute: executeDunnPlumIngestion },
  mooyah: { label: "MOOYAH", execute: executeMooyahPlumIngestion },
} as const;

export type ChainedPlumBrandKey = keyof typeof chainedPlumBrands;

export const chainedPlumBrandKeys = ["dunn_brothers", "mooyah"] as const;

type ChainedRunInput = {
  biSlot?: BiRefreshSlot;
  triggerType: "scheduled" | "dry_run";
  targetDate: string;
  lookbackDays: number;
  eventKind: "dry_run" | "primary_ingestion" | "refresh_ingestion";
};

export async function runChainedIngestions(
  input: ChainedRunInput,
): Promise<void> {
  for (const brandKey of chainedPlumBrandKeys) {
    await runChainedIngestion(brandKey, input);
  }
  // BI snapshots are independent of the normal brand sales/labor writes.
  // Use the shared host only after those scheduled scrapes have finished.
  if (input.biSlot) {
    try {
      await refreshDunnBiForSlot(input.biSlot);
    } catch (error) {
      console.error(
        "[dunn-bi-refresh] refresh failed",
        input.biSlot.at,
        formatPlumError(error),
      );
    }
  }
}

async function runChainedIngestion(
  brandKey: ChainedPlumBrandKey,
  input: ChainedRunInput,
): Promise<void> {
  const brand = chainedPlumBrands[brandKey];
  let runId: number | null = null;
  let recipients: string[] | undefined;
  try {
    const config = await getPlumIngestionConfig(brandKey);
    const enabled =
      input.triggerType === "dry_run"
        ? config?.dry_run_enabled === true
        : config?.enabled === true;
    if (!config || !enabled) {
      console.log(
        `[plum-ingestion-scheduler] ${brand.label} ${input.triggerType} skipped reason=disabled_or_missing_config`,
      );
      return;
    }
    recipients = config.alert_recipients;
    const row = await createPlumIngestionRun({
      brandKey,
      triggerType: input.triggerType,
      targetBusiDate: input.targetDate,
      requestedByUserId: null,
    });
    runId = row.id;
    await brand.execute(runId, input.targetDate, {
      lookbackDays: input.lookbackDays,
      alertRecipients: recipients,
      dryRun: input.triggerType === "dry_run",
    });
  } catch (error) {
    const detail = formatPlumError(error);
    await sendPlumFailureAlert({
      brandKey,
      source: "plum_ingestion_scheduler",
      summary: `Queued ${brand.label} ingestion threw unexpectedly`,
      detail,
      metadata: {
        runId,
        targetDate: input.targetDate,
        triggerType: input.triggerType,
        eventKind: input.eventKind,
      },
      dedupeKey: `${brandKey}_plum_scheduler:${runId ?? "uncreated"}:${input.targetDate}`,
      recipients,
    });
  }
}
