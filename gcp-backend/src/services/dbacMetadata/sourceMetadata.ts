import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";

export const DBAC_BRAND = "dunn_brothers";
export const DBAC_SHOP = "dunn-brothers-coffee.myshopify.com";
export const DBAC_BUCKET = "gcp-lake-dev";
export const DBAC_RAW_PREFIX = "raw/landing/shopify/dbac/";
export const MAX_COMPRESSED_OBJECT_BYTES = 5 * 1024 * 1024;
export const MAX_DECODED_OBJECT_BYTES = 20 * 1024 * 1024;
const SOURCE_OBJECT_READ_CONCURRENCY = 6;

export class MetadataSyncError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "MetadataSyncError";
  }
}

export type MetadataCandidate = {
  order_id: string;
  order_snapshot_id: string;
  source_batch_id: string;
  source_object_key: string;
  source_manifest_key: string;
  updated_at: Date | string;
  captured_at: Date | string;
};

export type SourceMetadata = {
  candidate: MetadataCandidate;
  sourceName: string | null;
  salesChannel: string | null;
  orderTags: string[] | null;
  capturedAt: string;
};

type QueryResult = {
  rows: Record<string, unknown>[];
  rowCount?: number | null;
};
export type MetadataDatabase = {
  query: (sql: string, values?: unknown[]) => Promise<QueryResult>;
};
export type MetadataSyncOptions = {
  apply: boolean;
  maxOrders: number;
  maxObjects: number;
};
export type MetadataSyncCounts = {
  dryRun: boolean;
  selectedOrders: number;
  inspectedOrders: number;
  objectsRead: number;
  sourceBytesRead: number;
  updatedOrders: number;
  changedSnapshotsSkipped: number;
  deferredOrders: number;
  sourceNamesCaptured: number;
  salesChannelsCaptured: number;
  tagsCaptured: number;
  athenaQueries: 0;
};

function record(value: unknown, code: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new MetadataSyncError(code);
  }
  return value as Record<string, unknown>;
}

function timestamp(value: unknown): number {
  if (
    !(value instanceof Date) &&
    (typeof value !== "string" || !/(Z|[+-]\d{2}:\d{2})$/.test(value))
  ) {
    throw new MetadataSyncError("InvalidSourceTimestamp");
  }
  const time = new Date(value as string | Date).getTime();
  if (!Number.isFinite(time)) {
    throw new MetadataSyncError("InvalidSourceTimestamp");
  }
  return time;
}

function nullableText(value: unknown): string | null {
  if (value == null) return null;
  if (
    typeof value !== "string" ||
    value.length > 1000 ||
    value.includes("\0")
  ) {
    throw new MetadataSyncError("InvalidSourceMetadata");
  }
  return value;
}

export function validateRawKey(key: unknown): asserts key is string {
  if (
    typeof key !== "string" ||
    !key.startsWith(DBAC_RAW_PREFIX) ||
    key.length > 1024 ||
    [...key].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    }) ||
    key.split("/").some((part) => !part || part === "." || part === "..") ||
    !/\.json(?:\.gz)?$/.test(key)
  ) {
    throw new MetadataSyncError("InvalidSourceObjectKey");
  }
}

export function decodeSourceObject(bytes: Uint8Array, key: string): unknown {
  validateRawKey(key);
  if (bytes.byteLength > MAX_COMPRESSED_OBJECT_BYTES) {
    throw new MetadataSyncError("SourceObjectTooLarge");
  }
  try {
    const decoded = key.endsWith(".gz")
      ? gunzipSync(bytes, { maxOutputLength: MAX_DECODED_OBJECT_BYTES })
      : Buffer.from(bytes);
    if (decoded.byteLength > MAX_DECODED_OBJECT_BYTES) {
      throw new MetadataSyncError("SourceObjectTooLarge");
    }
    return JSON.parse(decoded.toString("utf8"));
  } catch (error) {
    if (error instanceof MetadataSyncError) throw error;
    throw new MetadataSyncError("InvalidSourceObject");
  }
}

/** Read only metadata from the raw page that produced each selected snapshot. */
export function extractSourceMetadata(
  document: unknown,
  candidates: readonly MetadataCandidate[],
): SourceMetadata[] {
  const envelope = record(document, "InvalidSourceEnvelope");
  if (
    envelope.schemaVersion !== 1 ||
    envelope.contractVersion !== 1 ||
    envelope.kind !== "orders" ||
    envelope.shop !== DBAC_SHOP ||
    typeof envelope.runId !== "string"
  ) {
    throw new MetadataSyncError("SourceIdentityMismatch");
  }
  const captureTime = timestamp(envelope.capturedAt);
  const response = record(envelope.response, "InvalidSourceResponse");
  if (
    response.errors != null &&
    (!Array.isArray(response.errors) || response.errors.length > 0)
  ) {
    throw new MetadataSyncError("IncompleteSourceResponse");
  }
  const data = record(response.data, "InvalidSourceResponse");
  const orders = record(data.orders, "InvalidSourceResponse");
  if (!Array.isArray(orders.nodes)) {
    throw new MetadataSyncError("InvalidSourceResponse");
  }
  const byId = new Map<string, Record<string, unknown>>();
  for (const value of orders.nodes) {
    const node = record(value, "InvalidSourceOrder");
    if (
      typeof node.id !== "string" ||
      !/^gid:\/\/shopify\/Order\/\d+$/.test(node.id) ||
      byId.has(node.id)
    ) {
      throw new MetadataSyncError("InvalidOrDuplicateSourceOrder");
    }
    byId.set(node.id, node);
  }
  return candidates.map((candidate) => {
    validateRawKey(candidate.source_object_key);
    validateRawKey(candidate.source_manifest_key);
    const expectedSnapshot = createHash("sha256")
      .update(`${DBAC_SHOP}|${envelope.runId}|${candidate.order_id}`)
      .digest("hex");
    if (
      !/^\d+$/.test(candidate.order_id) ||
      candidate.source_batch_id !== envelope.runId ||
      candidate.order_snapshot_id !== expectedSnapshot ||
      timestamp(candidate.captured_at) !== captureTime
    ) {
      throw new MetadataSyncError("SourceSnapshotMismatch");
    }
    const node = byId.get(`gid://shopify/Order/${candidate.order_id}`);
    if (
      !node ||
      timestamp(node.updatedAt) !== timestamp(candidate.updated_at)
    ) {
      throw new MetadataSyncError("SourceOrderVersionMismatch");
    }
    const information =
      node.channelInformation == null
        ? null
        : record(node.channelInformation, "InvalidSourceMetadata");
    const definition =
      information?.channelDefinition == null
        ? null
        : record(information.channelDefinition, "InvalidSourceMetadata");
    let orderTags: string[] | null = null;
    if (node.tags != null) {
      if (!Array.isArray(node.tags) || node.tags.length > 1000) {
        throw new MetadataSyncError("InvalidOrderTags");
      }
      orderTags = node.tags.map((tag) => {
        const text = nullableText(tag);
        if (text === null) throw new MetadataSyncError("InvalidOrderTags");
        return text;
      });
    }
    return {
      candidate,
      sourceName: nullableText(node.sourceName),
      salesChannel: nullableText(definition?.channelName),
      orderTags,
      capturedAt: new Date(captureTime).toISOString(),
    };
  });
}

export const SELECT_METADATA_CANDIDATES = `
  SELECT order_id, order_snapshot_id, source_batch_id, source_object_key,
    source_manifest_key, updated_at, captured_at
  FROM serving.shopify_orders
  WHERE brand_id=$1 AND shop_domain=$2
    AND source_metadata_snapshot_id IS DISTINCT FROM order_snapshot_id
  ORDER BY order_date DESC NULLS LAST, order_id
  LIMIT $3`;

export const UPDATE_SOURCE_METADATA = `
  UPDATE serving.shopify_orders AS target
  SET source_name=metadata.source_name, sales_channel=metadata.sales_channel,
    order_tags=metadata.order_tags,
    source_metadata_snapshot_id=metadata.order_snapshot_id,
    source_metadata_captured_at=metadata.captured_at
  FROM jsonb_to_recordset($1::jsonb) AS metadata (
    order_id text, order_snapshot_id text, source_name text,
    sales_channel text, order_tags text[], captured_at timestamptz
  )
  WHERE target.brand_id=$2 AND target.shop_domain=$3
    AND target.order_id=metadata.order_id
    AND target.order_snapshot_id=metadata.order_snapshot_id
    AND target.source_metadata_snapshot_id IS DISTINCT FROM target.order_snapshot_id`;

/** No writes until every selected page validates; a failed write rolls back all. */
export async function syncSourceMetadata(
  options: MetadataSyncOptions,
  dependencies: {
    database: MetadataDatabase;
    readObject: (key: string) => Promise<Uint8Array>;
  },
): Promise<MetadataSyncCounts> {
  if (
    !Number.isInteger(options.maxOrders) ||
    options.maxOrders < 1 ||
    options.maxOrders > 500 ||
    !Number.isInteger(options.maxObjects) ||
    options.maxObjects < 1 ||
    options.maxObjects > 100
  ) {
    throw new MetadataSyncError("InvalidReadLimits");
  }
  const { database, readObject } = dependencies;
  let reading = false;
  let rows: MetadataCandidate[];
  try {
    await database.query("BEGIN READ ONLY");
    reading = true;
    await database.query("SET LOCAL statement_timeout='15s'");
    rows = (
      await database.query(SELECT_METADATA_CANDIDATES, [
        DBAC_BRAND,
        DBAC_SHOP,
        options.maxOrders,
      ])
    ).rows as MetadataCandidate[];
    await database.query("COMMIT");
    reading = false;
  } catch (error) {
    if (reading) await database.query("ROLLBACK");
    throw error;
  }
  const groups = new Map<string, MetadataCandidate[]>();
  let deferredOrders = 0;
  for (const row of rows) {
    validateRawKey(row.source_object_key);
    const group = groups.get(row.source_object_key);
    if (group) group.push(row);
    else if (groups.size < options.maxObjects) {
      groups.set(row.source_object_key, [row]);
    } else deferredOrders += 1;
  }
  const pages = [...groups];
  const pageMetadata: SourceMetadata[][] = new Array(pages.length);
  let nextPage = 0;
  let readFailed = false;
  let sourceBytesRead = 0;
  const readers = await Promise.allSettled(
    Array.from(
      { length: Math.min(SOURCE_OBJECT_READ_CONCURRENCY, pages.length) },
      async () => {
        while (!readFailed && nextPage < pages.length) {
          const index = nextPage++;
          const [key, candidates] = pages[index];
          try {
            const bytes = await readObject(key);
            sourceBytesRead += bytes.byteLength;
            pageMetadata[index] = extractSourceMetadata(
              decodeSourceObject(bytes, key),
              candidates,
            );
          } catch (error) {
            readFailed = true;
            throw error;
          }
        }
      },
    ),
  );
  // Settle in-flight reads before returning; a failed page prevents all writes.
  for (const reader of readers) {
    if (reader.status === "rejected") throw reader.reason;
  }
  const metadata = pageMetadata.flat();
  const counts: MetadataSyncCounts = {
    dryRun: !options.apply,
    selectedOrders: rows.length,
    inspectedOrders: metadata.length,
    objectsRead: groups.size,
    sourceBytesRead,
    updatedOrders: 0,
    changedSnapshotsSkipped: 0,
    deferredOrders,
    sourceNamesCaptured: metadata.filter((row) => row.sourceName !== null)
      .length,
    salesChannelsCaptured: metadata.filter((row) => row.salesChannel !== null)
      .length,
    tagsCaptured: metadata.filter((row) => row.orderTags !== null).length,
    athenaQueries: 0,
  };
  if (!options.apply || !metadata.length) return counts;
  let writing = false;
  try {
    await database.query("BEGIN");
    writing = true;
    await database.query("SET LOCAL statement_timeout='15s'");
    await database.query("SET LOCAL lock_timeout='5s'");
    const result = await database.query(UPDATE_SOURCE_METADATA, [
      JSON.stringify(
        metadata.map((row) => ({
          order_id: row.candidate.order_id,
          order_snapshot_id: row.candidate.order_snapshot_id,
          source_name: row.sourceName,
          sales_channel: row.salesChannel,
          order_tags: row.orderTags,
          captured_at: row.capturedAt,
        })),
      ),
      DBAC_BRAND,
      DBAC_SHOP,
    ]);
    if (
      result.rowCount == null ||
      !Number.isInteger(result.rowCount) ||
      result.rowCount < 0 ||
      result.rowCount > metadata.length
    ) {
      throw new MetadataSyncError("UnexpectedMetadataWriteCount");
    }
    counts.updatedOrders = result.rowCount;
    counts.changedSnapshotsSkipped = metadata.length - result.rowCount;
    await database.query("COMMIT");
    writing = false;
    return counts;
  } catch (error) {
    if (writing) await database.query("ROLLBACK");
    throw error;
  }
}
