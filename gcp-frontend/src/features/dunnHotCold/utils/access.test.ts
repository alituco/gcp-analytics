import assert from "node:assert/strict";
import test from "node:test";

import { canManageDunnHotColdData } from "./access";

test("only Dunn admins can manage hot/cold publications", () => {
  assert.equal(canManageDunnHotColdData("admin", ["dunn.plum.admin"]), true);
  assert.equal(canManageDunnHotColdData("viewer", ["dunn.plum.admin"]), false);
  assert.equal(canManageDunnHotColdData("admin", ["analytics.read"]), false);
  assert.equal(canManageDunnHotColdData("viewer", ["analytics.read"]), false);
});
