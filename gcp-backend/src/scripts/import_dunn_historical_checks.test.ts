import assert from "node:assert/strict";
import test from "node:test";

import { parseImportOptions } from "./import_dunn_historical_checks";

test("historical Dunn importer supports repeatable, deduplicated month selection", () => {
  const parsed = parseImportOptions([
    "--month",
    "2025-12",
    "--month",
    "2023-09",
    "--month",
    "2025-12",
    "--batch-size",
    "750",
  ]);

  assert.deepEqual(parsed.months, ["2023-09", "2025-12"]);
  assert.equal(parsed.all, false);
  assert.equal(parsed.dryRun, false);
  assert.equal(parsed.batchSize, 750);
  assert.equal(parsed.allowProduction, false);
});

test("historical Dunn importer supports a no-database dry run of all files", () => {
  const parsed = parseImportOptions(["--all", "--dry-run"]);

  assert.equal(parsed.all, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.allowProduction, false);
  assert.deepEqual(parsed.months, []);
});

test("historical Dunn importer requires an explicit production opt-in", () => {
  const parsed = parseImportOptions(["--all", "--allow-production"]);

  assert.equal(parsed.allowProduction, true);
});

test("historical Dunn importer requires one unambiguous source selection", () => {
  assert.throws(() => parseImportOptions([]), /Select at least one/);
  assert.throws(
    () => parseImportOptions(["--all", "--month", "2025-12"]),
    /either --all or --month/,
  );
  assert.throws(() => parseImportOptions(["--month", "2025-13"]), /YYYY-MM/);
});

test("historical Dunn importer bounds database batch size", () => {
  assert.throws(
    () => parseImportOptions(["--all", "--batch-size", "0"]),
    /positive integer/,
  );
  assert.throws(
    () => parseImportOptions(["--all", "--batch-size", "2001"]),
    /cannot exceed 2000/,
  );
});
