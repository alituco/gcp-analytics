import assert from "node:assert/strict";
import test from "node:test";

import { compareMetricCoverageStores } from "./metricCoverageOrdering";

test("operational coverage keeps complete stores above limited and unavailable stores", () => {
  const stores = [
    {
      storeName: "Missing Store",
      labor: { qualityStatus: "missing" as const },
      invoicePurchases: { qualityStatus: "complete" as const },
    },
    {
      storeName: "Complete Dunn Store",
      labor: { qualityStatus: "complete" as const },
      invoicePurchases: { qualityStatus: "not_supported" as const },
    },
    {
      storeName: "Complete Rusty Store",
      labor: { qualityStatus: "complete" as const },
      invoicePurchases: { qualityStatus: "complete" as const },
    },
    {
      storeName: "Partial Store",
      labor: { qualityStatus: "partial" as const },
      invoicePurchases: { qualityStatus: "complete" as const },
    },
    {
      storeName: "Unsupported Store",
      labor: { qualityStatus: "not_connected" as const },
      invoicePurchases: { qualityStatus: "not_supported" as const },
    },
  ].sort(compareMetricCoverageStores);

  assert.deepEqual(
    stores.map((store) => store.storeName),
    [
      "Complete Dunn Store",
      "Complete Rusty Store",
      "Partial Store",
      "Missing Store",
      "Unsupported Store",
    ],
  );
});
