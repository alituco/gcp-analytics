import type { PoolClient } from "pg";
import { pool } from "../config/db";

export type ProductMatchDecision = "good" | "bad" | "unsure";
export type ProductMatchReview = {
  decision: ProductMatchDecision | null;
  notes: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  version: number;
};
export type ProductMatchReviewEvent = {
  decision: ProductMatchDecision;
  notes: string;
  reviewedAt: string;
  reviewedBy: string;
  version: number;
};
export type ProductMatchSourceRef = {
  fileName: string;
  row?: number;
  label?: string;
  reference: string;
};
export type ProductMatchPurchaseExample = {
  sourceFile: string;
  sourceRow: number | null;
  date: string | null;
  store: string | null;
  description: string | null;
  pack: string | null;
  manufacturer: string | null;
  brand: string | null;
};
export type CatalogProductMatch = {
  productId: string;
  supplier: string;
  sku: string;
  name: string;
  pack: string | null;
  mappingStatus: "accepted" | "source_match" | "needs_review";
  matchKind: string | null;
  matchReason: string;
  sourceScope: string[];
  sourceRefs: ProductMatchSourceRef[];
  purchaseEvidence: {
    description: string | null;
    manufacturer: string | null;
    brand: string | null;
    pack: string | null;
    lastPurchase: string | null;
    examples: ProductMatchPurchaseExample[];
  } | null;
  review: ProductMatchReview;
  history: ProductMatchReviewEvent[];
};
export type CatalogProductMatchIngredient = {
  ingredientId: string;
  sourceId: string;
  name: string;
  baseUnit: string | null;
  recipeCount: number;
  products: CatalogProductMatch[];
};

export class ProductMatchReviewNotFoundError extends Error {
  constructor() {
    super("This ingredient-to-product link no longer exists.");
    this.name = "ProductMatchReviewNotFoundError";
  }
}
export class ProductMatchReviewConflictError extends Error {
  constructor() {
    super("This match was reviewed elsewhere. Reload it before saving.");
    this.name = "ProductMatchReviewConflictError";
  }
}

type ReviewRow = {
  decision: ProductMatchDecision;
  notes: string;
  reviewed_at: string | Date;
  reviewer_email: string | null;
  reviewed_by: number;
  version: number;
};
type LinkRecord = {
  matchKind?: string;
  scope?: string;
  sourceRefs?: unknown[];
};
type PurchaseRow = {
  source_file: string;
  source_row: number;
  purchase_date: string | Date;
  store_id: string;
  pack: string | null;
  raw_data: Record<string, unknown>;
};
type MatchRow = {
  ingredient_id: string;
  ingredient_name: string;
  source_id: string | null;
  base_unit: string | null;
  recipe_count: string | number;
  product_id: string;
  supplier: string;
  sku: string;
  product_name: string;
  pack: string | null;
  mapping_status: CatalogProductMatch["mappingStatus"];
  source_data: { links?: LinkRecord[] };
  decision: ProductMatchDecision | null;
  notes: string | null;
  reviewed_at: string | Date | null;
  reviewer_email: string | null;
  reviewed_by: number | null;
  version: number | null;
  purchases: PurchaseRow[] | null;
};

function iso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}
function rawText(
  raw: Record<string, unknown>,
  ...names: string[]
): string | null {
  const normalized = new Map(
    Object.entries(raw).map(([key, value]) => [
      key.toLowerCase().replace(/[^a-z0-9]/g, ""),
      value,
    ]),
  );
  for (const name of names) {
    const value = normalized.get(name.toLowerCase().replace(/[^a-z0-9]/g, ""));
    if (value != null && String(value).trim()) return String(value).trim();
  }
  return null;
}
function review(row: Partial<ReviewRow> | null): ProductMatchReview {
  return row?.decision
    ? {
        decision: row.decision,
        notes: row.notes || "",
        reviewedAt: iso(row.reviewed_at),
        reviewedBy: row.reviewer_email || String(row.reviewed_by),
        version: Number(row.version),
      }
    : {
        decision: null,
        notes: "",
        reviewedAt: null,
        reviewedBy: null,
        version: 0,
      };
}
function historyEvent(row: ReviewRow): ProductMatchReviewEvent {
  return review(row) as ProductMatchReviewEvent;
}
function sourceReference(reference: string): ProductMatchSourceRef {
  const row = /:(?:row|CSV):(\d+)(?:$|#)/i.exec(reference);
  const file = reference
    .replace(/:(?:row|CSV):\d+(?:#.*)?$/i, "")
    .split("#")[0];
  return {
    fileName: file.split(/[\\/]/).pop() || file,
    ...(row ? { row: Number(row[1]), label: `Row ${row[1]}` } : {}),
    reference,
  };
}
function purchaseExample(row: PurchaseRow): ProductMatchPurchaseExample {
  return {
    sourceFile: row.source_file,
    sourceRow: Number.isInteger(Number(row.source_row))
      ? Number(row.source_row)
      : null,
    date: iso(row.purchase_date)?.slice(0, 10) || null,
    store: row.store_id || null,
    description: rawText(
      row.raw_data || {},
      "DC Product Desc",
      "DC Prod Desc",
      "Product Desc",
    ),
    pack: row.pack,
    manufacturer: rawText(
      row.raw_data || {},
      "DC Product MFC",
      "DC Prod MFC",
      "Manufacturer",
    ),
    brand: rawText(
      row.raw_data || {},
      "DC Product Label",
      "DC Prod Label",
      "Product Brand",
    ),
  };
}

const AFFECTED_RECIPES = `WITH RECURSIVE affected(recipe_id) AS (
  SELECT DISTINCT component.recipe_id
  FROM recipe_catalog.recipe_components component
  WHERE component.brand_key = $1 AND component.ingredient_id = $2
    AND component.retired_at IS NULL
  UNION
  SELECT parent.recipe_id
  FROM recipe_catalog.recipe_components parent
  JOIN affected child ON child.recipe_id = parent.sub_recipe_id
  WHERE parent.brand_key = $1 AND parent.retired_at IS NULL
)
SELECT COUNT(*)::int AS count FROM affected`;

export async function listCatalogProductMatches(
  brandKey: string,
  canReview = true,
) {
  const { rows } = await pool.query<MatchRow>(
    `WITH RECURSIVE usage(ingredient_id, recipe_id) AS (
       SELECT DISTINCT ingredient_id, recipe_id
       FROM recipe_catalog.recipe_components
       WHERE brand_key = $1 AND ingredient_id IS NOT NULL AND retired_at IS NULL
       UNION
       SELECT usage.ingredient_id, parent.recipe_id
       FROM usage
       JOIN recipe_catalog.recipe_components parent ON parent.sub_recipe_id = usage.recipe_id
       WHERE parent.brand_key = $1 AND parent.retired_at IS NULL
     ), counts AS (
       SELECT ingredient_id, COUNT(DISTINCT recipe_id)::int AS recipe_count
       FROM usage GROUP BY ingredient_id
     )
     SELECT ingredient.id AS ingredient_id, ingredient.name AS ingredient_name,
            mapping.external_id AS source_id, ingredient.base_unit,
            COALESCE(counts.recipe_count, 0) AS recipe_count,
            product.id AS product_id, product.supplier, product.sku,
            product.name AS product_name, product.pack, link.mapping_status, link.source_data,
            reviewed.decision, reviewed.notes, reviewed.reviewed_at, reviewed.reviewed_by,
            reviewer.email AS reviewer_email, reviewed.version,
            evidence.purchases
     FROM recipe_catalog.ingredient_products link
     JOIN recipe_catalog.ingredients ingredient ON ingredient.brand_key = link.brand_key AND ingredient.id = link.ingredient_id
     JOIN recipe_catalog.products product ON product.brand_key = link.brand_key AND product.id = link.product_id
     JOIN recipe_catalog.imports imported ON imported.brand_key = ingredient.brand_key AND imported.id = ingredient.source_import_id
     LEFT JOIN recipe_catalog.source_mappings mapping ON mapping.brand_key = ingredient.brand_key
       AND mapping.ingredient_id = ingredient.id AND mapping.entity_kind = 'ingredient'
       AND mapping.source_system = imported.source_system
     LEFT JOIN counts ON counts.ingredient_id = ingredient.id
     LEFT JOIN recipe_catalog.product_match_reviews reviewed ON reviewed.brand_key = link.brand_key
       AND reviewed.ingredient_id = link.ingredient_id AND reviewed.product_id = link.product_id
     LEFT JOIN public.users reviewer ON reviewer.id = reviewed.reviewed_by
     LEFT JOIN LATERAL (
       SELECT jsonb_agg(sample ORDER BY sample.purchase_date DESC, sample.source_row DESC) AS purchases
       FROM (
         SELECT source.source_file, observation.source_row, observation.purchase_date,
                observation.store_id, observation.pack, observation.raw_data
         FROM recipe_catalog.purchase_observations observation
         JOIN recipe_catalog.purchase_imports source ON source.brand_key = observation.brand_key AND source.id = observation.import_id
         WHERE observation.brand_key = link.brand_key AND observation.product_id = product.id
           AND source.status = 'active'
         ORDER BY observation.purchase_date DESC, observation.source_row DESC
         LIMIT 3
       ) sample
     ) evidence ON true
     WHERE link.brand_key = $1
     ORDER BY ingredient.name, product.supplier, product.sku`,
    [brandKey],
  );
  const { rows: histories } = await pool.query<
    ReviewRow & {
      ingredient_id: string;
      product_id: string;
    }
  >(
    `SELECT history.ingredient_id, history.product_id, history.decision, history.notes,
            history.reviewed_at, history.reviewed_by, history.version, reviewer.email AS reviewer_email
     FROM recipe_catalog.product_match_review_history history
     JOIN public.users reviewer ON reviewer.id = history.reviewed_by
     WHERE history.brand_key = $1
     ORDER BY history.version DESC`,
    [brandKey],
  );
  const historyByLink = new Map<string, ProductMatchReviewEvent[]>();
  for (const row of histories) {
    const key = `${row.ingredient_id}:${row.product_id}`;
    historyByLink.set(key, [
      ...(historyByLink.get(key) || []),
      historyEvent(row),
    ]);
  }
  const ingredientMap = new Map<string, CatalogProductMatchIngredient>();
  const summary = {
    ingredients: 0,
    links: rows.length,
    good: 0,
    bad: 0,
    unsure: 0,
    unreviewed: 0,
    equivalent: 0,
  };
  for (const row of rows) {
    const records = row.source_data?.links || [];
    const equivalent = records.some(
      (record) => record.matchKind === "ingredient_equivalent",
    );
    const matchKind = equivalent
      ? "ingredient_equivalent"
      : records.find((record) => record.matchKind)?.matchKind || null;
    const scopes = [
      ...new Set(
        records
          .map((record) => record.scope)
          .filter((scope): scope is string => !!scope),
      ),
    ];
    const references = [
      ...new Set(
        records
          .flatMap((record) => record.sourceRefs || [])
          .filter((ref): ref is string => typeof ref === "string"),
      ),
    ];
    const examples = (row.purchases || []).map(purchaseExample);
    const currentReview = review(row as Partial<ReviewRow>);
    if (currentReview.decision) summary[currentReview.decision]++;
    else summary.unreviewed++;
    if (equivalent) summary.equivalent++;
    const product: CatalogProductMatch = {
      productId: row.product_id,
      supplier: row.supplier,
      sku: row.sku,
      name: row.product_name,
      pack: row.pack,
      mappingStatus: row.mapping_status,
      matchKind,
      matchReason: equivalent
        ? scopes[0] ||
          "Chosen as a comparable ingredient from its description, specifications and pack."
        : row.mapping_status === "source_match"
          ? "The ingredient and supplier catalog names match; the catalog supplies this SKU."
          : row.mapping_status === "accepted"
            ? "Accepted in an earlier product review using the recorded source evidence."
            : "This source link still needs review.",
      sourceScope: scopes,
      sourceRefs: references.map(sourceReference),
      purchaseEvidence: examples.length
        ? {
            description: examples[0].description,
            manufacturer: examples[0].manufacturer,
            brand: examples[0].brand,
            pack: examples[0].pack,
            lastPurchase: examples[0].date,
            examples,
          }
        : null,
      review: currentReview,
      history:
        historyByLink.get(`${row.ingredient_id}:${row.product_id}`) || [],
    };
    let ingredient = ingredientMap.get(row.ingredient_id);
    if (!ingredient) {
      ingredient = {
        ingredientId: row.ingredient_id,
        sourceId: row.source_id || "",
        name: row.ingredient_name,
        baseUnit: row.base_unit,
        recipeCount: Number(row.recipe_count),
        products: [],
      };
      ingredientMap.set(row.ingredient_id, ingredient);
    }
    ingredient.products.push(product);
  }
  summary.ingredients = ingredientMap.size;
  return {
    brandKey,
    canReview,
    summary,
    ingredients: [...ingredientMap.values()],
  };
}

async function reviewHistory(
  client: PoolClient,
  brandKey: string,
  ingredientId: string,
  productId: string,
) {
  const result = await client.query<ReviewRow>(
    `SELECT history.decision, history.notes, history.reviewed_at, history.reviewed_by,
            history.version, reviewer.email AS reviewer_email
     FROM recipe_catalog.product_match_review_history history
     JOIN public.users reviewer ON reviewer.id = history.reviewed_by
     WHERE history.brand_key = $1 AND history.ingredient_id = $2 AND history.product_id = $3
     ORDER BY history.version DESC`,
    [brandKey, ingredientId, productId],
  );
  return result.rows.map(historyEvent);
}

export async function saveCatalogProductMatchReview(input: {
  brandKey: string;
  ingredientId: string;
  productId: string;
  userId: number;
  decision: ProductMatchDecision;
  notes: string;
  expectedVersion: number;
}) {
  if (
    !["good", "bad", "unsure"].includes(input.decision) ||
    typeof input.notes !== "string" ||
    input.notes.length > 4000 ||
    !Number.isSafeInteger(input.expectedVersion) ||
    input.expectedVersion < 0 ||
    !Number.isSafeInteger(input.userId) ||
    input.userId <= 0
  ) {
    throw new TypeError("Invalid product match review.");
  }
  const client = await pool.connect();
  try {
    // The local viewer defaults database sessions to read-only. This authorized
    // review operation explicitly opts only its own transaction into writing.
    await client.query("BEGIN READ WRITE");
    // Serialize even the first review, when no product_match_reviews row exists.
    const link = await client.query(
      `SELECT ingredient_id FROM recipe_catalog.ingredient_products
       WHERE brand_key = $1 AND ingredient_id = $2 AND product_id = $3 FOR UPDATE`,
      [input.brandKey, input.ingredientId, input.productId],
    );
    if (!link.rows.length) throw new ProductMatchReviewNotFoundError();
    const previous = await client.query<ReviewRow>(
      `SELECT decision, notes, reviewed_at, reviewed_by, version
       FROM recipe_catalog.product_match_reviews
       WHERE brand_key = $1 AND ingredient_id = $2 AND product_id = $3`,
      [input.brandKey, input.ingredientId, input.productId],
    );
    const old = previous.rows[0];
    if ((old?.version || 0) !== input.expectedVersion)
      throw new ProductMatchReviewConflictError();
    let saved: ProductMatchReview;
    if (old && old.decision === input.decision && old.notes === input.notes) {
      const history = await reviewHistory(
        client,
        input.brandKey,
        input.ingredientId,
        input.productId,
      );
      saved = history[0] || review(old);
      const impact = await client.query<{ count: number }>(AFFECTED_RECIPES, [
        input.brandKey,
        input.ingredientId,
      ]);
      await client.query("COMMIT");
      return {
        ingredientId: input.ingredientId,
        productId: input.productId,
        review: saved,
        history,
        affectedRecipeCount: Number(impact.rows[0]?.count || 0),
      };
    }
    const result = await client.query<ReviewRow>(
      `INSERT INTO recipe_catalog.product_match_reviews
         (brand_key, ingredient_id, product_id, decision, notes, reviewed_by, reviewed_at, version)
       VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp(), $7)
       ON CONFLICT (brand_key, ingredient_id, product_id) DO UPDATE
       SET decision = EXCLUDED.decision, notes = EXCLUDED.notes,
           reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at, version = EXCLUDED.version
       RETURNING decision, notes, reviewed_at, reviewed_by, version,
         (SELECT email FROM public.users WHERE id = $6) AS reviewer_email`,
      [
        input.brandKey,
        input.ingredientId,
        input.productId,
        input.decision,
        input.notes,
        input.userId,
        input.expectedVersion + 1,
      ],
    );
    const row = result.rows[0];
    await client.query(
      `INSERT INTO recipe_catalog.product_match_review_history
         (brand_key, ingredient_id, product_id, decision, notes, reviewed_by, reviewed_at, version)
       SELECT brand_key, ingredient_id, product_id, decision, notes, reviewed_by, reviewed_at, version
       FROM recipe_catalog.product_match_reviews
       WHERE brand_key = $1 AND ingredient_id = $2 AND product_id = $3 AND version = $4`,
      [input.brandKey, input.ingredientId, input.productId, row.version],
    );
    const history = await reviewHistory(
      client,
      input.brandKey,
      input.ingredientId,
      input.productId,
    );
    const impact = await client.query<{ count: number }>(AFFECTED_RECIPES, [
      input.brandKey,
      input.ingredientId,
    ]);
    saved = review(row);
    await client.query("COMMIT");
    return {
      ingredientId: input.ingredientId,
      productId: input.productId,
      review: saved,
      history,
      affectedRecipeCount: Number(impact.rows[0]?.count || 0),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
