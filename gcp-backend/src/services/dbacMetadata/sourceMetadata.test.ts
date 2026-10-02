import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  DBAC_BRAND,
  DBAC_SHOP,
  MAX_COMPRESSED_OBJECT_BYTES,
  MetadataSyncError,
  SELECT_METADATA_CANDIDATES,
  UPDATE_SOURCE_METADATA,
  decodeSourceObject,
  extractSourceMetadata,
  syncSourceMetadata,
  validateRawKey,
  type MetadataCandidate,
  type MetadataDatabase,
} from "./sourceMetadata";

type MetadataWrite = {
  order_id: string;
  order_snapshot_id: string;
  source_name: string | null;
  sales_channel: string | null;
  order_tags: string[] | null;
  captured_at: string;
};

const captured = "2026-10-01T12:00:00.000Z";
const updated = "2026-09-30T11:00:00.000Z";
function candidate(id = "101", batch = "test-batch"): MetadataCandidate {
  return {
    order_id: id,
    order_snapshot_id: createHash("sha256")
      .update(`${DBAC_SHOP}|${batch}|${id}`)
      .digest("hex"),
    source_batch_id: batch,
    source_object_key: `raw/landing/shopify/dbac/${batch}-page-0001.json.gz`,
    source_manifest_key: `raw/landing/shopify/dbac/completed/${batch}.json`,
    updated_at: new Date(updated),
    captured_at: new Date(captured),
  };
}
function envelope(
  rows: MetadataCandidate[],
  fields: Record<string, unknown> = {},
) {
  return {
    schemaVersion: 1,
    contractVersion: 1,
    kind: "orders",
    shop: DBAC_SHOP,
    runId: rows[0].source_batch_id,
    capturedAt: captured,
    response: {
      data: {
        orders: {
          nodes: rows.map((row) => ({
            id: `gid://shopify/Order/${row.order_id}`,
            updatedAt: updated,
            sourceName: "web",
            channelInformation: {
              channelDefinition: { channelName: "Online Store" },
            },
            ...fields,
          })),
        },
      },
    },
  };
}

function database(
  rows: MetadataCandidate[],
  { failAt = 0, replacedId = "", failCommit = false } = {},
) {
  const commands: string[] = [];
  const batches: MetadataWrite[][] = [];
  const pending: MetadataWrite[] = [];
  const persisted: MetadataWrite[] = [];
  let writes = 0;
  const db: MetadataDatabase = {
    async query(sql, values) {
      commands.push(sql);
      if (sql === SELECT_METADATA_CANDIDATES) {
        return { rows: rows as unknown as Record<string, unknown>[] };
      }
      if (sql === UPDATE_SOURCE_METADATA) {
        writes += 1;
        assert.equal(values?.length, 3);
        assert.equal(values[1], DBAC_BRAND);
        assert.equal(values[2], DBAC_SHOP);
        assert.equal(typeof values[0], "string");
        const batch = JSON.parse(values[0] as string) as MetadataWrite[];
        assert.ok(batch.length > 0 && batch.length <= 500);
        batches.push(batch);
        const matching = batch.filter((row) => row.order_id !== replacedId);
        pending.push(...matching);
        if (writes === failAt) throw new Error("simulated SQL failure");
        return { rows: [], rowCount: matching.length };
      }
      if (sql === "ROLLBACK") pending.splice(0);
      if (sql === "COMMIT" && failCommit && pending.length) {
        throw new Error("simulated commit failure");
      }
      if (sql === "COMMIT") persisted.push(...pending.splice(0));
      return { rows: [], rowCount: 0 };
    },
  };
  return { db, commands, batches, persisted };
}
const options = { apply: false, maxOrders: 100, maxObjects: 50 };

test("extracts exact snapshot metadata and distinguishes absent from empty tags", () => {
  const row = candidate();
  const missing = extractSourceMetadata(envelope([row]), [row])[0];
  assert.equal(missing.sourceName, "web");
  assert.equal(missing.salesChannel, "Online Store");
  assert.equal(missing.orderTags, null);
  assert.equal(missing.capturedAt, captured);
  assert.deepEqual(
    extractSourceMetadata(envelope([row], { tags: [] }), [row])[0].orderTags,
    [],
  );
  assert.deepEqual(
    extractSourceMetadata(envelope([row], { tags: ["Subscription"] }), [row])[0]
      .orderTags,
    ["Subscription"],
  );
  const absent = extractSourceMetadata(
    envelope([row], { sourceName: null, channelInformation: null }),
    [row],
  )[0];
  assert.equal(absent.sourceName, null);
  assert.equal(absent.salesChannel, null);
});

test("rejects cross-tenant, wrong batch, wrong capture and stale order versions", () => {
  const row = candidate();
  const variants = [
    { ...envelope([row]), shop: "other.myshopify.com" },
    { ...envelope([row]), runId: "another-batch" },
    { ...envelope([row]), capturedAt: "2026-10-01T12:01:00Z" },
    envelope([row], { updatedAt: "2026-10-01T11:00:00Z" }),
    envelope([row], { tags: ["valid", null] }),
    { ...envelope([row]), kind: "line_items" },
  ];
  for (const document of variants) {
    assert.throws(
      () => extractSourceMetadata(document, [row]),
      MetadataSyncError,
    );
  }
  assert.throws(
    () =>
      extractSourceMetadata(envelope([row]), [
        { ...row, order_snapshot_id: "a".repeat(64) },
      ]),
    MetadataSyncError,
  );
});

test("rejects missing, duplicate, and GraphQL partial-error orders", () => {
  const row = candidate();
  const duplicate = envelope([row, row]);
  assert.throws(
    () => extractSourceMetadata(duplicate, [row]),
    MetadataSyncError,
  );
  const missing = envelope([candidate("202")]);
  assert.throws(() => extractSourceMetadata(missing, [row]), MetadataSyncError);
  const partial = envelope([row]);
  assert.throws(
    () =>
      extractSourceMetadata(
        {
          ...partial,
          response: { ...partial.response, errors: [{ message: "x" }] },
        },
        [row],
      ),
    MetadataSyncError,
  );
});

test("reads each page once and dry run never enters a write transaction", async () => {
  const rows = [candidate(), candidate("202")];
  const fake = database(rows);
  const keys: string[] = [];
  const bytes = gzipSync(JSON.stringify(envelope(rows)));
  const result = await syncSourceMetadata(options, {
    database: fake.db,
    readObject: async (key) => {
      keys.push(key);
      return bytes;
    },
  });
  assert.deepEqual(keys, [rows[0].source_object_key]);
  assert.equal(result.inspectedOrders, 2);
  assert.equal(result.sourceBytesRead, bytes.byteLength);
  assert.equal(result.updatedOrders, 0);
  assert.equal(result.athenaQueries, 0);
  assert.ok(fake.commands.includes("BEGIN READ ONLY"));
  assert.ok(!fake.commands.includes("BEGIN"));
  assert.ok(!fake.commands.includes(UPDATE_SOURCE_METADATA));
});

test("reads at most six raw objects concurrently and sums their source bytes", async () => {
  const rows = Array.from({ length: 14 }, (_, index) =>
    candidate(String(index + 1), `batch-${index}`),
  );
  const objects = new Map(
    rows.map((row) => [
      row.source_object_key,
      gzipSync(JSON.stringify(envelope([row]))),
    ]),
  );
  const fake = database(rows);
  const keys: string[] = [];
  let activeReads = 0;
  let peakReads = 0;
  const result = await syncSourceMetadata(
    { ...options, apply: true },
    {
      database: fake.db,
      readObject: async (key) => {
        keys.push(key);
        activeReads += 1;
        peakReads = Math.max(peakReads, activeReads);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.ok(!fake.commands.includes("BEGIN"));
        activeReads -= 1;
        return objects.get(key)!;
      },
    },
  );
  assert.equal(peakReads, 6);
  assert.equal(activeReads, 0);
  assert.equal(new Set(keys).size, rows.length);
  assert.equal(keys.length, rows.length);
  assert.equal(result.objectsRead, rows.length);
  assert.equal(result.inspectedOrders, rows.length);
  assert.equal(result.updatedOrders, rows.length);
  assert.equal(
    result.sourceBytesRead,
    [...objects.values()].reduce((total, bytes) => total + bytes.byteLength, 0),
  );
  assert.equal(fake.batches.length, 1);
});

test("a failed object read settles active reads, stops new reads, and writes nothing", async () => {
  const rows = Array.from({ length: 14 }, (_, index) =>
    candidate(String(index + 1), `batch-${index}`),
  );
  const fake = database(rows);
  const keys: string[] = [];
  let activeReads = 0;
  await assert.rejects(
    syncSourceMetadata(
      { ...options, apply: true },
      {
        database: fake.db,
        readObject: async (key) => {
          keys.push(key);
          if (key === rows[0].source_object_key) {
            throw new Error("simulated S3 failure");
          }
          activeReads += 1;
          await new Promise<void>((resolve) => setImmediate(resolve));
          activeReads -= 1;
          return gzipSync(
            JSON.stringify(
              envelope(rows.filter((row) => row.source_object_key === key)),
            ),
          );
        },
      },
    ),
    /simulated S3 failure/,
  );
  assert.equal(keys.length, 6);
  assert.equal(activeReads, 0);
  assert.ok(!fake.commands.includes("BEGIN"));
  assert.equal(fake.batches.length, 0);
  assert.equal(fake.persisted.length, 0);
});

test("bounds unique pages and retains deferred orders for a later run", async () => {
  const rows = [candidate(), candidate("202", "second-batch")];
  const fake = database(rows);
  const result = await syncSourceMetadata(
    { ...options, maxObjects: 1 },
    {
      database: fake.db,
      readObject: async () => gzipSync(JSON.stringify(envelope([rows[0]]))),
    },
  );
  assert.equal(result.objectsRead, 1);
  assert.equal(result.inspectedOrders, 1);
  assert.equal(result.deferredOrders, 1);
});

test("all pages validate before any update, including an invalid later page", async () => {
  const rows = [candidate(), candidate("202", "second-batch")];
  const fake = database(rows);
  await assert.rejects(
    syncSourceMetadata(
      { ...options, apply: true },
      {
        database: fake.db,
        readObject: async (key) =>
          key === rows[0].source_object_key
            ? gzipSync(JSON.stringify(envelope([rows[0]])))
            : gzipSync(JSON.stringify({ invalid: true })),
      },
    ),
    MetadataSyncError,
  );
  assert.ok(!fake.commands.includes("BEGIN"));
  assert.equal(fake.persisted.length, 0);
});

test("a batch write failure rolls back every metadata update", async () => {
  const rows = [candidate(), candidate("202")];
  const fake = database(rows, { failAt: 1 });
  await assert.rejects(
    syncSourceMetadata(
      { ...options, apply: true },
      {
        database: fake.db,
        readObject: async () => gzipSync(JSON.stringify(envelope(rows))),
      },
    ),
    /simulated SQL failure/,
  );
  assert.equal(fake.commands.at(-1), "ROLLBACK");
  assert.equal(fake.batches.length, 1);
  assert.equal(fake.persisted.length, 0);
});

test("a failed commit rolls back the complete batch", async () => {
  const rows = [candidate(), candidate("202")];
  const fake = database(rows, { failCommit: true });
  await assert.rejects(
    syncSourceMetadata(
      { ...options, apply: true },
      {
        database: fake.db,
        readObject: async () => gzipSync(JSON.stringify(envelope(rows))),
      },
    ),
    /simulated commit failure/,
  );
  assert.equal(fake.commands.at(-1), "ROLLBACK");
  assert.equal(fake.persisted.length, 0);
});

test("a single parameterized batch preserves null, empty, and populated metadata", async () => {
  const rows = [candidate(), candidate("202"), candidate("303")];
  const document = envelope(rows);
  Object.assign(document.response.data.orders.nodes[0], {
    sourceName: null,
    channelInformation: null,
    tags: null,
  });
  Object.assign(document.response.data.orders.nodes[1], { tags: [] });
  const tags = [
    "Subscription",
    'VIP\'s "special" order',
    "Arabic: قهوة",
    "a,b\\c",
  ];
  Object.assign(document.response.data.orders.nodes[2], {
    sourceName: "custom'app",
    tags,
  });
  const fake = database(rows);
  const result = await syncSourceMetadata(
    { ...options, apply: true },
    {
      database: fake.db,
      readObject: async () => gzipSync(JSON.stringify(document)),
    },
  );
  assert.equal(fake.batches.length, 1);
  assert.deepEqual(
    fake.persisted,
    rows.map((row, index) => ({
      order_id: row.order_id,
      order_snapshot_id: row.order_snapshot_id,
      source_name: [null, "web", "custom'app"][index],
      sales_channel: index === 0 ? null : "Online Store",
      order_tags: [null, [], tags][index],
      captured_at: captured,
    })),
  );
  assert.equal(result.updatedOrders, 3);
  assert.equal(result.sourceNamesCaptured, 2);
  assert.equal(result.salesChannelsCaptured, 2);
  assert.equal(result.tagsCaptured, 2);
  assert.match(UPDATE_SOURCE_METADATA, /FROM jsonb_to_recordset\(\$1::jsonb\)/);
  assert.match(UPDATE_SOURCE_METADATA, /order_tags text\[\]/);
  assert.doesNotMatch(UPDATE_SOURCE_METADATA, /custom'app|Subscription/);
});

test("the maximum 500 selected orders use one update statement", async () => {
  const rows = Array.from({ length: 500 }, (_, index) =>
    candidate(String(index + 1)),
  );
  const fake = database(rows);
  const result = await syncSourceMetadata(
    { ...options, apply: true, maxOrders: 500 },
    {
      database: fake.db,
      readObject: async () => gzipSync(JSON.stringify(envelope(rows))),
    },
  );
  assert.equal(result.updatedOrders, 500);
  assert.equal(fake.batches.length, 1);
  assert.equal(fake.batches[0].length, 500);
  assert.equal(
    fake.commands.filter((sql) => sql === UPDATE_SOURCE_METADATA).length,
    1,
  );
});

test("orders above the batch bound fail before database or source access", async () => {
  const fake = database([]);
  await assert.rejects(
    syncSourceMetadata(
      { ...options, apply: true, maxOrders: 501 },
      {
        database: fake.db,
        readObject: async () => assert.fail("unexpected S3 read"),
      },
    ),
    /InvalidReadLimits/,
  );
  assert.deepEqual(fake.commands, []);
});

test("optimistic snapshot update skips concurrently replaced orders", async () => {
  const rows = [candidate(), candidate("202")];
  const fake = database(rows, { replacedId: "202" });
  const result = await syncSourceMetadata(
    { ...options, apply: true },
    {
      database: fake.db,
      readObject: async () => gzipSync(JSON.stringify(envelope(rows))),
    },
  );
  assert.equal(result.updatedOrders, 1);
  assert.equal(result.changedSnapshotsSkipped, 1);
  assert.equal(fake.persisted.length, 1);
  assert.equal(fake.persisted[0].order_snapshot_id, rows[0].order_snapshot_id);
  assert.match(
    UPDATE_SOURCE_METADATA,
    /target.brand_id=\$2 AND target.shop_domain=\$3/,
  );
  assert.match(UPDATE_SOURCE_METADATA, /AND target.order_id=metadata.order_id/);
  assert.match(
    UPDATE_SOURCE_METADATA,
    /AND target.order_snapshot_id=metadata.order_snapshot_id/,
  );
  assert.match(
    UPDATE_SOURCE_METADATA,
    /target.source_metadata_snapshot_id IS DISTINCT FROM target.order_snapshot_id/,
  );
});

test("zero pending orders reads no raw pages and writes nothing", async () => {
  const fake = database([]);
  const result = await syncSourceMetadata(
    { ...options, apply: true },
    {
      database: fake.db,
      readObject: async () => {
        assert.fail("unexpected S3 read");
      },
    },
  );
  assert.equal(result.updatedOrders, 0);
  assert.equal(result.objectsRead, 0);
  assert.equal(result.sourceBytesRead, 0);
  assert.ok(!fake.commands.includes("BEGIN"));
});

test("rejects traversal, cross-prefix and oversized/malformed source pages", () => {
  for (const key of [
    "raw/landing/shopify/other/page.json.gz",
    "raw/landing/shopify/dbac/../page.json.gz",
    "raw/landing/shopify/dbac//page.json.gz",
    "raw/landing/shopify/dbac/page.csv",
  ]) {
    assert.throws(() => validateRawKey(key), MetadataSyncError);
  }
  const key = candidate().source_object_key;
  assert.throws(
    () =>
      decodeSourceObject(new Uint8Array(MAX_COMPRESSED_OBJECT_BYTES + 1), key),
    MetadataSyncError,
  );
  assert.throws(
    () => decodeSourceObject(Buffer.from("not gzip"), key),
    MetadataSyncError,
  );
  assert.throws(
    () => decodeSourceObject(gzipSync("not json"), key),
    MetadataSyncError,
  );
});
