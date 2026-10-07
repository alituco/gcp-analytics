import { CHANNEL_COLORS } from "./channelMapping";
import { sumKnownValues } from "./financialPresentation";
import { salesValue } from "./freightPresentation";
import type {
  BusinessChannel,
  DbacFilters,
  DbacOrderSource,
  DbacSalesResponse,
  DbacSourceSummary,
  DbacSourcePoint,
} from "./types";
import { isFilterableSource } from "./utils";

export type BreakdownRow = Omit<DbacSourceSummary, "source" | "series"> & {
  sales: number | null;
  comparisonSales: number | null;
  series: (DbacSourcePoint & {
    sales: number | null;
    comparisonSales: number | null;
  })[];
  id: string;
  channel?: BusinessChannel;
  source?: DbacOrderSource;
  color: string;
  description?: string;
  filterable: boolean;
  selected: boolean;
};

function sourceColor(source: DbacOrderSource) {
  return source === "shop"
    ? "var(--dbac-accent)"
    : source === "subscriptions"
      ? "#5ac8fa"
      : source === "draft_orders"
        ? "#b099ef"
        : "#71849a";
}

function sourceDescription(source: DbacOrderSource) {
  return source === "shop"
    ? "One-time purchases"
    : source === "subscriptions"
      ? "Recurring purchases"
      : source === "draft_orders"
        ? "Orders created through Shopify drafts"
        : source === "unavailable"
          ? "Order type not yet identified"
          : "Other captured sources";
}

/** The HTML keeps all channels visible while filtering the hero and order drilldown. */
export function channelPresentation(
  data: DbacSalesResponse,
  filters: DbacFilters,
  includeFreight = false,
) {
  const channels = Boolean(
    data.capabilities.channelMapping && data.channels?.length,
  );
  const rawRail = channels
    ? data.channels!.map((row) => ({
        ...row,
        id: row.channel,
        color: CHANNEL_COLORS[row.channel],
        filterable: true,
        selected: filters.businessChannel === row.channel,
      }))
    : data.sources.map((row) => ({
        ...row,
        id: row.source,
        color: sourceColor(row.source),
        description: sourceDescription(row.source),
        filterable: isFilterableSource(row.source),
        selected: filters.source === row.source,
      }));
  const rail: BreakdownRow[] = rawRail.map((row) => ({
    ...row,
    sales: salesValue(row.netSales, row.shipping, includeFreight),
    comparisonSales: salesValue(
      row.comparisonNetSales,
      row.comparisonShipping,
      includeFreight,
    ),
    series: row.series.map((point) => ({
      ...point,
      sales: salesValue(point.netSales, point.shipping, includeFreight),
      comparisonSales: salesValue(
        point.comparisonNetSales,
        point.comparisonShipping,
        includeFreight,
      ),
    })),
  }));
  const allSales = sumKnownValues(rail.map((row) => row.sales));
  const allComparisonSales = sumKnownValues(
    rail.map((row) => row.comparisonSales),
  );
  if (includeFreight) {
    for (const row of rail) {
      row.share =
        allSales != null && allSales > 0 && row.sales != null
          ? row.sales / allSales
          : null;
      row.comparisonShare =
        allComparisonSales != null &&
        allComparisonSales > 0 &&
        row.comparisonSales != null
          ? row.comparisonSales / allComparisonSales
          : null;
    }
  }
  const selectedChannel =
    channels && filters.businessChannel && filters.businessChannel !== "all"
      ? filters.businessChannel
      : null;
  const orders = rail.reduce((total, row) => total + row.orders, 0);
  // AOV is based on placed merchandise in event mode, so do not derive it from net.
  const initialMerchandise = sumKnownValues(
    rail.map((row) =>
      row.orders === 0 ? 0 : row.aov === null ? null : row.aov * row.orders,
    ),
  );
  const totals = channels
    ? {
        orders,
        grossSales: sumKnownValues(rail.map((row) => row.grossSales)),
        discounts: sumKnownValues(rail.map((row) => row.discounts)),
        refunds: sumKnownValues(rail.map((row) => row.refunds)),
        netSales: sumKnownValues(rail.map((row) => row.netSales)),
        aov:
          orders > 0 &&
          initialMerchandise !== null &&
          rail.every((row) => row.netSales !== null)
            ? initialMerchandise / orders
            : null,
      }
    : data.current;
  return {
    channels,
    rail,
    breakdown: rail,
    totals,
    sales: channels
      ? allSales
      : salesValue(
          data.current.netSales,
          data.current.shipping,
          includeFreight,
        ),
    comparisonSales: channels
      ? allComparisonSales
      : salesValue(
          data.comparison?.netSales,
          data.comparison?.shipping,
          includeFreight,
        ),
    comparisonNetSales: channels
      ? sumKnownValues(rail.map((row) => row.comparisonNetSales))
      : (data.comparison?.netSales ?? null),
    filtered: channels ? selectedChannel !== null : filters.source !== "all",
    selectedLabel: selectedChannel
      ? rail.find((row) => row.channel === selectedChannel)?.label
      : null,
  };
}
