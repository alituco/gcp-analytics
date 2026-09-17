import { loadEnvironment } from "../config/loadEnvironment";
loadEnvironment();
import { createHash } from "node:crypto";
import path from "node:path";
import { access } from "node:fs/promises";
import { pool } from "../config/db";
import {
  accountStorage,
  getPortalAccount,
  legacyStorageRoot,
} from "../services/ezcaterPortal/config/accounts";
import {
  archiveSourceSnapshot,
  prepareSourceSnapshot,
  SOURCE_FILES,
} from "../services/ezcaterPortal/financials/sourceArchive.service";
import { importFinancialSnapshot } from "../services/ezcaterPortal/financials/paymentStorage.service";

/** Explicit maintenance CLI, not an admin-page action. Preview is the default. */
export async function runSourceArchiveBackfill(args = process.argv.slice(2)) {
  if (process.env.APP_ENV !== "staging")
    throw new Error("Source backfill is staging-only.");
  const accountFlag = args.indexOf("--account");
  if (accountFlag < 0 || !args[accountFlag + 1])
    throw new Error("Specify --account ACCOUNT_KEY for source archival.");
  const accountKey = getPortalAccount(args[accountFlag + 1]).key;
  const flag = args.indexOf("--payment-id");
  const paymentId = flag >= 0 ? args[flag + 1] : null;
  if (
    (!paymentId && !args.includes("--all-imported")) ||
    (paymentId && !/^\d{1,20}$/.test(paymentId))
  )
    throw new Error(
      "Specify --payment-id ID or --all-imported; add --upload to write S3 and snapshot references.",
    );
  const rows = (
    await pool.query(
      "SELECT payment_id,snapshot_path,manifest_sha256,source_files_sha256 FROM public.ezcater_portal_payments WHERE ($1::text IS NULL OR payment_id=$1) AND account_key=$2 ORDER BY payment_id",
      [paymentId, accountKey],
    )
  ).rows;
  if (!rows.length) throw new Error("No imported payments matched.");
  for (const row of rows) {
    // A staging test may copy the same evidence to a different worker machine.
    // Only the snapshot basename is reused, never a caller-provided arbitrary path.
    let directory = row.snapshot_path as string;
    try {
      await access(directory);
    } catch {
      directory = path.join(
        accountStorage(accountKey),
        "payments",
        row.payment_id,
        path.basename(directory),
      );
      if (accountKey === "rusty_taco") {
        try {
          await access(directory);
        } catch {
          directory = path.join(
            legacyStorageRoot(),
            "payments",
            row.payment_id,
            path.basename(directory),
          );
        }
      }
    }
    const prepared = await prepareSourceSnapshot(
      directory,
      row.payment_id,
      accountKey,
    );
    const importedHashes = row.source_files_sha256 as Record<string, string>;
    const financialFiles = SOURCE_FILES.filter(
      (name) => name !== "payment.xlsx",
    );
    if (
      prepared.manifestSha256 !== row.manifest_sha256 ||
      !importedHashes ||
      Object.keys(importedHashes).length !== financialFiles.length ||
      financialFiles.some((name) => {
        const bytes = prepared.buffers.get(name);
        return (
          !bytes ||
          createHash("sha256").update(bytes).digest("hex") !==
            importedHashes[name]
        );
      })
    )
      throw new Error(
        `Payment ${row.payment_id} source files differ from the currently imported evidence; no upload attempted.`,
      );
    if (!prepared.storeKey)
      throw new Error(
        `Payment ${row.payment_id} needs a verified ${accountKey} recipient mapping before this backfill.`,
      );
    if (!args.includes("--upload")) {
      console.log(
        JSON.stringify({
          accountKey,
          paymentId: row.payment_id,
          snapshotId: prepared.snapshotId,
          files: prepared.buffers.size,
          bytes: [...prepared.buffers.values()].reduce(
            (sum, b) => sum + b.length,
            0,
          ),
          upload: false,
        }),
      );
      continue;
    }
    const source = await archiveSourceSnapshot(directory, {
      accountKey,
      paymentId: row.payment_id,
    });
    await importFinancialSnapshot(directory, {
      accountKey,
      sourceSnapshotId: source.id,
      attachArchiveOnly: true,
    });
    console.log(
      JSON.stringify({
        accountKey,
        paymentId: row.payment_id,
        sourceSnapshotId: source.id,
        upload: source.uploadStatus,
      }),
    );
  }
}
if (require.main === module)
  runSourceArchiveBackfill()
    .catch((error) => {
      console.error(
        error instanceof Error &&
          /^(Source|S3|Dedicated|Unexpected|Payment|No imported|Specify|Invalid|Stale|Complete)/.test(
            error.message,
          )
          ? error.message
          : "Source archival failed. No secrets or source payloads logged; inspect configuration and checkpoints.",
      );
      process.exitCode = 1;
    })
    .finally(() => pool.end());
