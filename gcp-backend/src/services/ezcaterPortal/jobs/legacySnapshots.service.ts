import { readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import {
  getPortalAccount,
  accountStorage,
  legacyStorageRoot,
} from "../config/accounts";
import { datesBetween } from "./weeklySchedule";
import {
  snapshotAccountPath,
  assertSnapshotAccount,
} from "../financials/snapshotValidation.service";
export type LocalSnapshot = {
  paymentId: string;
  directory: string;
  sentOn: string;
  runId: string;
};
export async function localSnapshots(
  accountKey: string,
): Promise<LocalSnapshot[]> {
  getPortalAccount(accountKey);
  const roots: string[] = [];
  for (const candidate of [
    accountStorage(accountKey),
    ...(accountKey === "rusty_taco" ? [legacyStorageRoot()] : []),
  ]) {
    try {
      roots.push(await realpath(candidate));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const bases: { root: string; base: string }[] = [];
  for (const root of new Set(roots)) {
    bases.push({ root, base: path.join(root, "payments") });
    // Only Rusty can discover evidence from the original shared/admin connector.
    if (
      accountKey === "rusty_taco" &&
      root === (await realpath(legacyStorageRoot()).catch(() => ""))
    )
      for (const entry of await readdir(root, { withFileTypes: true }))
        if (entry.isDirectory() && /^admin-\d+$/.test(entry.name))
          bases.push({ root, base: path.join(root, entry.name, "payments") });
  }
  const latest = new Map<string, LocalSnapshot>();
  for (const { root, base } of bases) {
    let dirs;
    try {
      dirs = await readdir(base, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    for (const p of dirs) {
      if (!p.isDirectory() || !/^\d{1,20}$/.test(p.name)) continue;
      for (const s of await readdir(path.join(base, p.name), {
        withFileTypes: true,
      })) {
        if (
          !s.isDirectory() ||
          !/^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$/.test(s.name)
        )
          continue;
        const directory = await realpath(path.join(base, p.name, s.name));
        if (!directory.startsWith(root + path.sep))
          throw new Error("Snapshot path is outside the private folder.");
        let manifest;
        try {
          manifest = JSON.parse(
            await readFile(path.join(directory, "manifest.json"), "utf8"),
          );
        } catch {
          continue;
        } // Hard-stopped/incomplete snapshots are not candidates.
        try {
          const location = await snapshotAccountPath(directory, accountKey);
          assertSnapshotAccount(manifest, accountKey, location.legacy);
        } catch {
          // Reject invalid provenance before choosing the latest capture, so it
          // cannot hide an older valid legacy or account-scoped snapshot.
          continue;
        }
        if (
          manifest.status !== "complete" ||
          manifest.reconciliationStatus !== "matched" ||
          manifest.paymentId !== p.name
        )
          continue;
        const payment = JSON.parse(
          await readFile(path.join(directory, "payment.json"), "utf8"),
        );
        datesBetween(payment.sentOn, payment.sentOn);
        if (!latest.has(p.name) || latest.get(p.name)!.runId < s.name)
          latest.set(p.name, {
            paymentId: p.name,
            directory,
            sentOn: payment.sentOn,
            runId: s.name,
          });
      }
    }
  }
  return [...latest.values()];
}
