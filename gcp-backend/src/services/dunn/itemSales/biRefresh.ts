import { pool } from "../../../config/db";
import { getPlumIngestionConfig } from "../../../repositories/plumIngestion.repo";
import { runDunnBiStoreItemMixReports } from "../../plum/rustyPlumProxy.service";
import { saveBiStoreDay } from "./biItemSales";
import { shiftDate } from "./validation";

type StoreDay = Parameters<typeof saveBiStoreDay>[0];
type SourceFailure = Pick<StoreDay, "storeId" | "businessDate"> & {
  error: string;
};
type Batch = { snapshots: StoreDay[]; failures: SourceFailure[] };

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

// Reject an incomplete response before replacing any snapshots. A valid empty
// report has an explicit store/day and items: []; a missing report never does.
export function parseBiRefreshBatch(input: unknown, today: string): Batch {
  if (
    !isRecord(input) ||
    input.brandKey !== "dunn_brothers" ||
    input.throughDate !== today ||
    !Array.isArray(input.storeIds) ||
    !input.storeIds.length ||
    !Array.isArray(input.snapshots) ||
    !Array.isArray(input.failures)
  ) {
    throw new Error("Invalid Dunn BI refresh batch");
  }
  const expected = new Set<string>();
  const yesterday = shiftDate(today, -1);
  for (const id of input.storeIds) {
    if (!Number.isSafeInteger(id) || id < 1 || expected.has(id + ":" + today)) {
      throw new Error("Invalid store in Dunn BI hierarchy");
    }
    expected.add(id + ":" + today);
    expected.add(id + ":" + yesterday);
  }
  function scope(row: unknown) {
    if (
      !isRecord(row) ||
      typeof row.storeId !== "number" ||
      typeof row.businessDate !== "string" ||
      !expected.delete(row.storeId + ":" + row.businessDate)
    ) {
      throw new Error("Unexpected or duplicate Dunn BI store-day");
    }
    return { storeId: row.storeId, businessDate: row.businessDate };
  }
  const snapshots = input.snapshots.map((raw: unknown) => {
    const id = scope(raw);
    if (
      !isRecord(raw) ||
      typeof raw.fetchedAt !== "string" ||
      !Number.isFinite(Date.parse(raw.fetchedAt)) ||
      !Array.isArray(raw.items)
    ) {
      throw new Error("Invalid Dunn BI store-day snapshot");
    }
    const items = raw.items.map((v: unknown) => {
      if (
        !isRecord(v) ||
        typeof v.code !== "string" ||
        typeof v.name !== "string" ||
        typeof v.quantity !== "string" ||
        typeof v.netSales !== "string"
      ) {
        throw new Error("Invalid Dunn BI product row");
      }
      return {
        code: v.code,
        name: v.name,
        quantity: v.quantity,
        netSales: v.netSales,
      };
    });
    return { ...id, fetchedAt: raw.fetchedAt, items };
  });
  const failures = input.failures.map((raw: unknown) => {
    const id = scope(raw);
    if (!isRecord(raw) || typeof raw.error !== "string")
      throw new Error("Invalid Dunn BI failure");
    return { ...id, error: raw.error };
  });
  if (expected.size)
    throw new Error("Missing store-day in Dunn BI refresh batch");
  return { snapshots, failures };
}

export type BiRefreshSlot = { at: string; today: string; dryRun: boolean };

export function biRefreshSlot(
  now: Date,
  localToday: string,
  localHour: number,
  dryRun: boolean,
): BiRefreshSlot | undefined {
  if (dryRun && ![9, 13, 17].includes(localHour)) return;
  return {
    at: new Date(Math.floor(now.getTime() / 60000) * 60000).toISOString(),
    today: localToday,
    dryRun,
  };
}

export async function refreshDunnBiForSlot(slot: BiRefreshSlot) {
  const config = await getPlumIngestionConfig("dunn_brothers");
  if (!config?.enabled || (slot.dryRun && !config.dry_run_enabled)) return;

  const { rows } = await pool.query<{ claim: string }>(
    `INSERT INTO serving.dunn_bi_refresh_slots(slot) VALUES ($1)
     ON CONFLICT (slot) DO UPDATE SET started_at=now(), finished_at=NULL, error=NULL
     WHERE dunn_bi_refresh_slots.error IS NOT NULL OR
         (dunn_bi_refresh_slots.finished_at IS NULL AND dunn_bi_refresh_slots.started_at < now() - interval '1 hour')
     RETURNING started_at::text AS claim`,
    [slot.at],
  );
  if (!rows.length) return;
  let detail: string | null = null;
  try {
    const batch = parseBiRefreshBatch(
      await runDunnBiStoreItemMixReports(
        slot.today,
        slot.dryRun ? "dry_run" : "production",
      ),
      slot.today,
    );
    for (const snapshot of batch.snapshots) await saveBiStoreDay(snapshot);
    if (batch.failures.length) {
      throw new Error(
        "Dunn BI failed to refresh " +
          batch.failures
            .map((f) => f.businessDate + "/" + f.storeId + " " + f.error)
            .join(", "),
      );
    }
  } catch (error) {
    detail = String(error instanceof Error ? error.message : error).slice(
      0,
      2000,
    );
    throw error;
  } finally {
    await pool.query(
      `UPDATE serving.dunn_bi_refresh_slots SET finished_at=now(),error=$3
      WHERE slot=$1 AND started_at=$2::timestamptz`,
      [slot.at, rows[0].claim, detail],
    );
  }
}
