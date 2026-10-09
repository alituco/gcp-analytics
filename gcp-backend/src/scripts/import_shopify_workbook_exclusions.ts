import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { parse as parseEnv } from "dotenv";
import ExcelJS from "exceljs";
import { pool } from "../config/db";
import {
  BRAND,
  SHOP_DOMAIN,
  parseFilters,
} from "../services/dbacSales/filters";
import { readSnapshot } from "../repositories/dbacSales.repo";
import { classifyOrders } from "../repositories/shopifyChannels.repo";
import { reportingDate } from "../services/dbacSales/reportingDates";
import {
  workbookExclusion,
  type WorkbookExclusion,
} from "../services/dbacSales/workbookExclusions";

// The manifest is a reviewed, explicit list. This importer never schedules a
// continuing "not in workbook" rule and never changes customer classifications.
async function run(file: string, manifestFile: string, apply: boolean) {
  if (process.env.APP_ENV !== "staging")
    throw new Error("Use the isolated child staging database.");
  const production = parseEnv(await fs.readFile(".env"));
  const productionHost = production.DATABASE_URL
    ? new URL(production.DATABASE_URL).hostname
    : production.PGHOST;
  if (
    !productionHost ||
    !process.env.PGHOST ||
    productionHost === process.env.PGHOST
  )
    throw new Error("Expected an isolated child database.");
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8")) as {
    sourceHash: string;
    start: string;
    cutoff: string;
    orders: {
      orderId: string;
      customerId: string;
      channel: WorkbookExclusion["channel"];
    }[];
  };
  const filters = parseFilters({
    start: manifest.start,
    end: manifest.cutoff,
    dateBasis: "invoice",
  });
  if (
    !Array.isArray(manifest.orders) ||
    !manifest.orders.length ||
    manifest.orders.length > 1000 ||
    new Set(manifest.orders.map((o) => o.orderId)).size !==
      manifest.orders.length ||
    manifest.orders.some((o) => !/^\d+$/.test(o.orderId))
  )
    throw new Error("Expected 1–1000 distinct reviewed order IDs.");
  const bytes = await fs.readFile(file),
    hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== manifest.sourceHash)
    throw new Error("Workbook changed; review the exclusion list again.");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  const value = (cell: ExcelJS.Cell): unknown =>
    cell.value && typeof cell.value === "object" && "result" in cell.value
      ? cell.value.result
      : cell.value;
  const cutoff = value(book.getWorksheet("Dashboard")!.getCell("C5"));
  if (
    !(cutoff instanceof Date) ||
    cutoff.toISOString().slice(0, 10) !== manifest.cutoff
  )
    throw new Error("Use the workbook's exact as-of cutoff.");
  const sheetOrders = new Set<string>(),
    sheetDates: string[] = [];
  book.getWorksheet("Orders")!.eachRow((row, index) => {
    if (index === 1) return;
    const reference = String(value(row.getCell(4)) ?? "")
      .trim()
      .replace(/^#/, "");
    if (reference) sheetOrders.add(reference);
    const date = value(row.getCell(15));
    if (date instanceof Date) sheetDates.push(date.toISOString().slice(0, 10));
  });
  if (sheetDates.sort()[0] !== manifest.start)
    throw new Error(
      "Coverage must start at the workbook's first reporting date.",
    );
  const snapshot = await readSnapshot(filters, true, true);
  const byId = new Map(snapshot.orders.map((o) => [o.id, o]));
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
    const classifications = await classifyOrders(
      manifest.orders.map((o) => o.orderId),
      client,
    );
    const changes: { id: string; before: unknown; after: unknown }[] = [];
    for (const entry of manifest.orders) {
      const order = byId.get(entry.orderId),
        c = classifications.get(entry.orderId);
      if (
        !order ||
        order.is_test ||
        !order.name ||
        sheetOrders.has(order.name.replace(/^#/, ""))
      )
        throw new Error(
          `Order ${entry.orderId} is not an absent, captured non-test order.`,
        );
      if (
        !c?.customerId ||
        !c.customerMapping ||
        c.customerMapping.requireReview ||
        c.requireReview ||
        c.customerId !== entry.customerId ||
        c.channel !== entry.channel ||
        !["wholesale", "fh_roasted", "cpg"].includes(c.channel)
      )
        throw new Error(
          `Order ${order.name} needs a confirmed customer mapping.`,
        );
      const exclusion: WorkbookExclusion = {
        version: 1,
        orderId: order.id,
        customerId: c.customerId,
        channel: entry.channel,
        scope: "invoice_values",
        reason: "absent_from_reviewed_workbook",
        coverageStart: manifest.start,
        cutoff: manifest.cutoff,
        reportingDate: reportingDate(order, "invoice"),
        source: `workbook:${hash}`,
      };
      const before = order.invoice_reporting ?? null;
      const after = {
        ...((before as object) ?? {}),
        workbookExclusion: exclusion,
      };
      if (!workbookExclusion({ ...order, invoice_reporting: after }, c))
        throw new Error(`Order ${order.name} is outside reviewed coverage.`);
      const previous = (before as { workbookExclusion?: unknown } | null)
        ?.workbookExclusion;
      if (previous) {
        if (
          Object.entries(exclusion).every(
            ([key, value]) =>
              (previous as Record<string, unknown>)[key] === value,
          )
        )
          continue;
        throw new Error(
          `Order ${order.name} already has a different decision; review it explicitly.`,
        );
      }
      changes.push({ id: order.id, before, after });
      if (apply) {
        const result = await client.query(
          `UPDATE serving.shopify_orders SET invoice_reporting=$1::jsonb WHERE shop_domain=$2 AND brand_id=$3 AND order_id=$4 AND invoice_reporting IS NOT DISTINCT FROM $5::jsonb AND updated_at=$6::timestamptz`,
          [
            JSON.stringify(after),
            SHOP_DOMAIN,
            BRAND,
            order.id,
            before == null ? null : JSON.stringify(before),
            order.updated_at,
          ],
        );
        if (result.rowCount !== 1)
          throw new Error(
            `Order ${order.name} changed; regenerate the review.`,
          );
      }
    }
    if (apply && changes.length) {
      await client.query(
        "UPDATE app_shopify_channels.revisions SET revision=revision+1 WHERE shop_domain=$1",
        [SHOP_DOMAIN],
      );
      await client.query(
        "INSERT INTO app_shopify_channels.audit(shop_domain,revision,actor,action,reason,after_value) VALUES($1,$2,$3,$4,$5,$6)",
        [
          SHOP_DOMAIN,
          revision.rows[0].revision + 1,
          "workbook-exclusion-import",
          "invoice_exclusions",
          "User-approved historical exclusions in Invoice values only; absent from reviewed workbook, not confirmed cancellations or duplicates.",
          JSON.stringify({
            hash,
            start: manifest.start,
            cutoff: manifest.cutoff,
            changes,
          }),
        ],
      );
    }
    await client.query("COMMIT");
    console.log(
      JSON.stringify({
        applied: apply,
        orders: manifest.orders.length,
        changed: changes.length,
        start: manifest.start,
        cutoff: manifest.cutoff,
        athenaQueries: 0,
      }),
    );
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
if (require.main === module) {
  const args = process.argv.slice(2),
    arg = (name: string) => args[args.indexOf(name) + 1];
  if (!["--source", "--manifest"].every((name) => args.includes(name))) {
    console.error(
      "Usage: APP_ENV=staging tsx src/scripts/import_shopify_workbook_exclusions.ts --source workbook.xlsx --manifest reviewed.json [--apply]",
    );
    process.exitCode = 1;
    void pool.end();
  } else
    void run(arg("--source"), arg("--manifest"), args.includes("--apply"))
      .catch((e) => {
        console.error(e.message);
        process.exitCode = 1;
      })
      .finally(() => pool.end());
}
