import assert from "node:assert/strict";
import test from "node:test";
import {
  streamAthenaQueryRows,
  type AthenaQueryRow,
} from "../../athena/athena.service";
import { dunnHotColdAthenaSourceTables } from "../hotCold/sourceQuery.service";
import { buildItemSalesExportSql } from "./queries";

type FixtureItem = {
  qty: number;
  amount: number;
  itemID?: string;
  buttonName?: string;
  pjn?: number;
  itemDiscount?: number;
  ticketDiscount?: number;
  tacitItems?: string;
};
type FixtureCheck = {
  items: FixtureItem[];
  billDetails?: Record<string, unknown>[];
  isRefund?: boolean | string;
  orderType?: string;
  voids?: Record<string, unknown>[];
  comps?: Record<string, unknown>[];
  discounts?: Record<string, unknown>[];
  payments?: Record<string, unknown>[];
  netSales?: number;
  subtotal?: number;
  grossAmount?: number;
  total?: number | string | null;
  totalAmount?: number | string | null;
  discount?: number;
  checkNum?: string;
  checkStatus?: string;
  sourceDate?: string;
  versionTimestamp?: string;
};
type FixtureCase = {
  label: string;
  checks: FixtureCheck[];
  quantity: number;
  netCents: number;
  quantityReview?: number;
  netReview?: number;
};

function literal(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

// Replace physical tables in the complete production query, so latest receipt
// selection, status handling, exact item identity, coverage and adjustments all
// execute unchanged. These inline fixtures must never read a real source table.
function fixtureSql(
  cases: Pick<FixtureCase, "label" | "checks">[],
  selections = cases.map((entry, index) => ({
    itemId: String(10000 + index),
    itemName: entry.label,
    buttonNames: [entry.label],
  })),
): { sql: string; checkCount: number } {
  const date = "2026-10-26";
  const sourceThroughDate = "2026-10-27";
  const checkValues: string[] = [];
  const itemValues: string[] = [];
  const checkIdentities = new Set<string>();
  for (const [index, entry] of cases.entries()) {
    for (const check of entry.checks) {
      const {
        checkNum = String(checkValues.length + 1),
        checkStatus = "Closed",
        sourceDate = date,
        versionTimestamp = `${date} 12:00:00`,
        ...receipt
      } = check;
      checkIdentities.add(checkNum);
      const sourceKey = `fixture/${sourceDate}/${checkNum}-${checkValues.length}.json`;
      const items = check.items.map((item, itemIndex) => ({
        ...item,
        itemID: item.itemID ?? selections[index].itemId,
        buttonName: item.buttonName ?? entry.label,
        jn: itemIndex + 1,
      }));
      const gross =
        check.grossAmount ?? items.reduce((sum, item) => sum + item.amount, 0);
      const net =
        check.netSales ??
        items.reduce(
          (sum, item) =>
            sum +
            item.amount -
            (item.itemDiscount ?? 0) -
            (item.ticketDiscount ?? 0),
          0,
        );
      const checkJson = {
        voids: [],
        comps: [],
        discounts: [],
        discount: 0,
        netSales: net,
        grossAmount: gross,
        total: net,
        totalAmount: net,
        ...receipt,
        status: checkStatus,
        items,
      };
      checkValues.push(
        `(${literal(checkNum)},${literal(checkStatus)},${literal(sourceKey)},${literal(sourceDate)},TIMESTAMP ${literal(versionTimestamp)},${literal(JSON.stringify(checkJson))},${net},${gross})`,
      );
      for (const item of items) {
        itemValues.push(
          `(${literal(checkNum)},${literal(checkStatus)},${literal(sourceKey)},${literal(sourceDate)},TIMESTAMP ${literal(versionTimestamp)},${literal(String(item.jn))},${literal(item.itemID)},${literal(item.buttonName)},${item.qty},${item.amount},${literal(JSON.stringify(item))})`,
        );
      }
    }
  }
  const generated = buildItemSalesExportSql({
    startDate: date,
    endDate: date,
    sourceThroughDate,
    storeIds: [42],
    items: selections,
  });
  assert.match(generated, /^\s*WITH\b/);
  const tables = dunnHotColdAthenaSourceTables();
  assert.equal(
    generated.split(tables.checks).length,
    3,
    "Replace both check table references",
  );
  assert.equal(
    generated.split(tables.items).length,
    2,
    "Replace the item table reference",
  );
  const production = generated
    .replaceAll(tables.checks, "fixture_documents")
    .replaceAll(tables.items, "fixture_items")
    .replace(/^\s*WITH\b/, "");
  // Fail before network access if a real FROM/JOIN table survived replacement.
  assert.doesNotMatch(
    production.replace(/\bIS\s+NOT\s+DISTINCT\s+FROM\b/gi, "NULL_SAFE_EQUAL"),
    /\b(?:FROM|JOIN)\s+[\w"]+\.[\w"]/i,
  );
  const fixtures = `fixture_documents AS (
 SELECT 'dunn_brothers' AS restaurant,'42' AS site_id,DATE '${date}' AS busi_date,
 check_num,check_num AS order_num,check_status,source_key,dt,
 version_timestamp AS opened_at,
 CASE WHEN check_status = 'Closed' THEN version_timestamp ELSE CAST(NULL AS timestamp) END AS closed_at,
 check_text AS check_json,CAST(net_cents AS bigint) AS net_sales,
 CAST(gross_cents AS bigint) AS gross_amount
 FROM (VALUES ${checkValues.join(",")}) AS t(check_num,check_status,source_key,dt,version_timestamp,check_text,net_cents,gross_cents)
), fixture_items AS (
 SELECT 'dunn_brothers' AS restaurant,'42' AS site_id,DATE '${date}' AS busi_date,
 check_num,check_num AS order_num,check_status,source_key,dt,
 '1' AS timeslip_id,item_jn,item_id,button_name,CAST(qty AS double) AS qty,
 CAST(amount AS bigint) AS amount,item_text AS item_json,
 version_timestamp AS ingested_at
 FROM (VALUES ${itemValues.join(",")}) AS t(check_num,check_status,source_key,dt,version_timestamp,item_jn,item_id,button_name,qty,amount,item_text)
)`;
  return {
    sql: `WITH ${fixtures},\n${production}`,
    checkCount: checkIdentities.size,
  };
}

async function runFixture({ sql, checkCount }: ReturnType<typeof fixtureSql>) {
  const rows: AthenaQueryRow[] = [];
  const result = await streamAthenaQueryRows(
    sql,
    async (batch) => {
      rows.push(...batch);
    },
    { timeoutMs: 100_000 },
  );
  assert.equal(
    result.dataScannedBytes,
    0,
    "Fixtures must not scan source tables",
  );
  const coverage = rows.filter((row) => row.row_type === "coverage");
  assert.equal(coverage.length, 1);
  assert.equal(Number(coverage[0].check_count), checkCount);
  assert.equal(Number(coverage[0].item_check_count), checkCount);
  assert.equal(Number(coverage[0].source_conflict), 0);
  return {
    result,
    checkCount,
    totals: rows.filter((row) => row.row_type === "item"),
  };
}

function assertFixtureTotals(cases: FixtureCase[], totals: AthenaQueryRow[]) {
  const bySelection = new Map(
    totals.map((row) => [Number(row.selection_index), row]),
  );
  assert.equal(bySelection.size, totals.length);
  const actual = cases.map(({ label }, index) => {
    const row = bySelection.get(index);
    // A covered day without a selected item is zero-filled by the CSV service.
    return [
      label,
      ...(row
        ? [
            row.quantity,
            row.net_sales_cents,
            row.quantity_review_checks,
            row.net_review_checks,
            row.adjustment_unresolved,
          ].map((value) => {
            assert.ok(value != null && value !== "", label);
            return Number(value);
          })
        : [0, 0, 0, 0, 0]),
    ];
  });
  const expected = cases.map(
    ({ label, quantity, netCents, quantityReview = 0, netReview = 0 }) => [
      label,
      quantity,
      netCents,
      quantityReview,
      netReview,
      Number(quantityReview > 0 || netReview > 0),
    ],
  );
  assert.deepEqual(actual, expected);
}

test(
  "Dunn receipt fixtures preserve latest open and closed quantities, exact item identity and conservative adjustments",
  {
    skip:
      process.env.RUN_DUNN_ITEM_SALES_ATHENA_TESTS !== "true"
        ? "Set RUN_DUNN_ITEM_SALES_ATHENA_TESTS=true for the zero-source-scan Athena fixture"
        : false,
    timeout: 120_000,
  },
  async (context) => {
    const zeroTotals = {
      netSales: 0,
      grossAmount: 0,
      total: 0,
      totalAmount: 0,
    };
    function discountedVoid(itemID: string): FixtureCheck {
      return {
        ...zeroTotals,
        orderType: "QuickSale",
        isRefund: false,
        discount: 0,
        discounts: [{ amount: 0 }, { amount: 0 }, { amount: 0 }, { amount: 0 }],
        items: [{ qty: 1, amount: 2300, ticketDiscount: 1600 }],
        voids: [
          { itemID: "3985", qty: 1, amount: 0 },
          { itemID: "3997", qty: 1, amount: 125 },
          { itemID: "4051", qty: 1, amount: 0 },
          { itemID: "3598", qty: 1, amount: 439 },
          { itemID, qty: 1, amount: 2300 },
        ],
      };
    }
    const cases: FixtureCase[] = [
      {
        label: "Explicit refund",
        checks: [{ isRefund: true, items: [{ qty: 2, amount: -1000 }] }],
        quantity: 0,
        netCents: -1000,
      },
      {
        label: "Refund order type",
        checks: [
          {
            isRefund: false,
            orderType: " ReFuNd ",
            items: [{ qty: 1, amount: -300 }],
          },
        ],
        quantity: 0,
        netCents: -300,
      },
      {
        label: "Unmarked negative price",
        checks: [
          {
            isRefund: "invalid",
            orderType: "Sale",
            items: [{ qty: 1, amount: -300 }],
          },
        ],
        quantity: 1,
        netCents: -300,
      },
      {
        label: "Free sale",
        checks: [{ items: [{ qty: 2, amount: 0 }] }],
        quantity: 2,
        netCents: 0,
      },
      {
        label: "Signed nonrefund",
        checks: [{ isRefund: false, items: [{ qty: -0.5, amount: -200 }] }],
        quantity: -0.5,
        netCents: -200,
      },
      {
        label: "Signed explicit refund",
        checks: [{ isRefund: true, items: [{ qty: -1, amount: -500 }] }],
        quantity: 0,
        netCents: -500,
      },
      {
        label: "Refund child",
        checks: [
          {
            isRefund: true,
            items: [
              {
                itemID: "9000",
                buttonName: "Unselected parent",
                qty: 2,
                amount: -1000,
              },
              { qty: 2, amount: 0, pjn: 1 },
            ],
          },
        ],
        quantity: 0,
        netCents: 0,
      },
      {
        label: "Sale and refund",
        checks: [
          { items: [{ qty: 3, amount: 1500 }] },
          { isRefund: true, items: [{ qty: 1, amount: -500 }] },
        ],
        quantity: 3,
        netCents: 1000,
      },
      {
        label: "Ordinary void",
        checks: [
          {
            items: [{ qty: 3, amount: 1500 }],
            voids: [{ itemID: "10008", qty: 1, amount: 500 }],
          },
        ],
        quantity: 2,
        netCents: 1000,
      },
      {
        label: "Refund with void",
        checks: [
          {
            isRefund: true,
            items: [{ qty: 2, amount: -1000 }],
            voids: [{ itemID: "10009", qty: 1, amount: 500 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        netReview: 1,
      },
      {
        label: "Unidentified void",
        checks: [
          {
            items: [{ qty: 2, amount: 1000 }],
            voids: [{ qty: 1, amount: 500 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label: "Discounted void",
        checks: [
          {
            items: [{ qty: 2, amount: 1000, itemDiscount: 100 }],
            voids: [{ itemID: "10011", qty: 1, amount: 500 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label: "Ambiguous alias void",
        checks: [
          {
            items: [
              { qty: 2, amount: 1000 },
              { qty: 1, amount: 500, buttonName: "Other exact name" },
            ],
            voids: [{ itemID: "10012", qty: 1, amount: 500 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label: "Comp remains unresolved",
        checks: [
          { items: [{ qty: 1, amount: 500 }], comps: [{ amount: 100 }] },
        ],
        quantity: 1,
        netCents: 0,
        netReview: 1,
      },
      {
        label: "Similar nonrefund type",
        checks: [{ orderType: "Refunded", items: [{ qty: 1, amount: 500 }] }],
        quantity: 1,
        netCents: 500,
      },
      {
        label: "Open sale",
        checks: [
          {
            checkStatus: "Open",
            payments: [
              { status: "Cancelled", amount: 699 },
              { status: "Declined", amount: 699 },
            ],
            items: [{ qty: 1, amount: 699 }],
          },
        ],
        quantity: 1,
        netCents: 699,
      },
      {
        label: "Exact ID and name only",
        checks: [
          {
            items: [
              { qty: 1, amount: 500 },
              {
                qty: 7,
                amount: 3500,
                buttonName: "Different name for same ID",
              },
              { qty: 9, amount: 4500, itemID: "9001" },
            ],
          },
        ],
        quantity: 1,
        netCents: 500,
      },
      {
        label: "Newer closed receipt replaces open",
        checks: [
          {
            checkNum: "versioned-closed",
            checkStatus: "Open",
            items: [{ qty: 9, amount: 4500 }],
          },
          {
            checkNum: "versioned-closed",
            checkStatus: "Closed",
            sourceDate: "2026-10-27",
            items: [{ qty: 2, amount: 1000 }],
          },
        ],
        quantity: 2,
        netCents: 1000,
      },
      {
        label: "Newer open receipt replaces closed",
        checks: [
          {
            checkNum: "versioned-open",
            checkStatus: "Closed",
            items: [{ qty: 9, amount: 4500 }],
          },
          {
            checkNum: "versioned-open",
            checkStatus: "Open",
            versionTimestamp: "2026-10-26 13:00:00",
            items: [{ qty: 3, amount: 1500 }],
          },
        ],
        quantity: 3,
        netCents: 1500,
      },
      {
        label: "Fully voided duplicate paid test lines",
        checks: [
          {
            ...zeroTotals,
            items: [
              { qty: 1, amount: 699 },
              { qty: 1, amount: 699 },
            ],
            voids: [{ itemID: "10019", qty: 1, amount: 699, type: "Test" }],
          },
        ],
        quantity: 0,
        netCents: 0,
      },
      {
        label: "Fully discounted sale survives",
        checks: [
          {
            netSales: 0,
            total: 0,
            totalAmount: 0,
            discount: 1000,
            items: [{ qty: 2, amount: 1000, itemDiscount: 1000 }],
          },
        ],
        quantity: 2,
        netCents: 0,
      },
      {
        label: "Paid partial void retains remaining units",
        checks: [
          {
            netSales: 1000,
            grossAmount: 1000,
            total: 1000,
            totalAmount: 1000,
            items: [{ qty: 3, amount: 1500 }],
            voids: [{ itemID: "10021", qty: 1, amount: 500 }],
          },
        ],
        quantity: 2,
        netCents: 1000,
      },
      {
        label: "Free survivor prevents whole receipt zero",
        checks: [
          {
            ...zeroTotals,
            items: [
              { qty: 1, amount: 699 },
              { qty: 1, amount: 699 },
              {
                itemID: "8000",
                buttonName: "Unselected free survivor",
                qty: 1,
                amount: 0,
              },
            ],
            voids: [{ itemID: "10022", qty: 1, amount: 699 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label: "Same ID free survivor retains units",
        checks: [
          {
            ...zeroTotals,
            items: [
              { qty: 1, amount: 699 },
              { qty: 1, amount: 0 },
            ],
            voids: [{ itemID: "10023", qty: 1, amount: 699 }],
          },
        ],
        quantity: 1,
        netCents: 0,
      },
      {
        label: "Zero price partial void retains units",
        checks: [
          {
            ...zeroTotals,
            items: [{ qty: 2, amount: 0 }],
            voids: [{ itemID: "10024", qty: 1, amount: 0 }],
          },
        ],
        quantity: 1,
        netCents: 0,
      },
      {
        label: "Malformed void stays unresolved",
        checks: [
          {
            ...zeroTotals,
            items: [
              { qty: 1, amount: 699 },
              { qty: 1, amount: 699 },
            ],
            voids: [{ itemID: "10025", qty: "invalid", amount: 699 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label: "Missing total prevents whole receipt zero",
        checks: [
          {
            ...zeroTotals,
            total: null,
            items: [
              { qty: 1, amount: 699 },
              { qty: 1, amount: 699 },
            ],
            voids: [{ itemID: "10026", qty: 1, amount: 699 }],
          },
        ],
        quantity: 1,
        netCents: 699,
      },
      {
        label: "Malformed total prevents whole receipt zero",
        checks: [
          {
            ...zeroTotals,
            totalAmount: "invalid",
            items: [
              { qty: 1, amount: 699 },
              { qty: 1, amount: 699 },
            ],
            voids: [{ itemID: "10027", qty: 1, amount: 699 }],
          },
        ],
        quantity: 1,
        netCents: 699,
      },
      {
        label: "Free root partially voided beside paid root",
        checks: [
          {
            ...zeroTotals,
            items: [
              { qty: 2, amount: 0 },
              { itemID: "8000", buttonName: "Paid root", qty: 1, amount: 699 },
            ],
            voids: [
              { itemID: "10028", qty: 1, amount: 0 },
              { itemID: "8000", qty: 1, amount: 699 },
            ],
          },
        ],
        quantity: 1,
        netCents: 0,
      },
      {
        label: "Duplicate paid and free child test lines fully voided",
        checks: [
          {
            ...zeroTotals,
            items: [
              { qty: 1, amount: 699 },
              {
                itemID: "8000",
                buttonName: "Paid modifier",
                qty: 1,
                amount: 120,
                pjn: 1,
              },
              {
                itemID: "8001",
                buttonName: "Free modifier",
                qty: 1,
                amount: 0,
                pjn: 1,
              },
              { qty: 1, amount: 699 },
              {
                itemID: "8000",
                buttonName: "Paid modifier",
                qty: 1,
                amount: 120,
                pjn: 4,
              },
              {
                itemID: "8001",
                buttonName: "Free modifier",
                qty: 1,
                amount: 0,
                pjn: 4,
              },
            ],
            voids: [
              { itemID: "10029", qty: 1, amount: 699 },
              { itemID: "8000", qty: 1, amount: 120 },
              { itemID: "8001", qty: 1, amount: 0 },
            ],
          },
        ],
        quantity: 0,
        netCents: 0,
      },
      {
        label: "Unknown void ID prevents whole receipt zero",
        checks: [
          {
            ...zeroTotals,
            items: [
              { qty: 1, amount: 699 },
              { qty: 1, amount: 699 },
            ],
            voids: [
              { itemID: "10030", qty: 1, amount: 699 },
              { qty: 1, amount: 0 },
            ],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label: "Negative void stays unresolved",
        checks: [
          {
            ...zeroTotals,
            items: [
              { qty: 1, amount: 699 },
              { qty: 1, amount: 699 },
            ],
            voids: [{ itemID: "10031", qty: -1, amount: -699 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label: "Check discount prevents whole receipt zero",
        checks: [
          {
            ...zeroTotals,
            discount: 699,
            items: [
              { qty: 1, amount: 699 },
              { qty: 1, amount: 699 },
            ],
            voids: [{ itemID: "10032", qty: 1, amount: 699 }],
          },
        ],
        quantity: 1,
        netCents: 699,
      },
      {
        label: "Comp prevents whole receipt zero",
        checks: [
          {
            ...zeroTotals,
            comps: [{ amount: 699 }],
            items: [
              { qty: 1, amount: 699 },
              { qty: 1, amount: 699 },
            ],
            voids: [{ itemID: "10033", qty: 1, amount: 699 }],
          },
        ],
        quantity: 1,
        netCents: 0,
        netReview: 1,
      },

      {
        label: "Terminal receipts retain coverage but zero quantities",
        checks: [" cAnCeLlEd ", "CANCELED", "Void", "Voided", "Deleted"].map(
          (checkStatus) => ({
            checkStatus,
            items: [{ qty: 2, amount: 1398 }],
          }),
        ),
        quantity: 0,
        netCents: 0,
      },
      {
        label: "Newer cancelled receipt replaces closed",
        checks: [
          {
            checkNum: "versioned-cancelled",
            checkStatus: "Closed",
            items: [{ qty: 3, amount: 2097 }],
          },
          {
            checkNum: "versioned-cancelled",
            checkStatus: "Cancelled",
            sourceDate: "2026-10-27",
            items: [{ qty: 3, amount: 2097 }],
          },
        ],
        quantity: 0,
        netCents: 0,
      },
      {
        label: "Empty terminal receipt is covered alongside open sale",
        checks: [
          {
            checkStatus: "Cancelled",
            netSales: 699,
            grossAmount: 699,
            items: [],
          },
          { checkStatus: "Open", items: [{ qty: 1, amount: 699 }] },
        ],
        quantity: 1,
        netCents: 699,
      },
      {
        label: "Selected free survivor remains available beside paid ambiguity",
        checks: [
          {
            ...zeroTotals,
            items: [
              { qty: 1, amount: 0 },
              {
                itemID: "8000",
                buttonName: "Unselected paid item",
                qty: 1,
                amount: 699,
              },
              {
                itemID: "8000",
                buttonName: "Unselected paid item",
                qty: 1,
                amount: 699,
              },
            ],
            voids: [{ itemID: "8000", qty: 1, amount: 699 }],
          },
        ],
        quantity: 1,
        netCents: 0,
      },
      {
        label: "Negative price offset does not create zero-total ambiguity",
        checks: [
          {
            ...zeroTotals,
            items: [
              { qty: 2, amount: 1398 },
              {
                itemID: "8000",
                buttonName: "Negative price offset",
                qty: 1,
                amount: -699,
              },
            ],
            voids: [{ itemID: "10038", qty: 1, amount: 699 }],
          },
        ],
        quantity: 1,
        netCents: 699,
      },
      {
        label: "Arden Hills Holiday Blend sales and discounted full void",
        checks: [
          {
            checkNum: "119766",
            discount: 300,
            discounts: [{ amount: 300 }],
            grossAmount: 3041,
            netSales: 2689,
            total: 2741,
            totalAmount: 2741,
            items: [
              { qty: 1, amount: 2300, ticketDiscount: 231 },
              {
                itemID: "3403",
                buttonName: "LBuildYourOwnLatte",
                qty: 1,
                amount: 569,
                ticketDiscount: 57,
              },
              {
                itemID: "3985",
                buttonName: "Hot/Steamed",
                qty: 1,
                amount: 0,
                pjn: 2,
              },
              {
                itemID: "3989",
                buttonName: "CoconutMilk",
                qty: 1,
                amount: 120,
                ticketDiscount: 12,
                pjn: 2,
              },
            ],
          },
          { checkNum: "119875", ...discountedVoid("10039") },
          {
            checkNum: "119876",
            discount: 800,
            discounts: [{ amount: 800 }],
            items: [{ qty: 1, amount: 2300, ticketDiscount: 800 }],
          },
        ],
        quantity: 2,
        netCents: 3569,
      },
      {
        label:
          "Partial discounted void on a zero-total check remains unresolved",
        checks: [
          {
            ...discountedVoid("10040"),
            items: [{ qty: 2, amount: 4600, ticketDiscount: 1600 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label: "Unvoided free root prevents discounted whole-receipt proof",
        checks: [
          {
            ...discountedVoid("10041"),
            items: [
              { qty: 1, amount: 2300, ticketDiscount: 1600 },
              {
                itemID: "8000",
                buttonName: "Unvoided free root",
                qty: 1,
                amount: 0,
              },
            ],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label:
          "Nonzero discount history prevents discounted whole-receipt proof",
        checks: [{ ...discountedVoid("10042"), discounts: [{ amount: 1 }] }],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label:
          "Unreadable discount history prevents discounted whole-receipt proof",
        checks: [
          { ...discountedVoid("10043"), discounts: [{ amount: "invalid" }] },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label:
          "Missing discount amount prevents discounted whole-receipt proof",
        checks: [{ ...discountedVoid("10044"), discounts: [{}] }],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
    ];
    const { result, checkCount, totals } = await runFixture(fixtureSql(cases));
    assert.equal(totals.length, cases.length);
    assertFixtureTotals(cases, totals);
    context.diagnostic(
      `Athena ${result.queryExecutionId}: ${cases.length} cases, ${checkCount} covered checks, zero source bytes scanned`,
    );
  },
);

test(
  "Croissant defaults respect receipt-level selections, parent voids and exact POS IDs",
  {
    skip: process.env.RUN_DUNN_ITEM_SALES_ATHENA_TESTS !== "true",
    timeout: 220_000,
  },
  async () => {
    const bread = {
      itemId: "4128",
      itemName: "Sandwich bread",
      buttonNames: ["Croissant"],
    };
    const sandwich = {
      itemId: "3034",
      itemName: "Ham & Swiss",
      buttonNames: ["Ham&SwissCroissant"],
    };
    const removal = {
      itemId: "4128",
      itemName: "Omit bread",
      buttonNames: ["NoCroissant"],
    };
    const pending = { itemId: "2778", itemName: "Croissant", buttonNames: [] };
    function ham(qty: number, defaults = true): FixtureItem {
      return {
        itemID: "3034",
        buttonName: "Ham&SwissCroissant",
        qty,
        amount: 800 * qty,
        ...(defaults ? { tacitItems: '["4128","4107","4113","4199"]' } : {}),
      };
    }
    const explicit = { itemID: "4128", buttonName: "Croissant", pjn: 2 };
    const checks: FixtureCheck[] = [
      { items: [ham(30)] },
      {
        items: [
          ham(1),
          {
            itemID: "4127",
            buttonName: "GFEnglishMuffin",
            qty: 1,
            amount: 0,
            pjn: 1,
          },
        ],
      },
      { items: [ham(7)], voids: [{ itemID: "3034", qty: 2, amount: 1600 }] },
      // Explicit bread on a different sandwich overrides the default elsewhere on this check.
      {
        items: [
          ham(2),
          {
            itemID: "3000",
            buttonName: "CustomSandwich",
            qty: 6,
            amount: 4800,
          },
          { ...explicit, qty: 6, amount: 0 },
        ],
      },
      { items: [{ ...explicit, qty: 5, amount: 550, ticketDiscount: 48 }] },
      {
        items: [
          ham(2),
          { ...explicit, buttonName: "NoCroissant", qty: 1, amount: 0, pjn: 1 },
        ],
      },
      { items: [ham(1)], isRefund: true },
      { items: [ham(1)], checkStatus: "Cancelled" },
      // The ledger and final check totals identify a full void with duplicate retained lines.
      {
        items: [ham(1), ham(1)],
        voids: [{ itemID: "3034", qty: 1, amount: 800 }],
        grossAmount: 0,
        netSales: 0,
      },
      { checkNum: "9900", items: [ham(1)] },
      { checkNum: "9900", sourceDate: "2026-10-27", items: [ham(1, false)] },
    ];
    const { totals } = await runFixture(
      fixtureSql(
        [{ label: "Croissant", checks }],
        [bread, sandwich, removal, pending],
      ),
    );
    const values = totals
      .sort((a, b) => Number(a.selection_index) - Number(b.selection_index))
      .map((row) => [
        row.selection_index,
        Number(row.quantity),
        Number(row.net_sales_cents),
        Number(row.adjustment_unresolved),
      ]);
    assert.deepEqual(values, [
      ["0", 47, 502, 0],
      // Refund checks contribute no sold units, but retain their recorded amount.
      ["1", 41, 33600, 0],
      ["2", 1, 0, 0],
    ]);

    const ambiguous = await runFixture(
      fixtureSql(
        [
          {
            label: "Croissant",
            checks: [
              {
                items: [ham(1), ham(1, false)],
                voids: [{ itemID: "3034", qty: 1, amount: 800 }],
              },
            ],
          },
        ],
        [bread],
      ),
    );
    assert.equal(ambiguous.totals.length, 1);
    assert.equal(Number(ambiguous.totals[0].quantity_review_checks), 1);
    assert.equal(Number(ambiguous.totals[0].net_review_checks), 0);
    assert.equal(Number(ambiguous.totals[0].net_sales_cents), 0);
  },
);

test(
  "Item sales reconcile finalized guest bills, unpaid orders and discounted voids",
  {
    skip: process.env.RUN_DUNN_ITEM_SALES_ATHENA_TESTS !== "true",
    timeout: 120_000,
  },
  async (context) => {
    function bill(
      journals: number[],
      total: number,
      balance = 0,
      closed = true,
      billNumber = 1,
    ) {
      const guests = {
        1: { cn: billNumber, gn: 1, items: journals, subtotal: total },
      };
      return {
        cn: billNumber,
        subtotal: total,
        discountTotal: 0,
        compTotal: 0,
        total,
        balance,
        isOpen: !closed,
        isClosed: closed,
        guests: JSON.stringify(guests),
      };
    }

    const cases: FixtureCase[] = [
      {
        label: "Paid modifier on nested line",
        checks: [
          {
            netSales: 910,
            grossAmount: 910,
            items: [
              {
                itemID: "3034",
                buttonName: "Ham&SwissCroissant",
                qty: 1,
                amount: 800,
                tacitItems: '["4128"]',
              },
              {
                itemID: "3060",
                buttonName: "Build",
                pjn: 1,
                qty: 1,
                amount: 0,
              },
              { pjn: 2, qty: 1, amount: 110 },
              {
                itemID: "3034",
                buttonName: "Ham&SwissCroissant",
                qty: 1,
                amount: 800,
                tacitItems: '["4128"]',
              },
              { pjn: 4, qty: 1, amount: 110 },
              {
                itemID: "4128",
                buttonName: "Croissant",
                pjn: 4,
                qty: 1,
                amount: 110,
              },
            ],
            billDetails: [bill([1], 910)],
          },
        ],
        quantity: 1,
        netCents: 110,
      },
      {
        label: "Open check with separate paid and wholly unpaid bills",
        checks: [
          {
            checkStatus: "Open",
            items: [
              { qty: 1, amount: 400 },
              { qty: 2, amount: 800 },
            ],
            billDetails: [bill([1], 400), bill([2], 800, 800, false, 2)],
          },
        ],
        quantity: 1,
        netCents: 400,
      },
      {
        label: "Open unpaid muffin order",
        checks: [
          {
            checkStatus: "Open",
            items: [{ qty: 2, amount: 778 }],
            billDetails: [bill([1], 778, 778, false)],
            payments: [{ status: "Processing", total: 0, applied: 0 }],
          },
        ],
        quantity: 0,
        netCents: 0,
      },
      {
        label: "Open paid bill",
        checks: [
          {
            checkStatus: "Open",
            items: [{ qty: 1, amount: 350 }],
            billDetails: [bill([1], 350, 0, false)],
          },
        ],
        quantity: 1,
        netCents: 350,
      },
      {
        label: "Partially paid items on the same open bill",
        checks: [
          {
            checkStatus: "Open",
            items: [
              { qty: 2, amount: 800 },
              { itemID: "9000", qty: 1, amount: 200 },
            ],
            billDetails: [bill([1, 2], 1000, 400, false)],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        // Gross ledger void of two $2.69 cookies. Their $1.61 discount
        // stayed on the receipt alongside the remaining cookie's $0.81.
        label: "Paid discounted cookie after two voids",
        checks: [
          {
            subtotal: 269,
            grossAmount: 285,
            netSales: 188,
            total: 204,
            totalAmount: 204,
            discount: 81,
            items: [
              { qty: 2, amount: 538, ticketDiscount: 161 },
              { qty: 1, amount: 269, ticketDiscount: 81 },
            ],
            voids: [{ itemID: "10005", qty: 2, amount: 538 }],
            billDetails: [
              { ...bill([1, 2], 204), subtotal: 269, discountTotal: 81 },
            ],
          },
        ],
        quantity: 1,
        netCents: 188,
      },
      {
        label: "Final guest bill retains a free item",
        checks: [
          {
            items: [{ qty: 1, amount: 0 }],
            billDetails: [bill([1], 0)],
          },
        ],
        quantity: 1,
        netCents: 0,
      },
      {
        label: "Legacy receipt without bill details",
        checks: [
          {
            items: [
              { qty: 1, amount: 375 },
              { qty: 1, amount: 375 },
            ],
          },
        ],
        quantity: 2,
        netCents: 750,
      },
      {
        label: "Missing guest reference on one split bill",
        checks: [
          {
            items: [
              { qty: 1, amount: 389 },
              { qty: 1, amount: 389 },
            ],
            billDetails: [
              bill([1], 389),
              { ...bill([2], 389, 0, true, 2), guests: "invalid" },
            ],
          },
        ],
        quantity: 2,
        netCents: 778,
      },
      {
        label: "Ambiguous partial void across discounted items",
        checks: [
          {
            items: [
              { qty: 1, amount: 500, ticketDiscount: 100 },
              { qty: 1, amount: 500, ticketDiscount: 200 },
              { itemID: "9001", qty: 1, amount: 500, ticketDiscount: 200 },
              { itemID: "9001", qty: 1, amount: 500, ticketDiscount: 100 },
            ],
            subtotal: 1000,
            grossAmount: 1000,
            netSales: 700,
            discount: 300,
            voids: [
              { itemID: "10009", qty: 1, amount: 500 },
              { itemID: "9001", qty: 1, amount: 500 },
            ],
            billDetails: [
              {
                ...bill([1, 2, 3, 4], 700),
                subtotal: 1000,
                discountTotal: 300,
              },
            ],
          },
        ],
        quantity: 1,
        netCents: 0,
        netReview: 1,
      },
      {
        label: "Open receipt after a canceled card attempt",
        checks: [
          {
            checkStatus: "Open",
            items: [{ qty: 1, amount: 389 }],
            billDetails: [bill([1], 389, 389, false)],
            payments: [{ status: "Cancelled", total: 0, applied: 0 }],
          },
        ],
        quantity: 1,
        netCents: 389,
      },
      {
        label: "Paid pastry already removed from retained lines",
        checks: [
          {
            items: [
              { qty: 1, amount: 399 },
              { itemID: "9002", qty: 1, amount: 1437 },
            ],
            subtotal: 1836,
            voids: [{ itemID: "10011", qty: 2, amount: 798 }],
            // The voided journal is gone, but retained gross and net both settle.
            billDetails: [bill([1, 2, 77], 1836)],
          },
        ],
        quantity: 1,
        netCents: 399,
      },
      {
        label: "Retained net balances but gross disagrees",
        checks: [
          {
            items: [
              { qty: 2, amount: 800, ticketDiscount: 200 },
              { itemID: "9002", qty: 1, amount: 200 },
            ],
            subtotal: 900,
            grossAmount: 900,
            netSales: 800,
            discount: 100,
            voids: [{ itemID: "10012", qty: 1, amount: 400 }],
            billDetails: [
              { ...bill([1, 2, 77], 800), subtotal: 900, discountTotal: 100 },
            ],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label:
          "Two discounted products retain all discounts after partial voids",
        checks: [
          {
            items: [
              { qty: 1, amount: 500 },
              { qty: 1, amount: 500, ticketDiscount: 100 },
              { itemID: "9003", qty: 1, amount: 400 },
              { itemID: "9003", qty: 1, amount: 400, ticketDiscount: 50 },
            ],
            subtotal: 900,
            grossAmount: 900,
            netSales: 750,
            discount: 150,
            voids: [
              { itemID: "10013", qty: 1, amount: 500 },
              { itemID: "9003", qty: 1, amount: 400 },
            ],
            billDetails: [
              { ...bill([1, 2, 3, 4], 750), subtotal: 900, discountTotal: 150 },
            ],
          },
        ],
        quantity: 1,
        netCents: 400,
      },
      {
        label: "Another fully voided product carried a discount",
        checks: [
          {
            items: [
              { qty: 1, amount: 500 },
              { qty: 1, amount: 500, ticketDiscount: 100 },
              { itemID: "9004", qty: 1, amount: 500, ticketDiscount: 100 },
            ],
            // The header claims a $10 net reduction, but the known $4 void
            // and one $5 unit can account for at most $9 of that reduction.
            subtotal: 500,
            grossAmount: 500,
            netSales: 300,
            discount: 200,
            voids: [
              { itemID: "10014", qty: 1, amount: 500 },
              { itemID: "9004", qty: 1, amount: 500 },
            ],
            billDetails: [
              { ...bill([1, 2, 3], 300), subtotal: 500, discountTotal: 200 },
            ],
          },
        ],
        quantity: 1,
        netCents: 0,
        netReview: 1,
      },
      {
        // The final bill retains a discounted latte and another drink. Stale
        // void history also names that latte and a superseded medium drink.
        label: "Paid discounted latte also present in void history",
        checks: [
          {
            subtotal: 1538,
            netSales: 1153,
            total: 1238,
            totalAmount: 1238,
            discount: 385,
            items: [
              { itemID: "9100", qty: 1, amount: 639 },
              { itemID: "9101", qty: 1, amount: 479, ticketDiscount: 121 },
              {
                itemID: "9102",
                pjn: 2,
                qty: 1,
                amount: 125,
                ticketDiscount: 31,
              },
              { qty: 1, amount: 689, ticketDiscount: 172 },
              {
                itemID: "9102",
                pjn: 4,
                qty: 1,
                amount: 125,
                ticketDiscount: 31,
              },
              {
                itemID: "9103",
                pjn: 4,
                qty: 1,
                amount: 120,
                ticketDiscount: 30,
              },
              { itemID: "9104", pjn: 4, qty: 1, amount: 0 },
            ],
            voids: [
              { itemID: "9100", qty: 1, amount: 639 },
              { itemID: "10015", qty: 1, amount: 689 },
            ],
            billDetails: [
              {
                ...bill([1, 2, 4, 77], 1238),
                subtotal: 1538,
                discountTotal: 385,
              },
            ],
            payments: [{ status: "Complete", total: 1238 }],
          },
        ],
        quantity: 1,
        netCents: 517,
      },
      {
        label:
          "Eight confirmed sales survive a ninth receipt with an unknown void",
        checks: [
          { items: [{ qty: 8, amount: 4800 }] },
          {
            items: [{ qty: 1, amount: 600 }],
            voids: [{ qty: 1, amount: 600 }],
          },
        ],
        quantity: 8,
        netCents: 4800,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label: "A comp on one receipt leaves all nine quantities confirmed",
        checks: [
          { items: [{ qty: 8, amount: 4800 }] },
          { items: [{ qty: 1, amount: 600 }], comps: [{ amount: 100 }] },
        ],
        quantity: 9,
        netCents: 4800,
        netReview: 1,
      },
      {
        label: "Offsetting signed charges with an unidentified void",
        checks: [
          {
            items: [
              { qty: 1, amount: 500 },
              { qty: -1, amount: -500 },
            ],
            voids: [{ qty: 1, amount: 500 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
      {
        label: "Free item with an unreadable zero-dollar void quantity",
        checks: [
          {
            items: [{ qty: 1, amount: 0 }],
            voids: [{ itemID: "10019", qty: "unreadable", amount: 0 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
      },
      {
        label: "Same-ID void exceeds retained item price",
        checks: [
          {
            items: [{ qty: 1, amount: 500 }],
            voids: [{ itemID: "10020", qty: 1, amount: 1000 }],
          },
        ],
        quantity: 0,
        netCents: 0,
        quantityReview: 1,
        netReview: 1,
      },
    ];
    const selections = cases.map(({ label }, index) => ({
      itemId: String(10000 + index),
      itemName: label,
      buttonNames: [label],
    }));
    selections.push({
      itemId: "4128",
      itemName: "Croissant",
      buttonNames: ["Croissant"],
    });
    const { result, totals } = await runFixture(fixtureSql(cases, selections));
    assertFixtureTotals(cases, totals);
    const bread = totals.find(
      (row) => Number(row.selection_index) === cases.length,
    );
    assert.ok(bread);
    assert.equal(Number(bread.quantity), 1);
    assert.equal(Number(bread.net_sales_cents), 0);
    assert.equal(Number(bread.adjustment_unresolved), 0);
    context.diagnostic(
      `Athena ${result.queryExecutionId}: final bill fixture passed`,
    );
  },
);
