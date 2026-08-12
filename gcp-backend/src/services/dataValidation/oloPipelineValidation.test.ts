import assert from "node:assert/strict";
import test from "node:test";

import {
  buildOloPipelineValidationResponse,
  oloValidationDateRange,
} from "./oloPipelineValidation.service";

type InputDay = Parameters<
  typeof buildOloPipelineValidationResponse
>[0][number];

function day(overrides: Partial<InputDay> = {}): InputDay {
  return {
    landingDate: "2026-08-11",
    rawEvents: 12,
    rawOrders: 10,
    supersededEvents: 2,
    invalidRawEvents: 0,
    bronzeOrders: 10,
    missingOrders: 0,
    extraBronzeOrders: 0,
    lineageMismatches: 0,
    missingOrderIds: [],
    rawSubtotalCents: 10_000,
    bronzeSubtotalCents: 10_000,
    subtotalDifferenceCents: 0,
    rawTotalCents: 11_000,
    bronzeTotalCents: 11_000,
    totalDifferenceCents: 0,
    expectedItems: 20,
    actualItems: 20,
    expectedModifiers: 30,
    actualModifiers: 30,
    expectedPayments: 10,
    actualPayments: 10,
    unmappedOrders: 0,
    unmappedStoreVendorPairs: [],
    latestRawArrivalUtc: "2026-08-11T23:59:00.000Z",
    latestBronzeProcessedUtc: "2026-08-12T03:00:00.000Z",
    ...overrides,
  };
}

test("uses a bounded UTC landing-date window", () => {
  assert.deepEqual(
    oloValidationDateRange(new Date("2026-08-12T23:00:00Z"), 35),
    {
      startDate: "2026-07-09",
      endDate: "2026-08-12",
      completedThroughDate: "2026-08-11",
    },
  );
});

test("treats current-day unmatched arrivals as pending", () => {
  const range = oloValidationDateRange(new Date("2026-08-12T23:00:00Z"), 35);
  const response = buildOloPipelineValidationResponse(
    [
      day(),
      day({
        landingDate: "2026-08-12",
        rawEvents: 8,
        rawOrders: 5,
        bronzeOrders: 4,
        missingOrders: 1,
        missingOrderIds: ["order-5"],
      }),
    ],
    range,
    35,
  );

  assert.equal(response.status, "pending");
  assert.equal(response.summary.incompleteDates, 0);
  assert.equal(response.summary.pendingDates, 1);
  assert.equal(response.days[0].status, "pending");
  assert.equal(response.days[1].status, "healthy");
});

test("flags an older completed date when source-faithful child counts differ", () => {
  const range = oloValidationDateRange(new Date("2026-08-12T23:00:00Z"), 35);
  const response = buildOloPipelineValidationResponse(
    [day({ landingDate: "2026-08-10", actualItems: 19 })],
    range,
    35,
  );

  assert.equal(response.status, "review");
  assert.equal(response.summary.incompleteDates, 1);
  assert.equal(response.days[0].status, "review");
});
