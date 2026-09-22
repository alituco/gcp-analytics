import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  parseDunnHotColdRawSourceRow,
  validateDunnHotColdSnapshot,
} from "./dunnHotColdSnapshot.service";

test("snapshot parser keeps only the evidence needed for local classification", () => {
  assert.deepEqual(
    parseDunnHotColdRawSourceRow({
      business_date: "2026-08-10",
      store_id_num: "109",
      check_num: "44",
      order_num: "30714",
      timeslip_id: "8",
      item_jn: "2",
      parent_jn: null,
      item_id: "3280",
      item_name: "LBrewedCoffee",
      quantity: "-1",
      net_sales_cents: "-369",
      source_ingested_at: "2026-08-11 01:00:00.000",
    }),
    {
      businessDate: "2026-08-10",
      storeIdNum: 109,
      checkNum: "44",
      orderNum: "30714",
      timeslipId: "8",
      itemJn: "2",
      parentJn: null,
      itemId: "3280",
      itemName: "LBrewedCoffee",
      quantity: -1,
      netSalesCents: -369,
      sourceIngestedAt: "2026-08-11 01:00:00.000",
    },
  );
});

test("snapshot validation checks range, source table, row totals, and file hash", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "dunn-hot-cold-"));
  await mkdir(path.join(directory, "weeks"));
  const content = '{"businessDate":"2026-08-10"}\n';
  const relativePath = "weeks/2026-08-10.ndjson";
  await writeFile(path.join(directory, relativePath), content);
  const sha256 = createHash("sha256").update(content).digest("hex");
  const manifest = {
    schemaVersion: 2,
    source: {
      checksTable:
        process.env.DUNN_HOT_COLD_ATHENA_CHECKS_CANONICAL_TABLE ??
        "gcp_bronze.plum_checks_canonical",
      itemsTable:
        process.env.DUNN_HOT_COLD_ATHENA_ITEMS_CANONICAL_TABLE ??
        "gcp_bronze.plum_items_canonical",
      selectionVersion: "canonical-latest-check-v1",
      partitionStartDate: "2026-08-10",
      partitionEndDate: "2026-09-21",
    },
    restaurant: "dunn_brothers",
    startDate: "2026-08-10",
    endDate: "2026-08-16",
    extractedAt: "2026-09-21T00:00:00.000Z",
    queryExecutionId: "query-1",
    dataScannedBytes: 123,
    rowCount: 1,
    weeks: [{ weekStart: "2026-08-10", relativePath, rowCount: 1, sha256 }],
  };
  await writeFile(
    path.join(directory, "manifest.json"),
    JSON.stringify(manifest),
  );
  const validated = await validateDunnHotColdSnapshot({
    directory,
    startDate: "2026-08-10",
    endDate: "2026-08-16",
  });
  assert.equal(validated.queryExecutionId, "query-1");

  await assert.rejects(
    validateDunnHotColdSnapshot({
      directory,
      startDate: "2026-08-10",
      endDate: "2026-08-16",
      sourceThroughDate: "2026-09-22",
    }),
    /does not match the requested source range/,
  );

  await writeFile(
    path.join(directory, "manifest.json"),
    JSON.stringify({
      ...manifest,
      rowCount: 2,
      weeks: [{ ...manifest.weeks[0], rowCount: 2 }],
    }),
  );
  await assert.rejects(
    validateDunnHotColdSnapshot({
      directory,
      startDate: "2026-08-10",
      endDate: "2026-08-16",
    }),
    /row count does not match its file/,
  );

  await writeFile(
    path.join(directory, "manifest.json"),
    JSON.stringify(manifest),
  );
  await writeFile(path.join(directory, relativePath), `${content}corrupt\n`);
  await assert.rejects(
    validateDunnHotColdSnapshot({
      directory,
      startDate: "2026-08-10",
      endDate: "2026-08-16",
    }),
    /SHA-256/,
  );
});
