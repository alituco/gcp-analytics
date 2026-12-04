import assert from "node:assert/strict";
import test from "node:test";

import { parseCatalogImportArgs } from "./import_recipe_catalog";

test("catalog import defaults to read-only validation of both sources", () => {
  const options = parseCatalogImportArgs([]);
  assert.equal(options.source, "both");
  assert.equal(options.apply, false);
  assert.equal(
    parseCatalogImportArgs(["--source", "mooyah", "--apply"]).apply,
    true,
  );
  assert.equal(
    parseCatalogImportArgs(["--source", "dunn", "--dry-run"]).source,
    "dunn",
  );
});

test("unknown source and malformed arguments are rejected", () => {
  assert.throws(
    () => parseCatalogImportArgs(["--source", "production"]),
    /--source/,
  );
  assert.throws(
    () => parseCatalogImportArgs(["--allow-production"]),
    /Unknown/,
  );
  assert.throws(
    () => parseCatalogImportArgs(["--recipes-file"]),
    /requires a path/,
  );
});
