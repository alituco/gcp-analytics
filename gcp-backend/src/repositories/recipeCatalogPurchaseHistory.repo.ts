import {
  changedReviewedPack,
  productReviewedPurchaseCtes,
} from "./recipeCatalogReviewedPurchases";
import { createHash } from "node:crypto";
import { pool } from "../config/db";
import {
  approvedIdentityRecoverySources,
  approvedPackRecoverySql,
  approvedPurchaseConversion,
} from "../services/recipeCatalog/rules/purchases/approvedPurchaseConversions";
import type { CatalogPriceYear } from "../services/recipeCatalog/costing/recipeCostHistory";

export type CatalogPurchaseHistoryPoint = {
  date: string;
  price: string;
  totalSpend: string;
  totalCases: string;
  storeCount: number;
  observationCount: number;
  stores: {
    storeId: string;
    totalSpend: string;
    totalCases: string;
    observationCount: number;
  }[];
};
export type CatalogPurchaseHistorySeries = {
  changedReviewedPack?: boolean;
  purchaseGtin?: string | null;
  purchaseDescription?: string | null;
  costingPack?: string | null;
  conversionReason?: string | null;
  id: string;
  label: string;
  pack: string;
  supplier: string;
  dc: string;
  scope: "all_stores";
  unit: "USD / case";
  points: CatalogPurchaseHistoryPoint[];
  productId?: string;
  sku?: string;
  ingredientId?: string;
  ingredientName?: string;
  mappingStatus?: "accepted" | "source_match" | "needs_review";
  matchKind?: string | null;
  reviewDecision?: "good" | "bad" | "unsure";
};

/** Follow existing ingredient links only; never infer equivalence from names. */
export async function getLinkedIngredientPurchaseHistory(
  brandKey: string,
  ingredients: { ingredientId: string; name: string; mappingStatus?: string }[],
  products: Map<
    string,
    {
      productId: string;
      sku: string;
      mappingStatus: "accepted" | "source_match" | "needs_review";
      reviewDecision?: "good" | "bad" | "unsure";
      costingPack?: string | null;
      conversionReason?: string | null;
      matchKind?: string | null;
      ingredientSourceId?: string;
      supplier?: string;
    }[]
  >,
  priceYear?: CatalogPriceYear,
  options: { includeRejected?: boolean; signal?: AbortSignal } = {},
) {
  const { signal } = options;
  signal?.throwIfAborted();
  const ids = [
    ...new Set([...products.values()].flat().map((p) => p.productId)),
  ];
  if (!ids.length)
    return getCatalogPurchaseHistory(brandKey, null, priceYear, signal);
  // A product may be a wrong match for one ingredient and a valid match for
  // another. Keep its standalone purchasing history, but omit only the rejected
  // ingredient/product pairs from combined ingredient prices.
  const pairKey = (ingredientId: string, productId: string) =>
    JSON.stringify([ingredientId, productId]);
  const rejectedPairs = new Set<string>();
  if (!options.includeRejected) {
    const rejected = await pool.query<{
      ingredient_id: string;
      product_id: string;
    }>(
      `SELECT ingredient_id,product_id FROM recipe_catalog.product_match_reviews
       WHERE brand_key=$1 AND decision='bad'
         AND ingredient_id=ANY($2::uuid[]) AND product_id=ANY($3::uuid[])`,
      [brandKey, [...products.keys()], ids],
    );
    for (const row of rejected.rows)
      rejectedPairs.add(pairKey(row.ingredient_id, row.product_id));
  }
  const includedProducts = new Map(
    [...products].map(([ingredientId, linked]) => [
      ingredientId,
      linked.filter(
        (product) =>
          !rejectedPairs.has(pairKey(ingredientId, product.productId)),
      ),
    ]),
  );
  const includedIds = [
    ...new Set([...includedProducts.values()].flat().map((p) => p.productId)),
  ];
  if (!includedIds.length)
    return getCatalogPurchaseHistory(brandKey, null, priceYear, signal);
  // Take one product per worker at a time. A canceled ingredient cannot leave
  // all of its remaining products queued behind another request.
  const histories = new Map<
    string,
    Awaited<ReturnType<typeof getCatalogPurchaseHistory>>
  >();
  const pending = includedIds.values();
  async function loadProducts() {
    for (const id of pending) {
      const history = await getCatalogPurchaseHistory(
        brandKey,
        id,
        priceYear,
        signal,
      );
      histories.set(id, history);
    }
  }
  await Promise.all(
    Array.from(
      { length: Math.min(historyConcurrency, includedIds.length) },
      loadProducts,
    ),
  );
  const metadata = {
    year: priceYear ?? null,
    scope: "all_stores" as const,
    aggregation: "case_weighted_daily_average" as const,
    sourceFile: null as string | null,
    sourceFiles: [] as string[],
    sourceStart: null as string | null,
    sourceEnd: null as string | null,
    appliedPackRecoveryObservationCount: 0,
    appliedIdentityRecoveryObservationCount: 0,
    approvedIdentityRecoverySources: [] as string[],
    matchedObservationCount: 0,
    excludedObservationCount: 0,
    exclusions: {} as Record<string, number>,
  };
  // Merge metadata in link order, regardless of completion order.
  for (const id of includedIds) {
    const m = histories.get(id)!.priceHistoryMetadata;
    metadata.sourceFiles = [
      ...new Set([...metadata.sourceFiles, ...m.sourceFiles]),
    ];
    metadata.sourceFile =
      metadata.sourceFiles.length === 1 ? metadata.sourceFiles[0] : null;
    if (
      m.sourceStart &&
      (!metadata.sourceStart || m.sourceStart < metadata.sourceStart)
    )
      metadata.sourceStart = m.sourceStart;
    if (
      m.sourceEnd &&
      (!metadata.sourceEnd || m.sourceEnd > metadata.sourceEnd)
    )
      metadata.sourceEnd = m.sourceEnd;
    metadata.appliedPackRecoveryObservationCount +=
      m.appliedPackRecoveryObservationCount;
    metadata.appliedIdentityRecoveryObservationCount +=
      m.appliedIdentityRecoveryObservationCount;
    metadata.approvedIdentityRecoverySources = [
      ...new Set([
        ...metadata.approvedIdentityRecoverySources,
        ...m.approvedIdentityRecoverySources,
      ]),
    ];
    metadata.matchedObservationCount += m.matchedObservationCount;
    metadata.excludedObservationCount += m.excludedObservationCount;
    for (const [reason, count] of Object.entries(m.exclusions))
      metadata.exclusions[reason] = (metadata.exclusions[reason] ?? 0) + count;
  }
  const series = ingredients.flatMap((ingredient) =>
    (includedProducts.get(ingredient.ingredientId) ?? []).flatMap((product) =>
      (histories.get(product.productId)?.priceHistory ?? []).map((s) => {
        const mappingStatus =
          ingredient.mappingStatus === "needs_review"
            ? ("needs_review" as const)
            : product.mappingStatus;
        const conversion = s.changedReviewedPack
          ? null
          : approvedPurchaseConversion({
              brandKey,
              ingredientSourceId: product.ingredientSourceId,
              supplier: product.supplier ?? s.supplier,
              sku: product.sku,
              purchaseGtin: s.purchaseGtin,
              purchaseDescription: s.purchaseDescription,
              mappingStatus,
              pack: s.pack,
              costingPack: product.costingPack,
            });
        return {
          ...s,
          id: `${ingredient.ingredientId}:${s.id}`,
          productId: product.productId,
          sku: product.sku,
          costingPack: s.changedReviewedPack
            ? null
            : (conversion?.costingPack ?? product.costingPack),
          conversionReason: s.changedReviewedPack
            ? null
            : (conversion?.conversionReason ?? product.conversionReason),
          ...(conversion
            ? {
                conversionApproval: conversion.conversionApproval,
                conversionSource: conversion.conversionSource,
                conversionVersion: conversion.conversionVersion,
              }
            : {}),
          matchKind: product.matchKind,
          ...(product.reviewDecision
            ? { reviewDecision: product.reviewDecision }
            : {}),
          ingredientId: ingredient.ingredientId,
          ingredientName: ingredient.name,
          mappingStatus,
        };
      }),
    ),
  );
  return { priceHistory: series, priceHistoryMetadata: metadata };
}

// Each product runs its source, status and daily-price queries sequentially.
// Share two slots across simultaneous ingredient and product requests so a
// single large ingredient cannot occupy the entire five-connection pool.
const historyConcurrency = 2;
const historyWaiters: (() => void)[] = [];
let availableHistorySlots = historyConcurrency;

function waitForHistorySlot(signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    function resume() {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }
    function cancel() {
      const index = historyWaiters.indexOf(resume);
      if (index !== -1) historyWaiters.splice(index, 1);
      reject(signal?.reason);
    }
    historyWaiters.push(resume);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

export async function getCatalogPurchaseHistory(
  brandKey: string,
  productId: string | null,
  priceYear?: CatalogPriceYear,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (availableHistorySlots > 0) availableHistorySlots--;
  else await waitForHistorySlot(signal);
  try {
    signal?.throwIfAborted();
    return await loadCatalogPurchaseHistory(
      brandKey,
      productId,
      priceYear,
      signal,
    );
  } finally {
    const next = historyWaiters.shift();
    if (next) next();
    else availableHistorySlots++;
  }
}

async function loadCatalogPurchaseHistory(
  brandKey: string,
  productId: string | null,
  priceYear?: CatalogPriceYear,
  signal?: AbortSignal,
) {
  const empty = {
    priceHistory: [] as CatalogPurchaseHistorySeries[],
    priceHistoryMetadata: {
      year: priceYear ?? null,
      scope: "all_stores" as const,
      aggregation: "case_weighted_daily_average" as const,
      sourceFile: null as string | null,
      sourceFiles: [] as string[],
      sourceStart: null as string | null,
      sourceEnd: null as string | null,
      appliedPackRecoveryObservationCount: 0,
      appliedIdentityRecoveryObservationCount: 0,
      approvedIdentityRecoverySources: [] as string[],
      matchedObservationCount: 0,
      excludedObservationCount: 0,
      exclusions: {} as Record<string, number>,
    },
  };
  let sources: {
    id: string;
    year: CatalogPriceYear;
    source_file: string;
    source_start: string;
    source_end: string;
  }[];
  try {
    const result = await pool.query<{
      id: string;
      year: CatalogPriceYear;
      source_file: string;
      source_start: string;
      source_end: string;
    }>(
      `SELECT id,year,source_file,to_char(source_start,'YYYY-MM-DD') AS source_start,to_char(source_end,'YYYY-MM-DD') AS source_end
       FROM recipe_catalog.purchase_imports WHERE brand_key = $1 AND status = 'active'${priceYear === undefined ? "" : " AND year = $2"} ORDER BY year,id`,
      priceYear === undefined ? [brandKey] : [brandKey, priceYear],
    );
    sources = result.rows.map((source) => {
      const year = source.year ?? priceYear!;
      return {
        ...source,
        year,
        source_start:
          source.source_start && source.source_start > `${year}-01-01`
            ? source.source_start
            : `${year}-01-01`,
        source_end:
          source.source_end && source.source_end < `${year}-12-31`
            ? source.source_end
            : `${year}-12-31`,
      };
    });
  } catch (error) {
    // Catalog details remain available before the optional history migration.
    if ((error as { code?: string }).code === "42P01") return empty;
    throw error;
  }
  signal?.throwIfAborted();
  if (!sources.length) return empty;
  const importIds = sources.map((source) => source.id);
  const metadata = {
    ...empty.priceHistoryMetadata,
    sourceFile: sources.length === 1 ? sources[0].source_file : null,
    sourceFiles: [...new Set(sources.map((source) => source.source_file))],
    sourceStart: sources.map((source) => source.source_start).sort()[0],
    sourceEnd: sources
      .map((source) => source.source_end)
      .sort()
      .at(-1)!,
  };
  const storeColumn = brandKey === "mooyah" ? "viewer.store_key" : "o.store_id";
  const storeJoin =
    brandKey === "mooyah"
      ? `
    LEFT JOIN recipe_catalog.purchase_store_aliases alias ON alias.brand_key=o.brand_key AND alias.invoice_store_id=o.store_id
    JOIN (SELECT s->>'storeKey' AS store_key FROM public.plum_discovered_store_rosters,
          jsonb_array_elements(stores) s WHERE brand_key=$1) viewer
      ON viewer.store_key=coalesce(alias.plum_store_key,ltrim(split_part(o.store_id,':',1),'0'))`
      : "";
  const counts = await pool.query<{
    status: string;
    count: string;
    recovered_count?: string;
  }>(
    `WITH ${productReviewedPurchaseCtes} SELECT o.status,count(*) AS count,count(*) FILTER (WHERE ${approvedPackRecoverySql()}) AS recovered_count FROM cost_observations o ${storeJoin}
     JOIN recipe_catalog.purchase_imports imported ON imported.brand_key=o.brand_key AND imported.id=o.import_id AND imported.status='active'
     JOIN recipe_catalog.products product ON product.brand_key=o.brand_key AND product.id=o.product_id
     WHERE o.brand_key = $1 AND o.product_id = $2 AND o.import_id = ANY($3::uuid[])
       AND o.purchase_date >= GREATEST(imported.source_start,make_date(imported.year,1,1))
       AND o.purchase_date <= LEAST(imported.source_end,make_date(imported.year,12,31)) GROUP BY o.status`,
    [brandKey, productId, importIds],
  );
  signal?.throwIfAborted();
  for (const row of counts.rows) {
    metadata.matchedObservationCount += Number(row.count);
    const recovered = Number(row.recovered_count ?? 0);
    if (row.status === "pack_unverified")
      metadata.appliedPackRecoveryObservationCount += recovered;
    if (row.status === "identity_conflict") {
      metadata.appliedIdentityRecoveryObservationCount += recovered;
      if (recovered)
        metadata.approvedIdentityRecoverySources =
          approvedIdentityRecoverySources();
    }
    if (row.status !== "eligible" && Number(row.count) > recovered) {
      metadata.excludedObservationCount += Number(row.count) - recovered;
      metadata.exclusions[row.status] = Number(row.count) - recovered;
    }
  }
  const result = await pool.query<{
    purchase_gtin?: string;
    purchase_description?: string;
    supplier: string;
    dc: string;
    pack: string;
    pack_key: string;
    changed_pack?: boolean;
    date: string;
    price: string;
    total_spend: string;
    total_cases: string;
    store_count: string;
    observation_count: string;
    stores: CatalogPurchaseHistoryPoint["stores"];
  }>(
    `WITH ${productReviewedPurchaseCtes}, store_totals AS (
       SELECT o.supplier,o.dc,bool_or(${changedReviewedPack}) AS changed_pack,min(o.pack) AS pack,o.pack_key,o.purchase_date,${storeColumn} AS store_id,
              COALESCE(NULLIF(o.raw_data->>'UPC',''),NULLIF(o.raw_data->>'Master UPC',''),o.raw_data->>'DC Product UPC') AS purchase_gtin,
              o.raw_data->>'DC Product Desc' AS purchase_description,
              sum(o.spend) AS spend,sum(o.cases) AS cases,count(*) AS observation_count
       FROM cost_observations o ${storeJoin}
       JOIN recipe_catalog.purchase_imports imported ON imported.brand_key=o.brand_key AND imported.id=o.import_id AND imported.status='active'
     JOIN recipe_catalog.products product ON product.brand_key=o.brand_key AND product.id=o.product_id
       WHERE o.brand_key = $1 AND o.product_id = $2 AND o.import_id = ANY($3::uuid[]) AND (o.status = 'eligible' OR ${approvedPackRecoverySql()})
         AND o.order_uom = 'CS' AND o.spend > 0 AND o.cases > 0
         AND o.purchase_date >= GREATEST(imported.source_start,make_date(imported.year,1,1))
         AND o.purchase_date <= LEAST(imported.source_end,make_date(imported.year,12,31))
       GROUP BY o.supplier,o.dc,o.pack_key,o.purchase_date,${storeColumn},COALESCE(NULLIF(o.raw_data->>'UPC',''),NULLIF(o.raw_data->>'Master UPC',''),o.raw_data->>'DC Product UPC'),o.raw_data->>'DC Product Desc'
     )
     SELECT supplier,dc,bool_or(changed_pack) AS changed_pack,min(pack) AS pack,pack_key,purchase_gtin,purchase_description,to_char(purchase_date,'YYYY-MM-DD') AS date,
            round(sum(spend)/NULLIF(sum(cases),0),6)::text AS price,
            sum(spend)::text AS total_spend,sum(cases)::text AS total_cases,
            count(DISTINCT store_id) AS store_count,sum(observation_count) AS observation_count,
            jsonb_agg(jsonb_build_object('storeId',store_id,'totalSpend',spend::text,
              'totalCases',cases::text,'observationCount',observation_count) ORDER BY store_id) AS stores
     FROM store_totals
     GROUP BY supplier,dc,pack_key,purchase_date,purchase_gtin,purchase_description ORDER BY supplier,dc,pack_key,purchase_date,purchase_gtin`,
    [brandKey, productId, importIds],
  );
  signal?.throwIfAborted();
  const series = new Map<string, CatalogPurchaseHistorySeries>();
  for (const row of result.rows) {
    const key = JSON.stringify([
      row.supplier,
      row.dc,
      row.pack_key,
      row.purchase_gtin ?? null,
      row.purchase_description ?? null,
    ]);
    let entry = series.get(key);
    if (!entry) {
      entry = {
        id: createHash("sha256")
          .update(JSON.stringify([brandKey, productId, key]))
          .digest("hex")
          .slice(0, 24),
        label: `${row.dc} · ${row.pack}`,
        ...(row.purchase_gtin ? { purchaseGtin: row.purchase_gtin } : {}),
        ...(row.purchase_description
          ? { purchaseDescription: row.purchase_description }
          : {}),
        pack: row.pack,
        supplier: row.supplier,
        dc: row.dc,
        scope: "all_stores",
        unit: "USD / case",
        points: [],
      };
      series.set(key, entry);
    }
    if (row.changed_pack) entry.changedReviewedPack = true;
    entry.points.push({
      date: row.date,
      price: row.price,
      totalSpend: row.total_spend,
      totalCases: row.total_cases,
      storeCount: Number(row.store_count),
      observationCount: Number(row.observation_count),
      stores: row.stores ?? [],
    });
  }
  return {
    priceHistory: [...series.values()].sort(
      (a, b) =>
        b.points.length - a.points.length || a.label.localeCompare(b.label),
    ),
    priceHistoryMetadata: metadata,
  };
}
