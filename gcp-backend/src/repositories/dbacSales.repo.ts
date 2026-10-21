import { pool } from "../config/db";
import {
  historicalWorkbookFlag,
  workbookReviewState,
  REVIEWED_WORKBOOK_COVERAGE,
} from "../services/dbacSales/workbookExclusions";
import {
  BRAND,
  SHOP_DOMAIN,
  comparisonPeriod,
} from "../services/dbacSales/filters";
import {
  summarize,
  summarizeOrders,
  type Snapshot,
  type OrderRow,
  type ItemRow,
} from "../services/dbacSales/summary";
import type { DbacFilters } from "../services/dbacSales/types";
import {
  capReportingFilters,
  reportingThrough,
} from "../services/dbacSales/reportingCutoff";
import type { ReportClassification } from "../services/dbacSales/channelReporting";
import { classifyOrders } from "./shopifyChannels.repo";
import { readDbacFiscalPeriods } from "./dbacFiscalPeriods.repo";
import {
  selectedFiscalPeriod,
  type PeriodRange,
} from "../services/dbacSales/fiscalPeriods";
import {
  summarizeChannels,
  summarizeChannelOrders,
} from "../services/dbacSales/channelReporting";

export class DbacDataUnavailable extends Error {
  readonly status = 503;
}
export class DbacFilterError extends Error {
  readonly status = 400;
}
export class DbacRangeTooLarge extends Error {
  readonly status = 422;
}
const MAX_ORDERS = 100_000;
const MAX_ITEMS = 300_000;
// Only hardcoded identifiers from this map are used in SQL; values are parameters.
function pick(
  columns: Set<string>,
  choices: string[],
  alias: string,
  sqlType = "text",
) {
  const column = choices.find((choice) => columns.has(choice));
  return column
    ? `"${column}"::${sqlType} AS "${alias}"`
    : `NULL::${sqlType} AS "${alias}"`;
}
function snapshotOrderFields(columns: Set<string>) {
  return [
    pick(columns, ["order_id"], "id"),
    pick(columns, ["order_name"], "name"),
    pick(columns, ["order_date"], "date"),
    pick(columns, ["currency"], "currency"),
    pick(columns, ["financial_status"], "payment_status"),
    pick(columns, ["fulfillment_status"], "fulfillment_status"),
    pick(columns, ["is_test"], "is_test", "boolean"),
    pick(columns, ["cancelled_at"], "cancelled_at"),
    pick(columns, ["taxes_included"], "taxes_included", "boolean"),
    pick(columns, ["current_subtotal"], "subtotal"),
    pick(columns, ["original_subtotal"], "original_subtotal"),
    pick(columns, ["original_discount"], "original_discounts"),
    pick(columns, ["current_total"], "total"),
    pick(columns, ["current_discount"], "discounts"),
    pick(columns, ["refunded_amount"], "refunds"),
    pick(columns, ["shipping_amount"], "shipping"),
    pick(columns, ["current_tax"], "tax"),
    pick(columns, ["source_name"], "source_name"),
    pick(columns, ["sales_channel"], "sales_channel"),
    pick(columns, ["order_tags"], "tags", "text[]"),
    pick(columns, ["order_snapshot_id"], "snapshot_id"),
    pick(columns, ["source_metadata_snapshot_id"], "source_snapshot_id"),
    pick(columns, ["updated_at"], "updated_at"),
    pick(
      columns,
      ["financial_history_version"],
      "financial_history_version",
      "integer",
    ),
    pick(columns, ["financial_order_updated_at"], "financial_order_updated_at"),
    pick(columns, ["financial_captured_at"], "financial_captured_at"),
    pick(columns, ["financial_history"], "financial_history", "jsonb"),
    pick(columns, ["invoice_reporting"], "invoice_reporting", "jsonb"),
    pick(columns, ["financial_first_event_date"], "financial_first_event_date"),
    pick(columns, ["financial_last_event_date"], "financial_last_event_date"),
  ];
}
export async function readSnapshot(
  filters: DbacFilters,
  ordersOnly = false,
  withCategories = false,
  options: { includeItems?: boolean; orderId?: string } = {},
): Promise<Snapshot & { classifications?: Map<string, ReportClassification> }> {
  const includeItems = options.includeItems !== false;
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '15s'");
    const fiscalPeriods = filters.fiscalPeriod
      ? await readDbacFiscalPeriods(client)
      : undefined;
    if (filters.fiscalPeriod) selectedFiscalPeriod(filters, fiscalPeriods!);
    const schema = (
      await client.query<{ table_name: string; column_name: string }>(
        "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='serving' AND table_name=ANY($1::text[])",
        [
          includeItems
            ? ["shopify_orders", "shopify_order_items"]
            : ["shopify_orders"],
        ],
      )
    ).rows;
    const orderColumns = new Set(
      schema
        .filter((row) => row.table_name === "shopify_orders")
        .map((row) => row.column_name),
    );
    const itemColumns = new Set(
      schema
        .filter((row) => row.table_name === "shopify_order_items")
        .map((row) => row.column_name),
    );
    const required = (columns: Set<string>, names: string[]) =>
      names.every((name) => columns.has(name));
    if (
      !required(orderColumns, [
        "brand_id",
        "shop_domain",
        "order_id",
        "order_date",
        "is_test",
        "cancelled_at",
        "financial_status",
      ]) ||
      (includeItems &&
        !required(itemColumns, [
          "brand_id",
          "shop_domain",
          "order_id",
          "line_item_id",
          "quantity",
        ]))
    )
      throw new DbacDataUnavailable(
        "Shopify serving tables are not available in this environment.",
      );
    const metadataVersioned =
      orderColumns.has("source_metadata_snapshot_id") &&
      orderColumns.has("order_snapshot_id");
    const sourceColumns = orderColumns.has("source_name") && metadataVersioned;
    const sourceEvidence = [
      "NULLIF(trim(source_name),'') IS NOT NULL",
      ...(orderColumns.has("sales_channel")
        ? ["NULLIF(trim(sales_channel),'') IS NOT NULL"]
        : []),
    ].join(" OR ");
    const updateColumn = [
      "neon_synced_at",
      "synced_at",
      "ingested_at",
      "captured_at",
      "updated_at_utc",
    ].find((column) => orderColumns.has(column));
    const coverage = (
      await client.query<{
        first_date: string | null;
        last_date: string | null;
        updated: string | null;
        has_sources: boolean | null;
      }>(
        `SELECT min(order_date)::text AS first_date,max(order_date)::text AS last_date,${updateColumn ? `max("${updateColumn}")::text` : "NULL::text"} AS updated,${sourceColumns ? `bool_or(source_metadata_snapshot_id=order_snapshot_id AND (${sourceEvidence}))` : "false"} AS has_sources FROM serving.shopify_orders WHERE brand_id=$1 AND shop_domain=$2`,
        [BRAND, SHOP_DOMAIN],
      )
    ).rows[0];
    const sourceFiltering = Boolean(sourceColumns && coverage.has_sources);
    if (filters.source !== "all" && !sourceFiltering)
      throw new DbacFilterError(
        "Order source metadata is unavailable; choose All sources.",
      );
    const periods = (
      ordersOnly
        ? [filters]
        : [
            filters,
            comparisonPeriod(filters, filters.comparison, fiscalPeriods),
            comparisonPeriod(filters, "yoy", fiscalPeriods),
          ]
    ).filter((period): period is PeriodRange => period !== null);
    const values: unknown[] = [BRAND, SHOP_DOMAIN];
    const financialAccounting = required(orderColumns, [
      "financial_history_version",
      "financial_order_updated_at",
      "financial_captured_at",
      "financial_history",
      "financial_first_event_date",
      "financial_last_event_date",
      "updated_at",
    ]);
    if (
      filters.dateBasis === "invoice" &&
      (!financialAccounting || !orderColumns.has("invoice_reporting"))
    )
      throw new DbacDataUnavailable(
        "Invoice-date reporting is not installed in this database. Select Sales dates.",
      );
    const ranges = periods.map((period) => {
      values.push(period.start, period.end);
      const start = `$${values.length - 1}::date`,
        end = `$${values.length}::date`;
      const placed = `order_date BETWEEN ${start} AND ${end}`;
      if (!financialAccounting) return placed;
      // Select old orders with dated activity as well as placed orders. Stale
      // old parents may have uncollected new events, so keep those candidates
      // rather than treating their current missing history as zero activity.
      const invoiceDate = orderColumns.has("invoice_reporting")
        ? ` OR (invoice_reporting->>'freightDate' BETWEEN $${values.length - 1}::text AND $${values.length}::text)${filters.dateBasis === "invoice" ? ` OR (invoice_reporting->'dateEvidence'->>'date' BETWEEN $${values.length - 1}::text AND $${values.length}::text)` : ""}`
        : "";
      return `(${placed}${invoiceDate} OR (financial_first_event_date<=${end} AND financial_last_event_date>=${start})
        OR (order_date<=${end} AND (financial_history_version IS DISTINCT FROM 1
          OR financial_order_updated_at IS DISTINCT FROM updated_at
          OR financial_order_updated_at IS NULL OR financial_captured_at IS NULL
          OR financial_history IS NULL OR financial_history->>'complete' IS DISTINCT FROM 'true'
          OR financial_history->>'version' IS DISTINCT FROM '1'
          OR jsonb_typeof(financial_history->'events') IS DISTINCT FROM 'array')
          AND (updated_at IS NULL OR (updated_at AT TIME ZONE 'America/Chicago')::date>=${start})))`;
    });
    const orderFields = snapshotOrderFields(orderColumns);
    let orderIdFilter = "";
    if (options.orderId !== undefined) {
      values.push(options.orderId);
      orderIdFilter = ` AND order_id=$${values.length}::text`;
    }
    const orders = (
      await client.query<OrderRow>(
        `SELECT ${orderFields.join(",")} FROM serving.shopify_orders WHERE brand_id=$1 AND shop_domain=$2 AND (${ranges.join(" OR ")})${orderIdFilter} ORDER BY order_date,order_id LIMIT ${MAX_ORDERS + 1}`,
        values,
      )
    ).rows;
    if (orders.length > MAX_ORDERS)
      throw new DbacRangeTooLarge(
        "Too many captured orders for this range; choose a shorter period.",
      );
    let items: ItemRow[] = [];
    if (includeItems && orders.length) {
      const fields = [
        pick(itemColumns, ["order_id"], "order_id"),
        pick(itemColumns, ["line_item_id"], "line_id"),
        pick(itemColumns, ["product_id"], "product_id"),
        pick(itemColumns, ["variant_id"], "variant_id"),
        pick(itemColumns, ["sku", "variant_sku"], "sku"),
        pick(itemColumns, ["title", "product_title"], "title"),
        pick(itemColumns, ["variant_title"], "variant_title"),
        pick(itemColumns, ["quantity"], "quantity"),
        pick(itemColumns, ["current_quantity"], "current_quantity"),
        pick(itemColumns, ["original_unit_price"], "unit_price"),
        pick(itemColumns, ["discounted_unit_price"], "discounted_unit_price"),
      ];
      items = (
        await client.query<ItemRow>(
          `SELECT ${fields.join(",")} FROM serving.shopify_order_items WHERE brand_id=$1 AND shop_domain=$2 AND order_id=ANY($3::text[]) ORDER BY order_id,line_item_id LIMIT ${MAX_ITEMS + 1}`,
          [BRAND, SHOP_DOMAIN, orders.map((order) => order.id)],
        )
      ).rows;
      if (items.length > MAX_ITEMS)
        throw new DbacRangeTooLarge(
          "Too many captured items for this range; choose a shorter period.",
        );
    }
    let classifications: Map<string, ReportClassification> | undefined;
    if (withCategories) {
      await client.query("SAVEPOINT category_read");
      try {
        classifications = await classifyOrders(
          orders.map((order) => order.id),
          client,
        );
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT category_read");
        if (
          !["42P01", "3F000", "42501"].includes(
            (error as { code: string }).code,
          )
        )
          throw error;
        if (filters.businessChannel && filters.businessChannel !== "all")
          throw new DbacDataUnavailable(
            "Category mapping is not installed or accessible in this database.",
          );
      }
      await client.query("RELEASE SAVEPOINT category_read");
    }
    if (
      (filters.invoiceValues || filters.workbookHistory) &&
      !(
        financialAccounting &&
        classifications &&
        orderColumns.has("invoice_reporting")
      )
    )
      throw new DbacDataUnavailable(
        "Invoice values and reviewed exclusions are not available in this database.",
      );
    await client.query("COMMIT");
    return {
      fiscalPeriods,
      ...(classifications
        ? { classifications, invoiceChannels: classifications }
        : {}),
      invoiceReportingAvailable: Boolean(
        financialAccounting &&
        classifications &&
        orderColumns.has("invoice_reporting"),
      ),
      orders,
      items,
      firstOrderDate: coverage.first_date,
      lastOrderDate: coverage.last_date,
      updatedAt:
        coverage.updated && Number.isFinite(Date.parse(coverage.updated))
          ? new Date(coverage.updated).toISOString()
          : null,
      sourceFiltering,
      metadataVersioned,
      financialAccounting,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (
      (error as { code?: string }).code === "42P01" ||
      (error as { code?: string }).code === "42703"
    )
      throw new DbacDataUnavailable(
        "Shopify serving tables are not available in this environment.",
      );
    throw error;
  } finally {
    client.release();
  }
}
export async function getDbacSales(filters: DbacFilters) {
  filters = capReportingFilters(filters);
  const snapshot = await readSnapshot(filters, false, true);
  if (snapshot.classifications)
    return summarizeChannels(snapshot, filters, snapshot.classifications);
  const result = summarize(snapshot, filters);
  return {
    ...result,
    capabilities: { ...result.capabilities, channelMapping: false },
  };
}

export async function getDbacWorkbookExclusions(year: number | "all" = "all") {
  const coverage = REVIEWED_WORKBOOK_COVERAGE;
  const through = reportingThrough();
  const client = await pool.connect();
  let periods: Awaited<ReturnType<typeof readDbacFiscalPeriods>>;
  let orders: OrderRow[];
  let classifications: Map<string, ReportClassification>;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '15s'");
    const calendar = await readDbacFiscalPeriods(client);
    if (year !== "all" && !calendar.some((p) => p.year === year))
      throw new DbacFilterError("Fiscal year is unavailable.");
    periods = calendar.filter(
      (p) =>
        (year === "all" || p.year === year) &&
        p.end >= coverage.start &&
        p.start <= coverage.end &&
        p.start <= through,
    );
    if (!periods.length) {
      await client.query("COMMIT");
      return {
        year,
        coverage,
        total: 0,
        pendingCount: 0,
        resolvedCount: 0,
        periods: [],
      };
    }
    const schema = await client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='serving' AND table_name='shopify_orders'",
    );
    const columns = new Set(schema.rows.map((row) => row.column_name));
    if (
      ![
        "brand_id",
        "shop_domain",
        "order_id",
        "order_date",
        "is_test",
        "cancelled_at",
        "financial_status",
      ].every((name) => columns.has(name))
    )
      throw new DbacDataUnavailable(
        "Shopify serving tables are not available in this environment.",
      );
    if (
      ![
        "invoice_reporting",
        "financial_history_version",
        "financial_order_updated_at",
        "financial_captured_at",
        "financial_history",
        "financial_first_event_date",
        "financial_last_event_date",
        "updated_at",
      ].every((name) => columns.has(name))
    )
      throw new DbacDataUnavailable(
        "Invoice values and reviewed exclusions are not available in this database.",
      );
    const start =
      periods[0].start < coverage.start ? coverage.start : periods[0].start;
    const coverageEnd =
      periods[periods.length - 1].end > coverage.end
        ? coverage.end
        : periods[periods.length - 1].end;
    const end = coverageEnd > through ? through : coverageEnd;
    const candidates = await client.query<OrderRow>(
      `SELECT ${snapshotOrderFields(columns).join(",")} FROM serving.shopify_orders
       WHERE brand_id=$1 AND shop_domain=$2 AND order_date BETWEEN $3::date AND $4::date
       AND invoice_reporting ? 'workbookExclusion'
       ORDER BY order_date,order_id LIMIT ${MAX_ORDERS + 1}`,
      [BRAND, SHOP_DOMAIN, start, end],
    );
    if (candidates.rows.length > MAX_ORDERS)
      throw new DbacRangeTooLarge(
        "Too many captured orders for this range; choose a shorter period.",
      );
    // SQL narrows the candidates only. Validate the original evidence in JS so
    // stale reviews, remaps and manual decisions keep their existing semantics.
    orders = candidates.rows.filter((order) => historicalWorkbookFlag(order));
    try {
      classifications = await classifyOrders(
        orders.map((order) => order.id),
        client,
      );
    } catch (error) {
      if (
        ["42P01", "3F000", "42501"].includes(
          (error as { code?: string }).code ?? "",
        )
      )
        throw new DbacDataUnavailable(
          "Category mapping is not installed or accessible in this database.",
        );
      throw error;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (["42P01", "42703"].includes((error as { code?: string }).code ?? ""))
      throw new DbacDataUnavailable(
        "Shopify serving tables are not available in this environment.",
      );
    throw error;
  } finally {
    client.release();
  }
  const groups = periods.map((period) => ({
    ...period,
    pendingCount: 0,
    resolvedCount: 0,
    orders: [] as ({
      id: string;
      number: string;
      customerId: string;
      customer: string;
      channel: string;
      reportingDate: string;
      workbookCutoff: string;
    } & ReturnType<typeof workbookReviewState>)[],
  }));
  for (const order of orders) {
    const classification = classifications.get(order.id);
    const exclusion = historicalWorkbookFlag(order);
    if (!exclusion) continue;
    const group = groups.find(
      (p) => p.start <= order.date && p.end >= order.date,
    );
    if (group)
      group.orders.push({
        id: order.id,
        number: order.name ?? order.id,
        customerId: exclusion.customerId,
        customer:
          classification?.customerName?.trim() ||
          classification?.accountName ||
          exclusion.customerId,
        channel: classification?.channel ?? exclusion.channel,
        reportingDate: order.date,
        workbookCutoff: exclusion.cutoff,
        ...workbookReviewState(order, classification),
      });
  }
  for (const group of groups) {
    group.pendingCount = group.orders.filter(
      (o) => o.state === "pending",
    ).length;
    group.resolvedCount = group.orders.length - group.pendingCount;
    group.orders.sort(
      (a, b) =>
        a.reportingDate.localeCompare(b.reportingDate) ||
        a.number.localeCompare(b.number),
    );
  }
  return {
    year,
    coverage,
    total: groups.reduce((sum, g) => sum + g.orders.length, 0),
    pendingCount: groups.reduce((sum, g) => sum + g.pendingCount, 0),
    resolvedCount: groups.reduce((sum, g) => sum + g.resolvedCount, 0),
    periods: groups,
  };
}
export async function getDbacOrders(
  filters: DbacFilters,
  page: number,
  pageSize: number,
  q = "",
) {
  filters = capReportingFilters(filters);
  const snapshot = await readSnapshot(filters, true, true);
  return snapshot.classifications
    ? summarizeChannelOrders(
        snapshot,
        filters,
        snapshot.classifications,
        page,
        pageSize,
        q,
      )
    : summarizeOrders(snapshot, filters, page, pageSize, q);
}
