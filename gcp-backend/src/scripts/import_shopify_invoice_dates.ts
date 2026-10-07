import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { parse as parseEnv } from "dotenv";
import ExcelJS from "exceljs";
import { pool } from "../config/db";
import { BRAND, SHOP_DOMAIN } from "../services/dbacSales/filters";
import type { InvoiceDateEvidence } from "../services/dbacSales/reportingDates";

function cellValue(cell: ExcelJS.Cell): unknown {
  const value = cell.value;
  return value && typeof value === "object" && "result" in value
    ? value.result
    : value;
}

export function readInvoiceDates(book: ExcelJS.Workbook) {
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
  const reference = col("Shopify PO #");
  const dateColumns = [
    [col("Finalised Invoice Date"), "invoice"],
    [col("Date to Invoice / Ship"), "planned"],
    [col("Order Date (Date Entered)"), "entered"],
  ] as const;
  const rows: {
    number: string;
    row: number;
    date: string;
    basis: InvoiceDateEvidence["basis"];
  }[] = [];
  sheet.eachRow((row, index) => {
    if (index === 1) return;
    const value = cellValue(row.getCell(reference));
    if (value == null || value === "") return;
    const number = String(value).replace(/^#/, "");
    if (!/^\d+$/.test(number))
      throw new Error(`Invalid order reference at row ${index}.`);
    for (const [column, basis] of dateColumns) {
      const date = cellValue(row.getCell(column));
      if (date == null || date === "") continue;
      if (!(date instanceof Date) || !Number.isFinite(date.getTime()))
        throw new Error(`Invalid ${basis} date at row ${index}.`);
      rows.push({
        number,
        row: index,
        date: date.toISOString().slice(0, 10),
        basis,
      });
      return;
    }
    throw new Error(`Missing reporting date at row ${index}.`);
  });
  if (
    !rows.length ||
    rows.length > 10000 ||
    new Set(rows.map((r) => r.number)).size !== rows.length
  )
    throw new Error("Expected unique Shopify references (1–10000 rows).");
  return rows;
}

export async function importInvoiceDates(file: string, apply = false) {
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
  const hash = createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(file);
  const rows = readInvoiceDates(book);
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
    if (revision.rows.length !== 1)
      throw new Error("Missing channel revision.");
    const found = await client.query<{
      id: string;
      name: string;
      invoice_reporting: Record<string, unknown> | null;
    }>(
      `SELECT order_id AS id,order_name AS name,invoice_reporting FROM serving.shopify_orders WHERE shop_domain=$1 AND brand_id=$2 AND is_test IS NOT TRUE AND ltrim(order_name,'#')=ANY($3::text[]) ORDER BY order_id ${apply ? "FOR UPDATE" : ""}`,
      [SHOP_DOMAIN, BRAND, rows.map((row) => row.number)],
    );
    if (found.rows.length !== rows.length)
      throw new Error(
        "Every workbook reference must resolve to exactly one captured order.",
      );
    const changes: {
      id: string;
      before: unknown;
      after: InvoiceDateEvidence;
    }[] = [];
    for (const row of rows) {
      const matches = found.rows.filter(
        (order) => order.name.replace(/^#/, "") === row.number,
      );
      if (matches.length !== 1)
        throw new Error(`Ambiguous order #${row.number}.`);
      const order = matches[0];
      const after: InvoiceDateEvidence = {
        version: 1,
        orderId: order.id,
        date: row.date,
        basis: row.basis,
        source: `workbook:${hash}`,
        sourceRow: row.row,
      };
      const before = order.invoice_reporting?.dateEvidence;
      if (before) {
        if (
          Object.entries(after).every(
            ([key, value]) =>
              (before as Record<string, unknown>)[key] === value,
          )
        )
          continue;
        throw new Error(
          `Order #${row.number} has different date evidence; review it before replacing.`,
        );
      }
      changes.push({ id: order.id, before: null, after });
    }
    if (apply && changes.length) {
      const result = await client.query(
        `UPDATE serving.shopify_orders o
         SET invoice_reporting=COALESCE(o.invoice_reporting,'{}'::jsonb) || jsonb_build_object('dateEvidence',v.evidence)
         FROM jsonb_to_recordset($1::jsonb) AS v(id text, evidence jsonb)
         WHERE o.shop_domain=$2 AND o.brand_id=$3 AND o.order_id=v.id AND o.invoice_reporting->'dateEvidence' IS NULL`,
        [
          JSON.stringify(
            changes.map((change) => ({
              id: change.id,
              evidence: change.after,
            })),
          ),
          SHOP_DOMAIN,
          BRAND,
        ],
      );
      if (result.rowCount !== changes.length)
        throw new Error("Date evidence changed during import.");
      await client.query(
        "UPDATE app_shopify_channels.revisions SET revision=revision+1 WHERE shop_domain=$1",
        [SHOP_DOMAIN],
      );
      await client.query(
        "INSERT INTO app_shopify_channels.audit(shop_domain,revision,actor,action,reason,after_value) VALUES($1,$2,$3,$4,$5,$6)",
        [
          SHOP_DOMAIN,
          revision.rows[0].revision + 1,
          "workbook-invoice-date-import",
          "invoice_dates",
          "User-requested invoice/sales date switch. Preserve Shopify dates, amounts, mappings and existing freight evidence.",
          JSON.stringify({ hash, changes }),
        ],
      );
    }
    await client.query("COMMIT");
    return {
      applied: apply,
      orders: rows.length,
      newRecords: changes.length,
      invoice: rows.filter((r) => r.basis === "invoice").length,
      planned: rows.filter((r) => r.basis === "planned").length,
      entered: rows.filter((r) => r.basis === "entered").length,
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
  const args = process.argv.slice(2);
  const file = args[args.indexOf("--source") + 1];
  if (!args.includes("--source") || !file) {
    console.error(
      "Usage: APP_ENV=staging tsx src/scripts/import_shopify_invoice_dates.ts --source workbook.xlsx [--apply]",
    );
    process.exitCode = 1;
    void pool.end();
  } else
    void importInvoiceDates(file, args.includes("--apply"))
      .then((result) => console.log(JSON.stringify(result)))
      .catch((error) => {
        console.error(error.code || error.message);
        process.exitCode = 1;
      })
      .finally(() => pool.end());
}
