import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { parse as parseEnv } from "dotenv";
import ExcelJS from "exceljs";
import { pool } from "../config/db";
import { BRAND, SHOP_DOMAIN, validDate } from "../services/dbacSales/filters";
import { financialHistory } from "../services/dbacSales/financialHistory";
import {
  invoiceFinancialHash,
  invoicePolicy,
  type InvoiceRecord,
} from "../services/dbacSales/invoiceValues";
import { cents, type OrderRow } from "../services/dbacSales/summary";
import { classifyOrders } from "../repositories/shopifyChannels.repo";

function cellValue(cell: ExcelJS.Cell): unknown {
  const value = cell.value;
  return value && typeof value === "object" && "result" in value
    ? value.result
    : value;
}
function amount(value: unknown): string {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    !Number.isSafeInteger(Math.round(value * 100)) ||
    Math.abs(value * 100 - Math.round(value * 100)) > 0.00001
  )
    throw new Error(
      "Invoice amounts must be nonnegative USD amounts with at most two decimal places.",
    );
  return value.toFixed(2);
}
export async function importInvoiceFreight(
  file: string,
  start: string,
  end: string,
  apply = false,
) {
  validDate(start);
  validDate(end);
  if (start > end) throw new Error("Choose an inclusive date range.");
  if (process.env.APP_ENV !== "staging")
    throw new Error(
      "Invoice imports are restricted to the child staging database.",
    );
  const production = parseEnv(await fs.readFile(".env"));
  const productionHost = production.DATABASE_URL
    ? new URL(production.DATABASE_URL).hostname
    : production.PGHOST;
  if (
    !productionHost ||
    !process.env.PGHOST ||
    process.env.PGHOST === productionHost
  )
    throw new Error("Expected an isolated child database.");
  const bytes = await fs.readFile(file);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(file);
  const sheet = book.getWorksheet("Orders");
  if (!sheet) throw new Error("Orders worksheet is missing.");
  const columns = new Map<string, number>();
  sheet
    .getRow(1)
    .eachCell((cell, i) => columns.set(String(cellValue(cell)), i));
  const col = (name: string) => {
    const i = columns.get(name);
    if (!i) throw new Error(`Missing ${name} column.`);
    return i;
  };
  const rows: {
    number: string;
    row: number;
    date: string;
    freight: string;
    product: string;
  }[] = [];
  sheet.eachRow((row, index) => {
    if (
      index === 1 ||
      cellValue(row.getCell(col("Channel Group"))) !== "FH Roasted"
    )
      return;
    const date = cellValue(row.getCell(col("Revenue Date")));
    if (!(date instanceof Date))
      throw new Error(`Missing revenue date at row ${index}.`);
    const formatted = date.toISOString().slice(0, 10);
    if (formatted < start || formatted > end) return;
    const number = String(cellValue(row.getCell(col("Shopify PO #")))).replace(
      /^#/,
      "",
    );
    if (!/^\d+$/.test(number))
      throw new Error(`Invalid order reference at row ${index}.`);
    rows.push({
      number,
      row: index,
      date: formatted,
      freight: amount(cellValue(row.getCell(col("Freight Amount ($)")))),
      product: amount(cellValue(row.getCell(col("Product Amount ($)")))),
    });
  });
  if (
    !rows.length ||
    rows.length > 1000 ||
    new Set(rows.map((row) => row.number)).size !== rows.length
  )
    throw new Error(
      "Expected 1–1000 unique FH Roasted orders in the selected dates.",
    );
  const client = await pool.connect();
  try {
    await client.query(
      apply
        ? "BEGIN ISOLATION LEVEL REPEATABLE READ"
        : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    await client.query("SET LOCAL statement_timeout='30s'");
    const revision = await client.query(
      `SELECT revision FROM app_shopify_channels.revisions WHERE shop_domain=$1 ${apply ? "FOR UPDATE" : ""}`,
      [SHOP_DOMAIN],
    );
    const found = await client.query<OrderRow>(
      `SELECT order_id AS id,order_name AS name,currency,financial_history,financial_history_version,financial_order_updated_at::text,financial_captured_at::text,updated_at::text,invoice_reporting FROM serving.shopify_orders WHERE shop_domain=$1 AND brand_id=$2 AND is_test IS NOT TRUE AND ltrim(order_name,'#')=ANY($3::text[]) ORDER BY order_id ${apply ? "FOR UPDATE" : ""}`,
      [SHOP_DOMAIN, BRAND, rows.map((row) => row.number)],
    );
    if (found.rows.length !== rows.length)
      throw new Error(
        "Every workbook order must resolve to exactly one captured order.",
      );
    const classifications = await classifyOrders(
      found.rows.map((order) => order.id),
      client,
    );
    const changes: { id: string; before: unknown; after: InvoiceRecord }[] = [];
    for (const row of rows) {
      const matches = found.rows.filter(
        (order) => order.name?.replace(/^#/, "") === row.number,
      );
      if (matches.length !== 1)
        throw new Error(`Ambiguous order #${row.number}.`);
      const order = matches[0],
        history = financialHistory(order);
      if (
        classifications.get(order.id)?.channel !== "fh_roasted" ||
        order.currency !== "USD" ||
        !history.complete
      )
        throw new Error(
          `Order #${row.number} must have a confirmed FH Roasted mapping and complete USD financial history.`,
        );
      const policy = invoicePolicy(order, history.events, true);
      const merchandise = history.events.reduce((sum, event) => {
        if (!["PRODUCT", "ADJUSTMENT"].includes(event.lineType)) return sum;
        const net = event.total - event.tax;
        return (
          sum +
          net +
          (event.lineType === "PRODUCT" && net === 0 && policy.recover
            ? event.discount
            : 0)
        );
      }, 0);
      if (policy.missingMerchandise || merchandise !== cents(row.product))
        throw new Error(
          `Order #${row.number} merchandise does not reconcile to the workbook. No financial amounts will be inferred.`,
        );
      const shipping = history.events
        .filter((event) => event.lineType === "SHIPPING")
        .reduce((sum, event) => sum + event.total - event.tax, 0);
      if (shipping !== 0)
        throw new Error(
          `Order #${row.number} already has Shopify shipping charges; reconcile them before importing external freight.`,
        );
      const record: InvoiceRecord = {
        version: 1,
        orderId: order.id,
        currency: "USD",
        freight: row.freight,
        freightDate: row.date,
        financialHash: invoiceFinancialHash(order),
        source: `workbook:${hash}`,
        sourceRow: row.row,
      };
      if (
        (order.invoice_reporting as Partial<InvoiceRecord> | null)?.freight !==
        undefined
      ) {
        const existing = order.invoice_reporting as InvoiceRecord;
        if (
          Object.keys(record).every(
            (key) =>
              existing[key as keyof InvoiceRecord] ===
              record[key as keyof InvoiceRecord],
          )
        )
          continue;
        throw new Error(
          `Order #${row.number} already has different invoice evidence. Existing decisions are preserved.`,
        );
      }
      changes.push({
        id: order.id,
        before: order.invoice_reporting ?? null,
        after: { ...((order.invoice_reporting as object) ?? {}), ...record },
      });
    }
    if (apply && changes.length) {
      for (const change of changes) {
        const result = await client.query(
          "UPDATE serving.shopify_orders SET invoice_reporting=$1::jsonb WHERE shop_domain=$2 AND brand_id=$3 AND order_id=$4 AND invoice_reporting IS NOT DISTINCT FROM $5::jsonb",
          [
            JSON.stringify(change.after),
            SHOP_DOMAIN,
            BRAND,
            change.id,
            change.before == null ? null : JSON.stringify(change.before),
          ],
        );
        if (result.rowCount !== 1)
          throw new Error("Invoice evidence changed during import.");
      }
      await client.query(
        "UPDATE app_shopify_channels.revisions SET revision=revision+1 WHERE shop_domain=$1",
        [SHOP_DOMAIN],
      );
      await client.query(
        "INSERT INTO app_shopify_channels.audit(shop_domain,revision,actor,action,reason,after_value) VALUES($1,$2,$3,$4,$5,$6)",
        [
          SHOP_DOMAIN,
          revision.rows[0].revision + 1,
          "workbook-invoice-import",
          "invoice_freight",
          `User-approved FH Roasted invoice freight for ${start} through ${end}; recorded zero values distinguish confirmed free freight from missing evidence.`,
          JSON.stringify({ hash, changes }),
        ],
      );
    }
    await client.query("COMMIT");
    return {
      applied: apply,
      sourceHash: hash,
      orders: rows.length,
      newRecords: changes.length,
      freight: rows.reduce((sum, row) => sum + cents(row.freight)!, 0) / 100,
      start,
      end,
      athenaQueries: 0,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
if (require.main === module) {
  const args = process.argv.slice(2),
    arg = (name: string) => args[args.indexOf(name) + 1];
  if (!["--source", "--start", "--end"].every((name) => args.includes(name))) {
    console.error(
      "Usage: APP_ENV=staging tsx src/scripts/import_shopify_invoice_freight.ts --source workbook.xlsx --start YYYY-MM-DD --end YYYY-MM-DD [--apply]",
    );
    process.exitCode = 1;
    void pool.end();
  } else
    void importInvoiceFreight(
      arg("--source"),
      arg("--start"),
      arg("--end"),
      args.includes("--apply"),
    )
      .then((result) => console.log(JSON.stringify(result)))
      .catch((error) => {
        console.error(error.code || error.message);
        process.exitCode = 1;
      })
      .finally(() => pool.end());
}
