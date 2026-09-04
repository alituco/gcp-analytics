import assert from "node:assert/strict";
import test from "node:test";

import { parseDownloadOptions } from "./download_dunn_historical_checks";

test("historical Dunn downloader defaults to the dev profile and raw S3 bucket", () => {
  const options = parseDownloadOptions([]);

  assert.equal(options.profile, "dev");
  assert.equal(options.region, "us-west-1");
  assert.equal(options.bucket, "gcp-lake-dev");
  assert.equal(options.contains, null);
  assert.equal(options.listOnly, false);
  assert.match(
    options.outputDirectory,
    /scratch[\\/]dunn_historical_checks[\\/]raw$/,
  );
});

test("historical Dunn downloader parses an explicit pilot selection", () => {
  const options = parseDownloadOptions([
    "--profile",
    "analytics-dev",
    "--bucket",
    "example-historical-bucket",
    "--region",
    "us-west-2",
    "--output",
    "./scratch/pilot",
    "--contains",
    "2025-01",
    "--list-only",
  ]);

  assert.equal(options.profile, "analytics-dev");
  assert.equal(options.bucket, "example-historical-bucket");
  assert.equal(options.region, "us-west-2");
  assert.equal(options.contains, "2025-01");
  assert.equal(options.listOnly, true);
  assert.match(options.outputDirectory, /scratch[\\/]pilot$/);
});

test("historical Dunn downloader rejects incomplete and unknown arguments", () => {
  assert.throws(
    () => parseDownloadOptions(["--contains"]),
    /--contains requires a value/,
  );
  assert.throws(
    () => parseDownloadOptions(["--surprise"]),
    /Unknown argument: --surprise/,
  );
});
