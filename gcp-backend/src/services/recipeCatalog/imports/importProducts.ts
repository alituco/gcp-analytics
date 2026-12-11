import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { Pool, PoolClient } from "pg";
import { physicalPack } from "../costing/recipeCostHistory";
import { purchasePackKey } from "./importPurchaseHistory";

import {
  assertCatalogImportEnvironment,
  canonicalJson,
  catalogId,
} from "./importCatalog";

export type ProductMappingStatus = "accepted" | "source_match" | "needs_review";
export type CatalogProductLink = Record<string, unknown> & {
  ingredientSourceId: string;
  supplier: string;
  sku: string;
  name: string;
  pack: string | null;
  mappingStatus: ProductMappingStatus;
  sourceRefs: string[];
};
export type ProductLinksArtifact = {
  brandKey: "mooyah";
  sourceFiles: { filename: string; sha256: string }[];
  links: CatalogProductLink[];
};
export type InspectedProductLinks = {
  artifact: ProductLinksArtifact;
  artifactSha256: string;
  contentSha256: string;
};
export type ProductImportResult = {
  status: "validated" | "loaded" | "already_loaded";
  brandKey: "mooyah";
  artifactSha256: string;
  contentSha256: string;
  products: number;
  ingredientLinks: number;
  ingredients: number;
};

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function exactFields(
  value: Record<string, unknown>,
  fields: string[],
  label: string,
): void {
  for (const key of Object.keys(value)) {
    if (!fields.includes(key))
      throw new Error(`${label}: unsupported field ${key}`);
  }
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new Error(`${label} must be a non-empty, unpadded string`);
  }
  return value;
}

export function validateProductLinks(value: unknown): ProductLinksArtifact {
  const input = object(value, "Product links artifact");
  exactFields(input, ["brandKey", "sourceFiles", "links"], "Artifact");
  if (input.brandKey !== "mooyah")
    throw new Error("This importer accepts Mooyah product links only");
  if (!Array.isArray(input.sourceFiles) || input.sourceFiles.length === 0) {
    throw new Error("Product links require source files and hashes");
  }
  const filenames = new Set<string>();
  const sourceFiles = input.sourceFiles.map((raw, index) => {
    const row = object(raw, `Source file ${index + 1}`);
    exactFields(row, ["filename", "sha256"], "Source file");
    const filename = text(row.filename, "Source filename");
    if (filenames.has(filename))
      throw new Error(`Duplicate source file ${filename}`);
    filenames.add(filename);
    const sha256 = text(row.sha256, "Source hash");
    if (!/^[0-9a-f]{64}$/.test(sha256))
      throw new Error("Source hash must be SHA-256");
    return { filename, sha256 };
  });
  if (!Array.isArray(input.links) || input.links.length === 0) {
    throw new Error("Product links artifact is empty");
  }
  const keys = new Set<string>();
  const products = new Map<string, { name: string; pack: string | null }>();
  const links = input.links.map((raw, index): CatalogProductLink => {
    const row = object(raw, `Product link ${index + 1}`);
    exactFields(
      row,
      [
        "ingredientSourceId",
        "supplier",
        "sku",
        "name",
        "pack",
        "mappingStatus",
        "sourceRefs",
        "scope",
        "storeIds",
        "acceptedAt",
        "operationsApproval",
        "matchKind",
        "costingPack",
        "conversionReason",
      ],
      "Product link",
    );
    const ingredientSourceId = text(
      row.ingredientSourceId,
      "Ingredient source ID",
    );
    const supplier = text(row.supplier, "Supplier");
    const sku = text(row.sku, "SKU");
    const name = text(row.name, "Product name");
    const pack =
      row.pack === null || row.pack === undefined
        ? null
        : text(row.pack, "Product pack");
    const mappingStatus = row.mappingStatus;
    if (
      mappingStatus !== "accepted" &&
      mappingStatus !== "source_match" &&
      mappingStatus !== "needs_review"
    ) {
      throw new Error("Unsupported product mapping status");
    }
    if (!Array.isArray(row.sourceRefs) || row.sourceRefs.length === 0) {
      throw new Error("Every product link requires source references");
    }
    const sourceRefs = row.sourceRefs.map((ref) =>
      text(ref, "Source reference"),
    );
    if (
      row.matchKind !== undefined &&
      row.matchKind !== "ingredient_equivalent"
    )
      throw new Error("Unsupported ingredient match kind");
    if (row.costingPack !== undefined) {
      if (!pack || !physicalPack(text(row.costingPack, "Costing pack")))
        throw new Error(
          "Costing conversion requires a source pack and physical costing pack",
        );
      text(row.conversionReason, "Conversion reason");
    } else if (row.conversionReason !== undefined) {
      throw new Error("Conversion reason requires a costing pack");
    }
    for (const ref of sourceRefs) {
      if (
        !sourceFiles.some(
          (file) =>
            ref === file.filename ||
            ref.startsWith(`${file.filename}:`) ||
            ref.startsWith(`${file.filename}#`),
        )
      ) {
        throw new Error(`Source reference has no hashed source file: ${ref}`);
      }
    }
    for (const field of [
      "scope",
      "operationsApproval",
      "acceptedAt",
    ] as const) {
      if (row[field] !== undefined) text(row[field], field);
    }
    if (
      row.acceptedAt !== undefined &&
      !Number.isFinite(Date.parse(row.acceptedAt as string))
    ) {
      throw new Error("acceptedAt must be a valid source timestamp");
    }
    if (row.storeIds !== undefined) {
      if (!Array.isArray(row.storeIds))
        throw new Error("storeIds must be an array");
      row.storeIds.forEach((storeId) => text(storeId, "Store ID"));
    }
    const key = JSON.stringify([ingredientSourceId, supplier, sku]);
    if (keys.has(key))
      throw new Error(
        `Duplicate ingredient/product link for ${ingredientSourceId}`,
      );
    keys.add(key);
    const productKey = JSON.stringify([supplier, sku]);
    const existing = products.get(productKey);
    if (existing && (existing.name !== name || existing.pack !== pack)) {
      throw new Error(
        `Conflicting description or pack for supplier SKU ${sku}`,
      );
    }
    products.set(productKey, { name, pack });
    return {
      ...row,
      ingredientSourceId,
      supplier,
      sku,
      name,
      pack,
      mappingStatus,
      sourceRefs,
    };
  });
  return { brandKey: "mooyah", sourceFiles, links };
}

export async function inspectProductLinksFile(
  filePath: string,
): Promise<InspectedProductLinks> {
  const bytes = await readFile(filePath);
  const artifact = validateProductLinks(JSON.parse(bytes.toString("utf8")));
  return {
    artifact,
    artifactSha256: createHash("sha256").update(bytes).digest("hex"),
    contentSha256: createHash("sha256")
      .update(canonicalJson(artifact))
      .digest("hex"),
  };
}

function productKey(supplier: string, sku: string): string {
  return JSON.stringify([supplier, sku]);
}

type History = {
  artifactSha256: string;
  contentSha256: string;
  sourceFiles: ProductLinksArtifact["sourceFiles"];
  links: CatalogProductLink[];
};

function provenance(
  inspection: InspectedProductLinks,
  links: CatalogProductLink[],
  previous: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const entry: History = {
    artifactSha256: inspection.artifactSha256,
    contentSha256: inspection.contentSha256,
    sourceFiles: inspection.artifact.sourceFiles,
    links,
  };
  const history = Array.isArray(previous?.importHistory)
    ? [...previous.importHistory]
    : [];
  if (
    !history.some(
      (raw) =>
        object(raw, "Stored product history").artifactSha256 ===
        entry.artifactSha256,
    )
  ) {
    history.push(entry);
  }
  return { ...previous, ...entry, importHistory: history };
}

type ProductRow = {
  id: string;
  supplier: string;
  sku: string;
  name: string;
  pack: string | null;
  source_data: Record<string, unknown>;
};
type LinkRow = {
  ingredient_id: string;
  product_id: string;
  mapping_status: ProductMappingStatus;
  source_data: Record<string, unknown>;
};

export async function importProductLinks(
  pool: Pick<Pool, "connect">,
  inspected: InspectedProductLinks,
  options: { apply: boolean; environment?: NodeJS.ProcessEnv },
): Promise<ProductImportResult> {
  // Revalidate caller-provided data before a connection can be acquired.
  const artifact = validateProductLinks(inspected.artifact);
  if (
    !/^[0-9a-f]{64}$/.test(inspected.artifactSha256) ||
    inspected.contentSha256 !==
      createHash("sha256").update(canonicalJson(artifact)).digest("hex")
  ) {
    throw new Error("Product artifact fingerprint does not match its content");
  }
  assertCatalogImportEnvironment(options.environment ?? process.env);
  const client = await pool.connect();
  try {
    await client.query(
      options.apply
        ? "BEGIN"
        : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    if (options.apply)
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        "recipe_catalog:mooyah:products",
      ]);
    const sourceIds = [
      ...new Set(artifact.links.map((link) => link.ingredientSourceId)),
    ];
    const ingredientMappings = await client.query<{
      external_id: string;
      ingredient_id: string;
    }>(
      `SELECT mapping.external_id, mapping.ingredient_id
       FROM recipe_catalog.source_mappings mapping
       JOIN recipe_catalog.ingredients ingredient ON ingredient.brand_key = mapping.brand_key AND ingredient.id = mapping.ingredient_id
       JOIN recipe_catalog.imports source_import ON source_import.brand_key = ingredient.brand_key AND source_import.id = ingredient.source_import_id
       WHERE mapping.brand_key = 'mooyah' AND mapping.source_system = 'mooyah_workbook'
         AND mapping.entity_kind = 'ingredient' AND mapping.external_id = ANY($1::text[])
         AND source_import.status = 'active'`,
      [sourceIds],
    );
    const ingredientIds = new Map(
      ingredientMappings.rows.map((row) => [
        row.external_id,
        row.ingredient_id,
      ]),
    );
    for (const id of sourceIds) {
      if (!ingredientIds.has(id))
        throw new Error(
          `Missing active Mooyah ingredient source mapping ${id}`,
        );
    }
    const grouped = new Map<string, CatalogProductLink[]>();
    for (const link of artifact.links) {
      const key = productKey(link.supplier, link.sku);
      grouped.set(key, [...(grouped.get(key) ?? []), link]);
    }
    const summary: ProductImportResult = {
      status: "validated",
      brandKey: "mooyah",
      artifactSha256: inspected.artifactSha256,
      contentSha256: inspected.contentSha256,
      products: grouped.size,
      ingredientLinks: artifact.links.length,
      ingredients: sourceIds.length,
    };
    if (!options.apply) {
      await client.query("COMMIT");
      return summary;
    }
    const productIdentities = [...grouped.values()].map((links) => ({
      supplier: links[0]!.supplier,
      sku: links[0]!.sku,
    }));
    const existingProducts = await client.query<ProductRow>(
      `SELECT product.id, product.supplier, product.sku, product.name, product.pack, product.source_data
       FROM recipe_catalog.products product
       JOIN jsonb_to_recordset($1::jsonb) AS incoming(supplier text, sku text)
         ON incoming.supplier = product.supplier AND incoming.sku = product.sku
       WHERE product.brand_key = 'mooyah'`,
      [JSON.stringify(productIdentities)],
    );
    const oldProducts = new Map(
      existingProducts.rows.map((row) => [
        productKey(row.supplier, row.sku),
        row,
      ]),
    );
    const products = [...grouped.entries()].map(([key, links]) => {
      const old = oldProducts.get(key);
      const link = links[0]!;
      let pack = link.pack;
      // A workbook with a blank pack must preserve the established iTrade case size.
      if (
        old?.pack &&
        (old.source_data.itradePackReview || old.source_data.itradePurchasePack)
      ) {
        if (pack && purchasePackKey(pack) !== purchasePackKey(old.pack)) {
          throw new Error(
            `Catalog pack conflicts with the confirmed iTrade pack for ${link.supplier}, SKU ${link.sku}`,
          );
        }
        pack = old.pack;
      }
      return {
        id:
          old?.id ??
          catalogId("mooyah", "supplier_product", link.supplier, link.sku),
        supplier: link.supplier,
        sku: link.sku,
        name: link.name,
        pack,
        source_data: provenance(inspected, links, old?.source_data),
      };
    });
    const productIds = new Map(
      products.map((row) => [productKey(row.supplier, row.sku), row.id]),
    );
    const oldLinkResult = await client.query<LinkRow>(
      `SELECT ingredient_id, product_id, mapping_status, source_data FROM recipe_catalog.ingredient_products
       WHERE brand_key = 'mooyah' AND ingredient_id = ANY($1::uuid[]) AND product_id = ANY($2::uuid[])`,
      [[...ingredientIds.values()], products.map((row) => row.id)],
    );
    const oldLinks = new Map(
      oldLinkResult.rows.map((row) => [
        `${row.ingredient_id}:${row.product_id}`,
        row,
      ]),
    );
    const links = artifact.links.map((link) => {
      const ingredientId = ingredientIds.get(link.ingredientSourceId)!;
      const productId = productIds.get(productKey(link.supplier, link.sku))!;
      const old = oldLinks.get(`${ingredientId}:${productId}`);
      return {
        ingredient_id: ingredientId,
        product_id: productId,
        mapping_status:
          old?.source_data.itradeReview && old.mapping_status === "accepted"
            ? old.mapping_status
            : link.mappingStatus,
        source_data: provenance(inspected, [link], old?.source_data),
      };
    });
    const productChanges = products.filter((row) => {
      const old = oldProducts.get(productKey(row.supplier, row.sku));
      return (
        !old ||
        old.name !== row.name ||
        old.pack !== row.pack ||
        canonicalJson(old.source_data) !== canonicalJson(row.source_data)
      );
    });
    const linkChanges = links.filter((row) => {
      const old = oldLinks.get(`${row.ingredient_id}:${row.product_id}`);
      return (
        !old ||
        old.mapping_status !== row.mapping_status ||
        canonicalJson(old.source_data) !== canonicalJson(row.source_data)
      );
    });
    if (productChanges.length > 0) await writeProducts(client, productChanges);
    if (linkChanges.length > 0) await writeLinks(client, linkChanges);
    await client.query("COMMIT");
    return {
      ...summary,
      status:
        productChanges.length + linkChanges.length > 0
          ? "loaded"
          : "already_loaded",
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function writeProducts(
  client: Pick<PoolClient, "query">,
  rows: Omit<ProductRow, "brand_key">[],
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += 400) {
    const batch = rows.slice(offset, offset + 400);
    const result = await client.query(
      `INSERT INTO recipe_catalog.products AS existing (id, brand_key, supplier, sku, name, pack, source_data)
       SELECT id, 'mooyah', supplier, sku, name, pack, source_data
       FROM jsonb_to_recordset($1::jsonb) AS incoming(id uuid, supplier text, sku text, name text, pack text, source_data jsonb)
       ON CONFLICT (brand_key, supplier, sku) DO UPDATE SET name = EXCLUDED.name, pack = EXCLUDED.pack,
         source_data = EXCLUDED.source_data, updated_at = now()
       WHERE existing.id = EXCLUDED.id`,
      [JSON.stringify(batch)],
    );
    if (result.rowCount !== batch.length)
      throw new Error("Product write count mismatch");
  }
}

async function writeLinks(
  client: Pick<PoolClient, "query">,
  rows: LinkRow[],
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += 400) {
    const batch = rows.slice(offset, offset + 400);
    const result = await client.query(
      `INSERT INTO recipe_catalog.ingredient_products (brand_key, ingredient_id, product_id, mapping_status, source_data)
       SELECT 'mooyah', ingredient_id, product_id, mapping_status, source_data
       FROM jsonb_to_recordset($1::jsonb) AS incoming(ingredient_id uuid, product_id uuid, mapping_status text, source_data jsonb)
       ON CONFLICT (brand_key, ingredient_id, product_id) DO UPDATE SET mapping_status = EXCLUDED.mapping_status,
         source_data = EXCLUDED.source_data, updated_at = now()`,
      [JSON.stringify(batch)],
    );
    if (result.rowCount !== batch.length)
      throw new Error("Ingredient/product link write count mismatch");
  }
}
