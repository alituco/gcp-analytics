import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDunnLtoDiscoverySql,
  preflightDunnLtoConfiguration,
  type DunnLtoDiscoveryMatch,
  type DunnLtoPreflightItem,
} from "./dunnLtoCampaign.service";

test("discovery is bounded to exact saved item IDs and closed Dunn checks", () => {
  const sql = buildDunnLtoDiscoverySql({
    itemIds: ["0012", "34", "34"],
    startDate: "2026-08-01",
    endDate: "2026-08-31",
  });

  assert.match(sql, /WITH expected_items \(item_id\) AS/);
  assert.equal((sql.match(/\('34'\)/g) ?? []).length, 1);
  assert.match(sql, /p\.restaurant = 'dunn_brothers'/);
  assert.match(sql, /p\.check_status = 'Closed'/);
  assert.match(sql, /CAST\(p\.item_id AS varchar\) = e\.item_id/);
  assert.doesNotMatch(
    sql,
    /LIKE|lower\(p\.button_name\)|trim\(p\.button_name\)/i,
  );
});

test("discovery rejects unsafe IDs and invalid or oversized date ranges", () => {
  assert.throws(
    () =>
      buildDunnLtoDiscoverySql({
        itemIds: ["1') SELECT secret --"],
        startDate: "2026-08-01",
        endDate: "2026-08-02",
      }),
    /numeric characters/,
  );
  assert.throws(
    () =>
      buildDunnLtoDiscoverySql({
        itemIds: ["1"],
        startDate: "2026-02-30",
        endDate: "2026-08-02",
      }),
    /YYYY-MM-DD/,
  );
  assert.throws(
    () =>
      buildDunnLtoDiscoverySql({
        itemIds: ["1"],
        startDate: "2025-01-01",
        endDate: "2026-01-03",
      }),
    /cannot exceed 366 days/,
  );
});

const observed: DunnLtoDiscoveryMatch = {
  itemId: "100",
  buttonName: "ExactButtonName",
  firstBusinessDate: "2026-08-02",
  lastBusinessDate: "2026-08-20",
  rows: 100,
  stores: 20,
  positiveQuantityRows: 90,
  quantity: 125,
  netSales: "625.50",
};

test("preflight accepts observed exact pairs and reports partial coverage", () => {
  const items: DunnLtoPreflightItem[] = [
    {
      itemId: "100",
      outputItemName: "Approved Item",
      inclusionStatus: "included",
      aliases: [
        {
          sourceItemId: "100",
          buttonName: "ExactButtonName",
          status: "approved",
        },
      ],
    },
    {
      itemId: "200",
      outputItemName: "Pending Item",
      inclusionStatus: "pending",
      aliases: [],
    },
  ];

  const result = preflightDunnLtoConfiguration({
    items,
    discoveryMatches: [observed],
  });

  assert.equal(result.status, "warning");
  assert.equal(result.workbookItemCount, 2);
  assert.equal(result.approvedItemCount, 1);
  assert.equal(result.approvedPairCount, 1);
  assert.equal(result.pendingItemCount, 1);
  assert.equal(result.pairs[0].buttonName, "ExactButtonName");
  assert.equal(result.pairs[0].observed, true);
  assert.deepEqual(
    result.issues.map((issue) => issue.code),
    ["partial_coverage"],
  );
  assert.match(result.configHash, /^[a-f0-9]{64}$/);
});

test("preflight fails closed for missing evidence and conflicting mappings", () => {
  const result = preflightDunnLtoConfiguration({
    items: [
      {
        itemId: "100",
        outputItemName: "First",
        inclusionStatus: "included",
        aliases: [
          {
            sourceItemId: "100",
            buttonName: "ExactButtonName",
            status: "approved",
          },
        ],
      },
      {
        itemId: "200",
        outputItemName: "Second",
        inclusionStatus: "included",
        aliases: [
          {
            sourceItemId: "100",
            buttonName: "ExactButtonName",
            status: "approved",
          },
        ],
      },
    ],
    discoveryMatches: [],
  });

  assert.equal(result.status, "failed");
  assert.ok(
    result.issues.some((issue) => issue.code === "approved_pair_not_observed"),
  );
  assert.ok(
    result.issues.some((issue) => issue.code === "approved_pair_conflict"),
  );
});
