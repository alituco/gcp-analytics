import assert from "node:assert/strict";
import test from "node:test";
import { parseCostImportArgs } from "./import_recipe_catalog_costs";
test("cost importer requires an explicit artifact and defaults to read-only dry run", () => {
  assert.throws(() => parseCostImportArgs([]), /--costs-file is required/);
  assert.throws(() => parseCostImportArgs(["--costs-file"]), /requires a path/);
  assert.throws(() => parseCostImportArgs(["--allow-production"]), /Unknown/);
  assert.equal(
    parseCostImportArgs(["--costs-file", "costs.json"]).apply,
    false,
  );
  assert.equal(
    parseCostImportArgs(["--costs-file", "costs.json", "--apply"]).apply,
    true,
  );
});
