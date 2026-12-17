import assert from "node:assert/strict";
import test from "node:test";

import { toastIngestionTestUtils } from "./toastIngestion.service";

test("parses captured Toast net sales while reporting unavailable daily metrics", () => {
  const parsed = toastIngestionTestUtils.parseToastMetrics(
    {
      businessDate: "2026-08-25",
      operationName: "GetRestaurantMetrics",
      requestVariables: {},
      httpStatus: 200,
      responseBody: {
        data: {
          getRestaurantMetrics: {
            orderMetrics: {
              netSales: {
                totals: { current: { amount: "7164.06" } },
                hourly: [
                  {
                    current: { amount: "12.98" },
                    startTime: "2026-08-25T09:00:00.000Z",
                  },
                ],
              },
              discountAmount: {
                totals: { current: { amount: "55.18" } },
              },
            },
          },
        },
      },
    },
    "America/New_York",
  );

  assert.equal(parsed.netSales, "7164.06");
  assert.equal(parsed.discountAmount, "55.18");
  assert.equal(parsed.completeForDailySales, false);
  assert.deepEqual(parsed.missingMetrics, [
    "trans_count",
    "gross_sales",
    "tax",
  ]);
  assert.deepEqual(parsed.hourly, [
    {
      hourIndex: 5,
      transCount: null,
      netSales: "12.98",
      grossSales: null,
      tax: null,
      guestCount: null,
    },
  ]);
});

test("marks a complete zero Toast day as no data", () => {
  const zeroMetric = {
    totals: { current: { amount: "0" } },
    hourly: [],
  };
  const parsed = toastIngestionTestUtils.parseToastMetrics(
    {
      businessDate: "2026-08-25",
      operationName: "GetRestaurantMetrics",
      requestVariables: {},
      httpStatus: 200,
      responseBody: {
        data: {
          getRestaurantMetrics: {
            orderMetrics: {
              netSales: zeroMetric,
              grossSales: zeroMetric,
              taxAmount: zeroMetric,
              orderCount: zeroMetric,
            },
          },
        },
      },
    },
    "America/New_York",
  );

  assert.equal(parsed.completeForDailySales, true);
  assert.equal(parsed.noData, true);
  assert.deepEqual(parsed.missingMetrics, []);
});

test("combines repeated local-hour buckets across daylight-saving fallback", () => {
  const parsed = toastIngestionTestUtils.parseToastMetrics(
    {
      businessDate: "2026-11-01",
      operationName: "GetRestaurantMetrics",
      requestVariables: {},
      httpStatus: 200,
      responseBody: {
        data: {
          getRestaurantMetrics: {
            orderMetrics: {
              netSales: {
                totals: { current: { amount: "30.00" } },
                hourly: [
                  {
                    current: { amount: "10.00" },
                    startTime: "2026-11-01T05:00:00.000Z",
                  },
                  {
                    current: { amount: "20.00" },
                    startTime: "2026-11-01T06:00:00.000Z",
                  },
                ],
              },
            },
          },
        },
      },
    },
    "America/New_York",
  );

  assert.deepEqual(parsed.hourly, [
    {
      hourIndex: 1,
      transCount: null,
      netSales: "30.00",
      grossSales: null,
      tax: null,
      guestCount: null,
    },
  ]);
});

test("parses the Toast Sales Summary report into daily, hourly, and breakdown metrics", () => {
  const parsed = toastIngestionTestUtils.parseToastMetrics(
    {
      businessDate: "2026-08-24",
      operationName: "SalesSummaryReport",
      requestVariables: {},
      httpStatus: 200,
      responseBody: {
        trendsByDate: [
          {
            yyyymmdd: "20260824",
            orderCount: 584,
            guestCount: 601,
            netSales: 9995.07,
          },
        ],
        trendsByHour: [
          {
            hourOfDay: 9,
            orderCount: 41,
            guestCount: 43,
            netSales: 712.34,
          },
        ],
        netSales: [
          {
            grossSales: 10069.08,
            discountAmount: -74.01,
            refundAmount: 15,
            netSales: 9995.07,
          },
        ],
        revenueSummary: [
          {
            netSales: 9995.07,
            taxAmount: 599.06,
            tipsAmount: 812.45,
          },
        ],
        diningOptions: [
          {
            diningOptionName: "Dine In",
            orderCount: 300,
            guestCount: 320,
            itemCount: 715,
            grossSales: 5600,
            netSales: 5550,
            taxAmount: 333,
          },
          {
            diningOptionName: "Takeout",
            orderCount: 284,
            guestCount: 281,
            itemCount: 640,
            grossSales: 4469.08,
            netSales: 4445.07,
            taxAmount: 266.06,
          },
        ],
      },
    },
    "America/New_York",
  );

  assert.equal(parsed.transCount, 584);
  assert.equal(parsed.netSales, "9995.07");
  assert.equal(parsed.grossSales, "10069.08");
  assert.equal(parsed.tax, "599.06");
  assert.equal(parsed.discountAmount, "74.01");
  assert.equal(parsed.guestCount, 601);
  assert.equal(parsed.itemCount, "1355.000");
  assert.equal(parsed.refundAmount, "15.00");
  assert.equal(parsed.tipAmount, "812.45");
  assert.equal(parsed.completeForDailySales, true);
  assert.deepEqual(parsed.hourly, [
    {
      hourIndex: 9,
      transCount: 41,
      netSales: "712.34",
      grossSales: null,
      tax: null,
      guestCount: 43,
    },
  ]);
  assert.equal(parsed.breakdowns.length, 6);
  assert.deepEqual(
    parsed.breakdowns
      .filter((row) => row.sectionKey === "dining_options")
      .map((row) => row.dimensionName),
    ["Dine In", "Takeout"],
  );
});

test("a blank hourly sale with an order remains null only when daily totals reconcile", () => {
  const body = {
    trendsByDate: [{ yyyymmdd: 20261206, orderCount: 2 }],
    trendsByHour: [
      { hourOfDay: 10, netSales: 4, orderCount: 1 },
      { hourOfDay: 18, netSales: null, orderCount: 1 },
    ],
    netSales: [{ netSales: 4, grossSales: 4 }],
    revenueSummary: [{ taxAmount: 0.4 }],
  };
  const parse = () =>
    toastIngestionTestUtils.parseToastMetrics(
      {
        businessDate: "2026-12-06",
        operationName: "SalesSummaryReport",
        requestVariables: {},
        httpStatus: 200,
        responseBody: body,
      },
      "America/New_York",
    );
  const row = parse().hourly[1];
  assert.equal(row.transCount, 1);
  assert.equal(row.netSales, null);
  body.netSales[0].netSales = 4.01;
  assert.throws(parse, /incomplete/);
  body.netSales[0].netSales = 4;
  body.trendsByDate[0].orderCount = 3;
  assert.throws(parse, /incomplete/);
});
