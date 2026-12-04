import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { PoolClient } from "pg";

import type {
  CatalogComponent,
  CatalogRecipe,
  CatalogSnapshot,
  SourceData,
} from "./importTypes";

const runFile = promisify(execFile);
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export function sourceNumeric(value: string): string {
  if (!numeric.test(value) || !Number.isFinite(Number(value))) {
    throw new Error("Source quantity must be a finite numeric literal");
  }
  return value;
}

type Workbook = {
  sheets: {
    name: string;
    rows: { row: number; cells: Record<string, string> }[];
  }[];
};

type WorkbookRow = Record<string, string> & {
  _source_row: string;
  _source_file: string;
  _source_sheet: string;
};

async function readWorkbook(filePath: string): Promise<{
  rows: WorkbookRow[];
  sourceFile: SourceData;
}> {
  const filename = path.basename(filePath);
  const bytes = await readFile(filePath);
  const { stdout } = await runFile(
    "python3",
    [path.join(__dirname, "read_workbook.py"), path.resolve(filePath)],
    { maxBuffer: 32 * 1024 * 1024 },
  );
  const workbook = JSON.parse(stdout) as Workbook;
  if (workbook.sheets.length !== 1) {
    throw new Error(`${filename}: expected one definition sheet`);
  }
  const sheet = workbook.sheets[0]!;
  const [header, ...records] = sheet.rows;
  if (!header || records.length === 0) {
    throw new Error(`${filename}: empty definition sheet`);
  }
  const names = Object.values(header.cells);
  if (new Set(names).size !== names.length) {
    throw new Error(`${filename}: duplicate column headers`);
  }
  return {
    rows: records.map((record) => ({
      ...Object.fromEntries(
        Object.entries(header.cells).map(([column, name]) => [
          name,
          record.cells[column] ?? "",
        ]),
      ),
      _source_row: String(record.row),
      _source_file: filename,
      _source_sheet: sheet.name,
    })),
    sourceFile: {
      filename,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sheet: sheet.name,
      rowCount: records.length,
    },
  };
}

function required(row: WorkbookRow, name: string): string {
  const value = row[name];
  if (!value?.trim()) {
    throw new Error(`${row._source_file}:${row._source_row}: missing ${name}`);
  }
  return value;
}

export async function readMooyahCatalog(
  recipesFile: string,
  ingredientsFile: string,
): Promise<CatalogSnapshot> {
  const [recipeSheet, ingredientSheet] = await Promise.all([
    readWorkbook(recipesFile),
    readWorkbook(ingredientsFile),
  ]);
  const recipes = new Map<string, CatalogRecipe>();
  const ordinals = new Map<string, number>();
  const components: CatalogComponent[] = [];
  for (const row of recipeSheet.rows) {
    const externalId = required(row, "Master ID");
    const sourceKind = required(row, "Master Item Type");
    if (sourceKind !== "MENUITEM" && sourceKind !== "PREP") {
      throw new Error(`Unknown Mooyah recipe type ${sourceKind}`);
    }
    const kind = sourceKind === "MENUITEM" ? "menu" : "prep";
    const name = required(row, "Master Item Name");
    const previous = recipes.get(externalId);
    if (previous && (previous.kind !== kind || previous.name !== name)) {
      throw new Error(`Conflicting Mooyah recipe ID ${externalId}`);
    }
    if (!previous) {
      recipes.set(externalId, {
        externalId,
        kind,
        name,
        category: null,
        description: null,
        sourceData: {
          sourceId: externalId,
          sourceKind,
          filename: row._source_file,
          sheet: row._source_sheet,
          sourceRows: [],
        },
      });
    }
    (recipes.get(externalId)!.sourceData.sourceRows as string[]).push(
      row._source_row,
    );
    const childType = required(row, "Item Type");
    if (!["INGR", "PREP", "MENUITEM"].includes(childType)) {
      throw new Error(`Unknown Mooyah component type ${childType}`);
    }
    const ordinal = (ordinals.get(externalId) ?? 0) + 1;
    ordinals.set(externalId, ordinal);
    const quantity = required(row, "Quantity");
    const targetExternalId = required(row, "Child ID");
    components.push({
      // Workbook row is a source identity, not a guessed product or serving ID.
      externalId: `row:${row._source_row}`,
      recipeExternalId: externalId,
      position: ordinal,
      sourceOrdinal: ordinal,
      targetKind: childType === "INGR" ? "ingredient" : "recipe",
      targetExternalId,
      quantity: sourceNumeric(quantity),
      quantityRaw: quantity,
      unitRaw: required(row, "Recipe Unit"),
      sourceData: row,
    });
  }
  const ingredients = ingredientSheet.rows.map((row) => ({
    externalId: required(row, "Item ID"),
    name: required(row, "Name"),
    category: row.Category || null,
    baseUnit: row["Unit Type"] || null,
    sourceData: row,
  }));
  // Preserve both prep and menu sub-recipes, rejecting colliding source IDs.
  for (const component of components) {
    if (
      component.targetKind === "recipe" &&
      recipes.get(component.targetExternalId)?.kind !==
        (component.sourceData["Item Type"] === "PREP" ? "prep" : "menu")
    ) {
      throw new Error(
        `Missing sub-recipe definition ${component.targetExternalId}`,
      );
    }
  }
  return {
    brandKey: "mooyah",
    sourceSystem: "mooyah_workbook",
    sourceFiles: [recipeSheet.sourceFile, ingredientSheet.sourceFile],
    recipes: [...recipes.values()],
    ingredients,
    components,
    metadata: {
      definitionOnly: true,
      sourceRecipeRows: recipeSheet.rows,
      sourceIngredientRows: ingredientSheet.rows,
      quantityPolicy:
        "Original XML quantities and units; no costing conversions",
    },
  };
}

function text(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

/** Read from a single REPEATABLE READ transaction owned by the caller. */
export async function readDunnCatalog(
  client: Pick<PoolClient, "query">,
): Promise<CatalogSnapshot> {
  const imports = await client.query(
    "SELECT * FROM reciprofity.import_runs WHERE brand_key = 'dunn_brothers' AND status = 'active'",
  );
  if (imports.rows.length !== 1) {
    throw new Error(
      "Dunn requires exactly one active Reciprofity source import",
    );
  }
  const recipes = await client.query(
    "SELECT * FROM reciprofity.recipes WHERE brand_key = 'dunn_brothers' AND retired_at IS NULL ORDER BY recipe_id",
  );
  const ingredients = await client.query(
    "SELECT * FROM reciprofity.ingredients WHERE brand_key = 'dunn_brothers' AND retired_at IS NULL ORDER BY ingredient_id",
  );
  const components = await client.query(
    `SELECT component.* FROM reciprofity.recipe_components component
     JOIN reciprofity.recipes owner ON owner.brand_key = component.brand_key AND owner.recipe_id = component.recipe_id
     WHERE component.brand_key = 'dunn_brothers' AND owner.retired_at IS NULL
     ORDER BY component.recipe_id, component.position, component.source_ordinal`,
  );
  const run = imports.rows[0]!;
  return {
    brandKey: "dunn_brothers",
    sourceSystem: "reciprofity",
    sourceFiles: [
      {
        table: "reciprofity.import_runs",
        sourceSnapshotId: run.source_snapshot_id,
        catalogSha256: run.catalog_sha256,
        manifestSha256: run.manifest_sha256,
      },
    ],
    recipes: recipes.rows.map((row) => {
      const sourceType = text(row.recipe_type)?.trim().toLowerCase();
      return {
        externalId: String(row.recipe_id),
        kind:
          sourceType === "prep" || sourceType === "prep recipe"
            ? "prep"
            : sourceType === "menuitem" || sourceType === "menu recipe"
              ? "menu"
              : "recipe",
        name: String(row.name),
        category: text(row.category),
        description: text(row.description),
        sourceData: row,
      };
    }),
    ingredients: ingredients.rows.map((row) => ({
      externalId: String(row.ingredient_id),
      name: String(row.name),
      category: text(row.category),
      baseUnit: text(row.unit_cost_unit),
      sourceData: row,
    })),
    components: components.rows.map((row) => {
      if (
        row.component_type !== "ingredient" &&
        row.component_type !== "recipe"
      ) {
        throw new Error("Unsupported Reciprofity component type");
      }
      return {
        externalId: String(row.component_row_id),
        recipeExternalId: String(row.recipe_id),
        position: Math.max(1, Number(row.position)),
        sourceOrdinal: Number(row.source_ordinal),
        targetKind: row.component_type,
        targetExternalId: String(
          row.component_type === "ingredient"
            ? row.component_ingredient_id
            : row.component_recipe_id,
        ),
        // amount_raw is combined source text, not a reliable numeric field.
        quantity: null,
        quantityRaw: text(row.amount_raw),
        unitRaw: null,
        sourceData: row,
      };
    }),
    metadata: { definitionOnly: true, sourceImport: run },
  };
}
