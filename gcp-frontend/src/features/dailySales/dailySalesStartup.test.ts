import assert from "node:assert/strict";
import test from "node:test";

import {
  isDailySalesRequestReady,
  resolveDailySalesBrand,
  resolveRustyDailySalesSystemScope,
} from "./dailySalesStartup";

test("Rusty All Stores retains authorized history instead of treating the checklist as a filter", () => {
  assert.equal(
    resolveRustyDailySalesSystemScope({
      selectedStores: [],
      selectedFranchiseeId: "",
      selectedTag: "",
      isMobileFilterView: false,
    }),
    "authorized",
  );
});

test("Rusty explicit filters stay selected even if their stores equal the full checklist", () => {
  const noFilter = {
    selectedStores: [] as string[],
    selectedFranchiseeId: "",
    selectedTag: "",
    isMobileFilterView: false,
  };
  for (const filters of [
    { selectedStores: ["536", "3848"] },
    { selectedFranchiseeId: "42" },
    { selectedTag: "Drive Through" },
  ]) {
    assert.equal(
      resolveRustyDailySalesSystemScope({ ...noFilter, ...filters }),
      "selected",
    );
  }
});

test("Rusty mobile scope ignores the hidden desktop franchisee filter", () => {
  assert.equal(
    resolveRustyDailySalesSystemScope({
      selectedStores: [],
      selectedFranchiseeId: "42",
      selectedTag: "",
      isMobileFilterView: true,
    }),
    "authorized",
  );
});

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
