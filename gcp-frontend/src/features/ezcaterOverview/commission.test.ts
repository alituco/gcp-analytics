import assert from "node:assert/strict";
import test from "node:test";
import { commissionPercent } from "./commission";

test("commission uses the sales-weighted effective rate", () => {
  assert.equal(commissionPercent(10 + 180, 100 + 900), "19.0%");
  assert.equal(commissionPercent(0, 100), "0.0%");
  assert.equal(commissionPercent(10, 0), "—");
  assert.equal(commissionPercent(10, -100), "—");
});
