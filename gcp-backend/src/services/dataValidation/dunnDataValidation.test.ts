import assert from "node:assert/strict";
import test from "node:test";

import { buildDunnDataValidationQuery } from "./dunnDataValidation.query";
import {
  buildDunnDataValidationResponse,
  dunnDataValidationEndDate,
  type DunnScrapedStoreDay,
  type DunnWebhookStoreDay,
} from "./dunnDataValidation.service";

function webhookRow(
  input: Partial<DunnWebhookStoreDay> &
    Pick<DunnWebhookStoreDay, "storeId" | "businessDate">,
): DunnWebhookStoreDay {
  const row = {
    storeName: `Store ${input.storeId}`,
    closedCheckCount: 10,
    closedSalesCents: 10_000,
    excludedGiftCardCents: 0,
    nonClosedCheckCount: 0,
    nonClosedSalesCents: 0,
    sourceSystems: ["plum"],
    latestIngestedAt: "2026-01-21 10:00:00.000",
    ...input,
  };
  return {
    ...row,
    adjustedClosedSalesCents:
      input.adjustedClosedSalesCents ??
      row.closedSalesCents - row.excludedGiftCardCents,
  };
}

function scrapedRow(
  input: Partial<DunnScrapedStoreDay> &
    Pick<DunnScrapedStoreDay, "storeId" | "businessDate">,
): DunnScrapedStoreDay {
  return {
    storeName: `Store ${input.storeId}`,
    transactions: 10,
    salesCents: 10_000,
    noData: false,
    source: "plum_pos",
    ...input,
  };
}

test("Dunn validation ends on the prior Los Angeles business date", () => {
  assert.equal(
    dunnDataValidationEndDate(new Date("2026-08-13T21:00:00Z")),
    "2026-08-12",
  );
  assert.equal(
    dunnDataValidationEndDate(new Date("2026-08-13T06:30:00Z")),
    "2026-08-11",
  );
});

test("Dunn query validates dates and aggregates only closed checks", () => {
  const sql = buildDunnDataValidationQuery({
    startDate: "2026-01-01",
    endDate: "2026-01-31",
  });
  assert.match(sql, /gcp_bronze\.dunn_checks_combined_latest/);
  assert.match(sql, /gcp_bronze\.plum_items_latest/);
  assert.match(sql, /check_status[\s\S]*'closed'/);
  assert.match(sql, /GiftCardActivate/);
  assert.match(sql, /GiftCardAddValue/);
  assert.match(sql, /BulkGiftCard/);
  assert.match(sql, /adjusted_closed_sales_cents/);
  assert.match(sql, /restaurant = 'dunn_brothers'/);
  assert.throws(() =>
    buildDunnDataValidationQuery({
      startDate: "2026-01-01' OR true",
      endDate: "2026-01-31",
    }),
  );
});

test("compares adjusted webhook sales while retaining raw gift-card lineage", () => {
  const businessDate = "2026-07-20";
  const report = buildDunnDataValidationResponse(
    [
      webhookRow({
        storeId: "1",
        businessDate,
        closedSalesCents: 11_500,
        excludedGiftCardCents: 1_500,
        adjustedClosedSalesCents: 10_000,
      }),
    ],
    [scrapedRow({ storeId: "1", businessDate, salesCents: 10_000 })],
    "2026-07-21",
  );

  assert.equal(report.summary.rawWebhookSalesCents, 11_500);
  assert.equal(report.summary.excludedGiftCardCents, 1_500);
  assert.equal(report.summary.webhookSalesCents, 10_000);
  assert.equal(report.summary.salesDifferenceCents, 0);
  assert.equal(report.summary.salesAccuracyPct, 100);
  assert.equal(report.status, "healthy");

  const store = report.days
    .find((day) => day.businessDate === businessDate)
    ?.stores.at(0);
  assert.equal(store?.rawWebhookSalesCents, 11_500);
  assert.equal(store?.excludedGiftCardCents, 1_500);
  assert.equal(store?.webhookSalesCents, 10_000);
});

test("excludes pre-webhook scrape rows and exposes coverage gaps", () => {
  const scrapedRows = [
    scrapedRow({
      storeId: "1",
      businessDate: "2026-01-10",
      salesCents: 5_000,
      transactions: 5,
    }),
    scrapedRow({ storeId: "1", businessDate: "2026-01-20" }),
    scrapedRow({
      storeId: "2",
      businessDate: "2026-01-20",
      salesCents: 5_000,
      transactions: 5,
    }),
  ];
  const webhookRows = [
    webhookRow({ storeId: "1", businessDate: "2026-01-20" }),
    webhookRow({
      storeId: "3",
      businessDate: "2026-01-20",
      closedSalesCents: 2_000,
      closedCheckCount: 2,
    }),
  ];

  const report = buildDunnDataValidationResponse(
    webhookRows,
    scrapedRows,
    "2026-01-21",
    new Date("2026-01-22T12:00:00Z"),
  );

  assert.equal(report.summary.preWebhookStoreDays, 1);
  assert.equal(report.summary.preWebhookSalesCents, 5_000);
  assert.equal(report.summary.scrapedStoreDays, 2);
  assert.equal(report.summary.webhookStoreDays, 2);
  assert.equal(report.summary.matchedStoreDays, 1);
  assert.equal(report.summary.missingWebhookStoreDays, 1);
  assert.equal(report.summary.webhookOnlyStoreDays, 1);
  assert.equal(report.summary.coveragePct, 50);
  assert.equal(report.summary.scrapedSalesCents, 15_000);
  assert.equal(report.summary.webhookSalesCents, 12_000);
  assert.equal(report.summary.salesDifferenceCents, -3_000);
  assert.equal(report.status, "review");

  const january = report.months.find((month) => month.month === "2026-01");
  assert.equal(january?.preWebhookStoreDays, 1);
  assert.equal(january?.scrapedSalesCents, 15_000);

  const january20 = report.days.find(
    (day) => day.businessDate === "2026-01-20",
  );
  assert.equal(january20?.stores.length, 3);
  assert.equal(
    january20?.stores.find((store) => store.storeId === "1")?.status,
    "healthy",
  );
  assert.equal(
    january20?.stores.find((store) => store.storeId === "2")?.status,
    "review",
  );
  assert.equal(
    january20?.stores.find((store) => store.storeId === "3")?.status,
    "review",
  );
});

test("returns five recent dates and marks T-1 pending", () => {
  const endDate = "2026-08-12";
  const report = buildDunnDataValidationResponse(
    [webhookRow({ storeId: "1", businessDate: endDate })],
    [scrapedRow({ storeId: "1", businessDate: endDate })],
    endDate,
  );

  assert.deepEqual(
    report.days.map((day) => day.businessDate),
    ["2026-08-12", "2026-08-11", "2026-08-10", "2026-08-09", "2026-08-08"],
  );
  assert.equal(report.days[0].status, "pending");
  assert.equal(report.days[0].stores[0].status, "pending");
});
