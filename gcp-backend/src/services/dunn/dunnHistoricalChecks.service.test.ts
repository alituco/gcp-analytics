import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const testRequire = createRequire(__filename);

function installModuleStub(modulePath: string, exports: object): void {
  const filename = testRequire.resolve(modulePath);
  testRequire.cache[filename] = {
    id: filename,
    filename,
    path: filename,
    exports,
    loaded: true,
    children: [],
    paths: [],
  } as unknown as NodeModule;
}

let listInput: unknown = null;
let detailInput: unknown = null;
let storeInput: unknown = null;
let summaryInput: unknown = null;

const check = (id: number, date = "2026-01-15") => ({
  historicalCheckId: String(id),
  checkId: `source-${id}`,
  referenceNumber: `reference-${id}`,
  checkNumber: String(id),
  storeId: "11",
  storeKey: "42",
  storeName: "Savage",
  businessDate: date,
  checkTimestamp: null,
  status: "closed",
  terminalName: null,
  orderTypeName: null,
  orderChannelName: null,
  itemCount: 1,
  grossSalesAmount: "5.25",
  discountAmount: "0.00",
  netSalesAmount: "5.25",
  taxAmount: "0.40",
  serviceChargeAmount: "0.00",
  tipAmount: "0.00",
  amountDue: "5.65",
  amountPaid: "5.65",
});

installModuleStub("../../repositories/dunnHistoricalChecks.repo", {
  listDunnHistoricalCheckRecords: async (input: unknown) => {
    listInput = input;
    return [check(103), check(102), check(101)];
  },
  getDunnHistoricalCheckDetailRecord: async (input: unknown) => {
    detailInput = input;
    const historicalCheckId = String(
      (input as { historicalCheckId?: unknown }).historicalCheckId ?? "",
    );
    if (historicalCheckId === "104") {
      return {
        ...check(104),
        sourceSystem: "qu_historical_export",
        sourceStoreId: "42",
        receiptPayload: null,
        receiptText: null,
        sanitizerVersion: null,
      };
    }
    return {
      ...check(103),
      sourceSystem: "plum_pos",
      sourceStoreId: "42",
      receiptPayload: {
        customerName: "must not leak",
        paymentToken: "must not leak",
        items: [
          {
            lineId: "1",
            name: "Latte",
            quantity: "1",
            unitPriceAmount: "5.25",
            netAmount: "5.25",
            category: "Beverage",
            cardNumber: "must not leak",
            modifiers: [
              { name: "Oat milk", amount: "0.75", paymentToken: "hidden" },
            ],
          },
        ],
      },
      receiptText: [
        "DUNN BROTHERS",
        "042 Savage",
        "01/15/2026 11:05 PM",
        "Check [REDACTED]",
        "Latte                 5.25",
      ].join("\n"),
      sanitizerVersion: "receipt-text-v1",
    };
  },
  listDunnHistoricalCheckStoreRecords: async (input: unknown) => {
    storeInput = input;
    return {
      stores: [
        {
          storeId: "12",
          storeKey: "2",
          name: "Hennepin Ave",
          isActive: false,
        },
      ],
      availability: { startDate: "2016-05-01", endDate: "2025-12-17" },
    };
  },
  summarizeDunnHistoricalCheckRecords: async (input: unknown) => {
    summaryInput = input;
    return {
      checkCount: 42,
      itemCount: 120,
      grossSalesAmount: "1250.50",
      discountAmount: "50.50",
      netSalesAmount: "1200.00",
      taxAmount: "96.00",
      serviceChargeAmount: "1.25",
      tipAmount: "50.00",
      amountDue: "1297.25",
      amountPaid: "1347.25",
    };
  },
});

const service = testRequire(
  "./dunnHistoricalChecks.service",
) as typeof import("./dunnHistoricalChecks.service");

test.beforeEach(() => {
  listInput = null;
  detailInput = null;
  storeInput = null;
  summaryInput = null;
});

test("requires a bounded date window and validates cursor input", () => {
  assert.throws(
    () => service.parseDunnHistoricalCheckListQuery({}),
    service.DunnHistoricalChecksValidationError,
  );
  assert.throws(
    () =>
      service.parseDunnHistoricalCheckListQuery({
        startDate: "2025-01-01",
        endDate: "2026-01-02",
      }),
    /cannot exceed 366 days/,
  );
  assert.throws(
    () =>
      service.parseDunnHistoricalCheckListQuery({
        startDate: "2026-01-01",
        endDate: "2026-01-31",
        cursor: "not+base64",
      }),
    /cursor is invalid/,
  );
});

test("returns a stable opaque cursor and passes only authorized stores", async () => {
  const response = await service.listDunnHistoricalChecks({
    query: {
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      storeId: "11",
      limit: "2",
    },
    allowedStoreIds: [12, 11, 11],
  });

  assert.equal(response.checks.length, 2);
  assert.equal(response.page.hasMore, true);
  assert.match(response.page.nextCursor ?? "", /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(listInput, {
    brandKey: "dunn_brothers",
    allowedStoreIds: [11, 12],
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    storeId: 11,
    checkId: null,
    status: null,
    cursor: null,
    limit: 2,
  });

  const decoded = service.parseDunnHistoricalCheckListQuery({
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    cursor: response.page.nextCursor,
  });
  assert.deepEqual(decoded.cursor, {
    businessDate: "2026-01-15",
    historicalCheckId: "102",
  });
});

test("rejects an explicit store outside the account scope before querying", async () => {
  await assert.rejects(
    service.listDunnHistoricalChecks({
      query: {
        startDate: "2026-01-01",
        endDate: "2026-01-31",
        storeId: "999",
      },
      allowedStoreIds: [11],
    }),
    service.DunnHistoricalChecksForbiddenError,
  );
  assert.equal(listInput, null);
});

test("store metadata uses the authorized scope and preserves archive bounds", async () => {
  const response = await service.listDunnHistoricalCheckStores({
    allowedStoreIds: [12, 11, 12],
  });
  assert.deepEqual(storeInput, {
    brandKey: "dunn_brothers",
    allowedStoreIds: [11, 12],
  });
  assert.deepEqual(response, {
    brandKey: "dunn_brothers",
    stores: [
      {
        storeId: "12",
        storeKey: "2",
        name: "Hennepin Ave",
        isActive: false,
      },
    ],
    availability: { startDate: "2016-05-01", endDate: "2025-12-17" },
  });
});

test("summary uses the full filtered store scope without pagination", async () => {
  const response = await service.summarizeDunnHistoricalChecks({
    query: {
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      storeId: "11",
      checkId: "source-7",
    },
    allowedStoreIds: [12, 11, 11],
  });

  assert.deepEqual(summaryInput, {
    brandKey: "dunn_brothers",
    allowedStoreIds: [11, 12],
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    storeId: 11,
    checkId: "source-7",
    status: null,
  });
  assert.equal(response.brandKey, "dunn_brothers");
  assert.equal(response.totals.checkCount, 42);
  assert.equal(response.totals.netSalesAmount, "1200.00");
  assert.equal(response.totals.taxAmount, "96.00");
});

test("detail allow-lists receipt fields and never exposes customer or payment data", async () => {
  const response = await service.getDunnHistoricalCheck({
    historicalCheckId: "103",
    allowedStoreIds: [11],
  });

  assert.deepEqual(detailInput, {
    brandKey: "dunn_brothers",
    allowedStoreIds: [11],
    historicalCheckId: "103",
  });
  assert.equal(response?.check.receipt?.items[0]?.name, "Latte");
  assert.equal(
    response?.check.receipt?.receiptText,
    [
      "DUNN BROTHERS",
      "042 Savage",
      "01/15/2026 11:05 PM",
      "Check 103",
      "Latte                 5.25",
    ].join("\n"),
  );
  assert.deepEqual(response?.check.receipt?.items[0]?.modifiers, [
    { name: "Oat milk", amount: "0.75" },
  ]);
  const serialized = JSON.stringify(response);
  assert.doesNotMatch(serialized, /customerName|paymentToken|cardNumber/);
});

test("detail represents a source receipt gap explicitly as null", async () => {
  const response = await service.getDunnHistoricalCheck({
    historicalCheckId: "104",
    allowedStoreIds: [11],
  });

  assert.equal(response?.check.receipt, null);
  assert.equal(response?.check.checkId, "source-104");
});
