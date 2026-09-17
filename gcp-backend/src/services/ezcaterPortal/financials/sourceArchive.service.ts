import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { Pool } from "pg";
import { portalEnabled } from "../config/runtime";
import { getPortalAccount } from "../config/accounts";
import {
  normalizeStoreNumber,
  verifiedPortalRecipient,
} from "../config/recipientStoreMappings";
import {
  assertSnapshotAccount,
  importFinancialSnapshot,
  snapshotAccountPath,
} from "./paymentStorage.service";

export const SOURCE_FILES = [
  "payment.json",
  "payment.xlsx",
  "workbook.json",
  "orders.ndjson",
  "reconciliation.json",
  "manifest.json",
] as const;
type Json = Record<string, unknown>;
type FileRecord = {
  filename: string;
  key: string;
  sha256: string;
  size: number;
  uploaded?: boolean;
  etag?: string;
  versionId?: string;
};
type Prepared = {
  accountKey: string;
  legacy: boolean;
  brandKey: string | null;
  paymentId: string;
  snapshotId: string;
  directory: string;
  manifestSha256: string;
  validationStatus: "matched" | "needs_review" | "incomplete";
  recipientId: string;
  storeKey: string | null;
  buffers: Map<string, Buffer>;
};
type Options = {
  accountKey: string;
  paymentId: string;
  runId?: string;
  pool?: Pool;
  validate?: (directory: string) => Promise<unknown>;
  put?: (
    input: PutObjectCommand,
  ) => Promise<{ ChecksumSHA256?: string; ETag?: string; VersionId?: string }>;
};
export function isSourceArchiveEnabled() {
  return process.env.EZCATER_FINANCIALS_UPLOAD_ENABLED === "true";
}
export function sourceArchiveConfig() {
  const accessKeyId =
    process.env.EZCATER_FINANCIALS_UPLOADER_AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey =
    process.env.EZCATER_FINANCIALS_UPLOADER_AWS_SECRET_ACCESS_KEY?.trim();
  if (!accessKeyId || !secretAccessKey)
    throw new Error(
      "Dedicated ezCater uploader credentials are missing. Athena credentials are not used.",
    );
  const bucket =
    process.env.EZCATER_FINANCIALS_UPLOADER_S3_BUCKET || "gcp-lake-dev";
  if (bucket !== "gcp-lake-dev")
    throw new Error("Unexpected ezCater source bucket.");
  return {
    bucket,
    region: process.env.EZCATER_FINANCIALS_UPLOADER_AWS_REGION || "us-west-1",
    credentials: { accessKeyId, secretAccessKey },
  };
}
function object(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
}
function parse(buffer?: Buffer): Json {
  try {
    return object(JSON.parse(buffer?.toString("utf8") || "{}"));
  } catch {
    throw new Error("Source snapshot JSON is invalid; no files uploaded.");
  }
}
const sha256 = (buffer: Buffer) =>
  createHash("sha256").update(buffer).digest("hex");

/** Only explicit financial artifacts under the connector's private root. Never walk a directory. */
export async function prepareSourceSnapshot(
  directory: string,
  paymentId: string,
  accountKey: string,
): Promise<Prepared> {
  getPortalAccount(accountKey);
  if (!/^\d{1,20}$/.test(paymentId))
    throw new Error("Invalid source payment ID.");
  const location = await snapshotAccountPath(directory, accountKey);
  const resolved = location.directory;
  const snapshotId = path.basename(resolved);
  if (
    !/^\d{8}T\d{6}Z-[a-f0-9]{8}$/.test(snapshotId) ||
    path.basename(path.dirname(resolved)) !== paymentId
  )
    throw new Error("Invalid source snapshot directory.");
  const buffers = new Map<string, Buffer>();
  let total = 0;
  for (const name of SOURCE_FILES) {
    let file;
    try {
      file = await open(
        path.join(resolved, name),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === "ENOENT" &&
        name !== "manifest.json"
      )
        continue;
      throw new Error("Source snapshot file is missing or unsafe.");
    }
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.size > 100 * 1024 * 1024 ||
        total + stat.size > 256 * 1024 * 1024
      )
        throw new Error("Source snapshot exceeds the allowed file limits.");
      const buffer = await file.readFile();
      if (buffer.length !== stat.size)
        throw new Error("Source snapshot changed while reading.");
      buffers.set(name, buffer);
      total += buffer.length;
    } finally {
      await file.close();
    }
  }
  const manifestBuffer = buffers.get("manifest.json")!;
  const manifest = parse(manifestBuffer),
    payment = parse(buffers.get("payment.json"));
  assertSnapshotAccount(manifest, accountKey, location.legacy);
  if (
    manifest.paymentId !== paymentId ||
    manifest.runId !== snapshotId ||
    (payment.id && payment.id !== paymentId)
  )
    throw new Error("Source snapshot payment/manifest identity mismatch.");
  const complete = manifest.status === "complete";
  if (complete && SOURCE_FILES.some((name) => !buffers.has(name)))
    throw new Error("Complete source snapshot is missing an expected file.");
  const recipientId = String(payment.recipientId || "");
  const mapping = verifiedPortalRecipient(accountKey, recipientId);
  let storeKey: string | null = mapping?.storeKey || null;
  let mismatchedProvenance = false;
  // A conflicting source identity must never be silently assigned to a brand.
  for (const line of (buffers.get("orders.ndjson")?.toString("utf8") || "")
    .split("\n")
    .filter(Boolean)) {
    try {
      const row = object(JSON.parse(line)),
        caterer = object(object(row.order).caterer);
      if (row.accountKey !== undefined && row.accountKey !== accountKey)
        mismatchedProvenance = true;
      const financialStore = object(row.financials)["Store Number"];
      if (
        row.paymentId !== paymentId ||
        (row.accountKey !== undefined && row.accountKey !== accountKey) ||
        String(caterer.id) !== recipientId ||
        normalizeStoreNumber(caterer.storeNumber) !== storeKey ||
        (financialStore != null &&
          normalizeStoreNumber(financialStore) !== storeKey)
      )
        storeKey = null;
    } catch {
      storeKey = null;
    }
  }
  if (mismatchedProvenance)
    throw new Error("Source snapshot order account provenance mismatch.");
  // Ad-only payments may have no order rows. Check every workbook store cell too.
  try {
    const workbook = parse(buffers.get("workbook.json"));
    for (const sheet of Object.values(workbook)) {
      if (!Array.isArray(sheet)) continue;
      for (const row of sheet) {
        const sourceStore = object(row)["Store Number"];
        const text = String(sourceStore ?? "").trim();
        if (
          text &&
          text.toUpperCase() !== "TOTAL" &&
          normalizeStoreNumber(text) !== storeKey
        )
          storeKey = null;
      }
    }
  } catch {
    storeKey = null;
  }
  return {
    accountKey,
    legacy: location.legacy,
    brandKey: storeKey ? mapping!.brandKey : null,
    paymentId,
    snapshotId,
    directory: resolved,
    manifestSha256: sha256(manifestBuffer),
    validationStatus: !complete
      ? "incomplete"
      : manifest.reconciliationStatus === "matched"
        ? "matched"
        : "needs_review",
    recipientId,
    storeKey,
    buffers,
  };
}

export function safeUploadError(error: unknown): string {
  const name = object(error).name;
  if (name === "AccessDenied" || name === "Forbidden")
    return "S3 upload denied. Check uploader permissions, source IP, and bucket encryption configuration.";
  return "S3 source upload failed. Evidence is retained locally; resume to retry. Check uploader configuration and connectivity.";
}

/** Durable per-file receipts; PutObject only. No listing, reads, ACLs, tags or deletes. */
export async function archiveSourceSnapshot(
  directory: string,
  options: Options,
) {
  if (!portalEnabled() || !isSourceArchiveEnabled())
    throw new Error(
      "Source uploads require an enabled ezCater feature and explicit upload opt-in.",
    );
  const config = sourceArchiveConfig();
  const prepared = await prepareSourceSnapshot(
    directory,
    options.paymentId,
    options.accountKey,
  );
  if (prepared.validationStatus === "matched") {
    try {
      await (
        options.validate ||
        ((folder: string) =>
          importFinancialSnapshot(folder, {
            accountKey: options.accountKey,
            validateOnly: true,
          }))
      )(prepared.directory);
    } catch {
      // Preserve raw evidence even if independent financial validation rejects it.
      prepared.validationStatus = "needs_review";
    }
  }
  const db = options.pool || (await import("../../../config/db")).pool;
  const store = prepared.storeKey
    ? (
        await db.query(
          "SELECT id FROM public.stores WHERE brand_key=$2 AND store_key=$1",
          [prepared.storeKey, prepared.brandKey],
        )
      ).rows[0]
    : null;
  const brand = store ? prepared.brandKey! : "unmapped";
  const accountSegment =
    brand === "unmapped" ? `account_key=${prepared.accountKey}/` : "";
  let prefix = `raw/landing/ezcater/${brand}/financials/${accountSegment}payment_id=${prepared.paymentId}/snapshot_id=${prepared.snapshotId}/`;
  const files: FileRecord[] = [...prepared.buffers].map(
    ([filename, buffer]) => ({
      filename,
      key: prefix + filename,
      sha256: sha256(buffer),
      size: buffer.length,
    }),
  );
  await db.query(
    `INSERT INTO public.ezcater_portal_source_snapshots
    (id,payment_id,snapshot_id,brand_key,store_id,s3_bucket,s3_prefix,source_path,manifest_sha256,files,validation_status,account_key)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12) ON CONFLICT(account_key,payment_id,snapshot_id) DO NOTHING`,
    [
      randomUUID(),
      prepared.paymentId,
      prepared.snapshotId,
      brand,
      store?.id || null,
      config.bucket,
      prefix,
      prepared.directory,
      prepared.manifestSha256,
      JSON.stringify(files),
      prepared.validationStatus,
      prepared.accountKey,
    ],
  );
  const existing = (
    await db.query(
      "SELECT * FROM public.ezcater_portal_source_snapshots WHERE payment_id=$1 AND snapshot_id=$2 AND account_key=$3",
      [prepared.paymentId, prepared.snapshotId, prepared.accountKey],
    )
  ).rows[0];
  // Previously registered Rusty unmapped captures retain their original object
  // keys and receipts. Every newly registered unmapped capture is account scoped.
  const legacyPrefix = `raw/landing/ezcater/unmapped/financials/payment_id=${prepared.paymentId}/snapshot_id=${prepared.snapshotId}/`;
  if (
    prepared.accountKey === "rusty_taco" &&
    brand === "unmapped" &&
    existing.account_key === "rusty_taco" &&
    existing.brand_key === "unmapped" &&
    existing.s3_prefix === legacyPrefix
  ) {
    prefix = legacyPrefix;
    for (const file of files) file.key = prefix + file.filename;
  }
  const storedFiles = existing.files as FileRecord[];
  // Includes destination routing: remapping must never move existing evidence implicitly.
  if (
    existing.account_key !== prepared.accountKey ||
    existing.manifest_sha256 !== prepared.manifestSha256 ||
    existing.s3_bucket !== config.bucket ||
    existing.s3_prefix !== prefix ||
    storedFiles.length !== files.length ||
    files.some(
      (file) =>
        !storedFiles.some(
          (old) =>
            old.filename === file.filename &&
            old.sha256 === file.sha256 &&
            old.key === file.key &&
            old.size === file.size,
        ),
    )
  )
    throw new Error(
      "Source snapshot identity already exists with different evidence or routing. Capture a new snapshot.",
    );
  if (existing.upload_status === "uploaded")
    return {
      id: String(existing.id),
      uploadStatus: "uploaded" as const,
      validationStatus: String(existing.validation_status),
    };
  const lease = randomUUID();
  const claim = await db.query(
    `UPDATE public.ezcater_portal_source_snapshots SET upload_status='uploading',attempts=attempts+1,last_error=NULL,
      lease_token=$2,lease_expires_at=now()+interval '10 minutes',updated_at=now()
      WHERE id=$1 AND account_key=$3 AND upload_status<>'uploaded' AND (upload_status<>'uploading' OR lease_expires_at<now()) RETURNING id`,
    [existing.id, lease, prepared.accountKey],
  );
  if (!claim.rowCount)
    throw new Error(
      "Source snapshot upload is already running. Resume after the active attempt completes.",
    );
  const client = options.put
    ? null
    : new S3Client({
        region: config.region,
        credentials: config.credentials,
        maxAttempts: 3,
        requestHandler: {
          connectionTimeout: 5000,
          requestTimeout: 30000,
          throwOnRequestTimeout: true,
        },
      });
  const put =
    options.put ||
    ((command: PutObjectCommand) =>
      client!.send(command, { abortSignal: AbortSignal.timeout(120_000) }));
  try {
    for (const file of storedFiles) {
      if (file.uploaded) continue;
      const body = prepared.buffers.get(file.filename)!;
      const checksum = Buffer.from(file.sha256, "hex").toString("base64");
      const result = await put(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: file.key,
          Body: body,
          ContentLength: body.length,
          ChecksumSHA256: checksum,
          ContentType: file.filename.endsWith(".xlsx")
            ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            : file.filename.endsWith(".ndjson")
              ? "application/x-ndjson"
              : "application/json",
          ExpectedBucketOwner: "377790490017",
        }),
      );
      if (result.ChecksumSHA256 !== checksum)
        throw new Error("S3 did not confirm the expected source checksum.");
      file.uploaded = true;
      file.etag = result.ETag;
      file.versionId = result.VersionId;
      const checkpoint = await db.query(
        `UPDATE public.ezcater_portal_source_snapshots SET files=$3::jsonb,updated_at=now(),lease_expires_at=now()+interval '10 minutes'
         WHERE id=$1 AND account_key=$4 AND lease_token=$2 AND upload_status='uploading'`,
        [existing.id, lease, JSON.stringify(storedFiles), prepared.accountKey],
      );
      if (!checkpoint.rowCount)
        throw new Error("Source upload ownership was lost.");
    }
    const completed = await db.query(
      `UPDATE public.ezcater_portal_source_snapshots SET upload_status='uploaded',uploaded_at=now(),updated_at=now(),
        last_error=NULL,lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND account_key=$3 AND lease_token=$2 RETURNING id`,
      [existing.id, lease, prepared.accountKey],
    );
    if (!completed.rowCount)
      throw new Error("Source upload ownership was lost.");
    return {
      id: String(existing.id),
      uploadStatus: "uploaded" as const,
      validationStatus: prepared.validationStatus,
    };
  } catch (error) {
    const message = safeUploadError(error);
    await db.query(
      `UPDATE public.ezcater_portal_source_snapshots SET upload_status='failed',last_error=$3,updated_at=now(),
        lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND account_key=$4 AND lease_token=$2`,
      [existing.id, lease, message, prepared.accountKey],
    );
    throw new Error(message);
  } finally {
    client?.destroy();
  }
}
