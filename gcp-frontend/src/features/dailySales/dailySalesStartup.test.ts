import assert from "node:assert/strict";
import test from "node:test";

import {
  isDailySalesRequestReady,
  resolveDailySalesBrand,
} from "./dailySalesStartup";

test("Dunn-only users resolve to Dunn even with a stale Rusty selection", () => {
  assert.equal(
    resolveDailySalesBrand(["dunn_brothers"], "rusty_taco"),
    "dunn_brothers",
  );
});

test("multi-brand users retain an accessible persisted selection", () => {
  assert.equal(
    resolveDailySalesBrand(["rusty_taco", "dunn_brothers"], "dunn_brothers"),
    "dunn_brothers",
  );
  assert.equal(
    resolveDailySalesBrand(["rusty_taco", "dunn_brothers"], null),
    "rusty_taco",
  );
});

test("brand-specific requests wait for brand and matching stores", () => {
  assert.equal(
    isDailySalesRequestReady({
      loadingBrands: true,
      loadingStores: true,
      selectedBrand: null,
      loadedStoresBrand: null,
    }),
    false,
  );
  assert.equal(
    isDailySalesRequestReady({
      loadingBrands: false,
      loadingStores: false,
      selectedBrand: "dunn_brothers",
      loadedStoresBrand: "rusty_taco",
    }),
    false,
  );
  assert.equal(
    isDailySalesRequestReady({
      loadingBrands: false,
      loadingStores: false,
      selectedBrand: "dunn_brothers",
      loadedStoresBrand: "dunn_brothers",
    }),
    true,
  );
});
