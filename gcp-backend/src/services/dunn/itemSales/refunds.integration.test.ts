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
  isRefund?: boolean | string;
  orderType?: string;
  voids?: Record<string, unknown>[];
  comps?: Record<string, unknown>[];
  discounts?: Record<string, unknown>[];
  payments?: Record<string, unknown>[];
  netSales?: number;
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
  unresolved?: boolean;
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
        netCents: -1500,
        unresolved: true,
      },
      {
        label: "Unidentified void",
        checks: [
          {
            items: [{ qty: 2, amount: 1000 }],
            voids: [{ qty: 1, amount: 500 }],
          },
        ],
        quantity: 2,
        netCents: 1000,
        unresolved: true,
      },
      {
        label: "Discounted void",
        checks: [
          {
            items: [{ qty: 2, amount: 1000, itemDiscount: 100 }],
            voids: [{ itemID: "10011", qty: 1, amount: 500 }],
          },
        ],
        quantity: 1,
        netCents: 400,
        unresolved: true,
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
        quantity: 1,
        netCents: 500,
        unresolved: true,
      },
      {
        label: "Comp remains unresolved",
        checks: [
          { items: [{ qty: 1, amount: 500 }], comps: [{ amount: 100 }] },
        ],
        quantity: 1,
        netCents: 500,
        unresolved: true,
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
        quantity: 1,
        netCents: 699,
        unresolved: true,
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
        quantity: 2,
        netCents: 699,
        unresolved: true,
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
        quantity: 1,
        netCents: 699,
        unresolved: true,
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
        quantity: 3,
        netCents: 2097,
        unresolved: true,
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
        netCents: 699,
        unresolved: true,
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
        quantity: 1,
        netCents: 700,
        unresolved: true,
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
        netCents: -1600,
        unresolved: true,
      },
      {
        label:
          "Nonzero discount history prevents discounted whole-receipt proof",
        checks: [{ ...discountedVoid("10042"), discounts: [{ amount: 1 }] }],
        quantity: 0,
        netCents: -1600,
        unresolved: true,
      },
      {
        label:
          "Unreadable discount history prevents discounted whole-receipt proof",
        checks: [
          { ...discountedVoid("10043"), discounts: [{ amount: "invalid" }] },
        ],
        quantity: 0,
        netCents: -1600,
        unresolved: true,
      },
      {
        label:
          "Missing discount amount prevents discounted whole-receipt proof",
        checks: [{ ...discountedVoid("10044"), discounts: [{}] }],
        quantity: 0,
        netCents: -1600,
        unresolved: true,
      },
    ];
    const { result, checkCount, totals } = await runFixture(fixtureSql(cases));
    assert.equal(totals.length, cases.length);
    for (const [index, expected] of cases.entries()) {
      const matches = totals.filter(
        (row) => Number(row.selection_index) === index,
      );
      assert.equal(matches.length, 1, expected.label);
      assert.equal(
        Number(matches[0].quantity),
        expected.quantity,
        `${expected.label}: units`,
      );
      assert.equal(
        Number(matches[0].net_sales_cents),
        expected.netCents,
        `${expected.label}: money`,
      );
      assert.equal(
        Number(matches[0].adjustment_unresolved),
        expected.unresolved ? 1 : 0,
        `${expected.label}: gate`,
      );
    }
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
    assert.equal(Number(ambiguous.totals[0].adjustment_unresolved), 1);
  },
);
