import assert from "node:assert/strict";
import { test } from "node:test";
import { initialAccount } from "./accounts";

const rusty = {
  key: "rusty_taco",
  label: "Rusty Taco",
  brandKey: "rusty_taco",
};
const dunn = {
  key: "dunn_brothers",
  label: "Dunn Brothers",
  brandKey: "dunn_brothers",
};
const future = {
  key: "future_brand",
  label: "Future Brand",
  brandKey: "future_brand",
};

test("initial selection accepts only URL account keys returned by the server", () => {
  assert.equal(initialAccount([rusty, dunn], "dunn_brothers"), dunn);
  for (const requested of [
    undefined,
    "unknown",
    "../dunn_brothers",
    ["dunn_brothers", "rusty_taco"],
  ])
    assert.equal(initialAccount([dunn, rusty], requested), rusty);
});

test("future accounts work without UI changes and empty configuration has no account", () => {
  assert.equal(initialAccount([rusty, future], future.key), future);
  assert.equal(initialAccount([future, dunn], undefined), future);
  assert.equal(initialAccount([], undefined), null);
});
