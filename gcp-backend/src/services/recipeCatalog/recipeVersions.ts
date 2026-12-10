import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "../../config/db";
import { loadRecipePriceContext } from "../../repositories/recipeCatalogCostHistory.repo";
import { collectRecipeFlags } from "./costing/recipeFlags";
import {
  prepFormulationKey,
  resolvedBatchYield,
} from "./costing/prepYieldTimeline";
import type { PurchasePortion } from "./costing/recipeCostHistory";
import { workbookUnitInterpretation } from "./recipeUnitConversions";
import { acceptedBagQuantity } from "./rules/recipes/acceptedRecipeAssumptions";
import { workbookPrepYieldUnit } from "./rules/recipes/prepMeasurementUnit";
import { catalogId } from "./imports/importCatalog";
import { affectedRecipes } from "./recipeDependencyGraph";
import {
  portionReviewUnits,
  recipePortionChoices,
  type MeasuredPortionUnit,
} from "./recipePortions";

const brand = "mooyah";

type Query = Pick<PoolClient, "query">;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export type RecipeLine = {
  sourceComponentId: string | null;
  ingredientId: string | null;
  subRecipeId: string | null;
  quantity: number | null;
  unit: string | null;
  targetName?: string;
  bagWeightOz?: number;
  portionConfirmationRevision?: string;
  purchasePortion?: PurchasePortion;
};
export type RecipeDefinition = {
  name: string;
  kind: "menu" | "prep" | "recipe";
  batchYieldOz: number | null;
  alternativeIngredientId?: string | null;
  batchYieldFlOz?: number | null;
  lines: RecipeLine[];
};
export type RecipeInput = {
  recipeId?: string | null;
  duplicateFromRecipeId?: string | null;
  effectiveDate: string;
  definition: RecipeDefinition;
};
export type SaveRecipeInput = RecipeInput & {
  expectedRevision: string | null;
  acknowledgedImpactIds: string[];
  confirmPortionPosition?: number;
  confirmPurchasePortion?: PurchasePortion & { position: number };
  requestId?: string | null;
  actorId: number;
};

export class RecipeVersionError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
function invalid(message: string): never {
  throw new RecipeVersionError(400, message);
}
function conflict(message: string): never {
  throw new RecipeVersionError(409, message);
}
function id(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !uuid.test(value))
    invalid("Invalid catalog identifier.");
  return value.toLowerCase();
}
function numeric(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isFinite(value))
    invalid("Enter a numeric amount.");
  return value;
}
export function parseRecipeDate(value: unknown): string {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value))
    invalid("Choose a valid effective date.");
  const parsed = new Date(value + "T12:00:00Z");
  if (isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
    invalid("Choose a valid effective date.");
  return value;
}
export function parseRecipeDefinition(value: unknown): RecipeDefinition {
  if (!value || typeof value !== "object")
    invalid("A recipe definition is required.");
  const raw = value as Record<string, unknown>;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name || name.length > 300)
    invalid("Enter a recipe name of up to 300 characters.");
  if (raw.kind !== "menu" && raw.kind !== "prep" && raw.kind !== "recipe")
    invalid("Choose a recipe type.");
  const alternative = id(raw.alternativeIngredientId);
  if (alternative && raw.kind !== "prep")
    invalid("Only prep recipes can use a purchased alternative.");
  const batchYieldOz = numeric(raw.batchYieldOz);
  const batchYieldFlOz = numeric(raw.batchYieldFlOz);
  if (
    batchYieldFlOz !== null &&
    (batchYieldFlOz <= 0 || raw.kind !== "prep" || batchYieldOz !== null)
  )
    invalid(
      "Enter one positive finished batch yield in weight or fluid ounces.",
    );
  if (batchYieldOz !== null && (batchYieldOz <= 0 || raw.kind !== "prep"))
    invalid(
      "Finished batch weight must be positive and belongs to a prep recipe.",
    );
  if (!Array.isArray(raw.lines) || !raw.lines.length || raw.lines.length > 500)
    invalid("Include between 1 and 500 recipe lines.");
  const seen = new Set<string>();
  const lines = raw.lines.map((line: unknown): RecipeLine => {
    if (!line || typeof line !== "object") invalid("Invalid recipe line.");
    const row = line as Record<string, unknown>;
    const ingredientId = id(row.ingredientId),
      subRecipeId = id(row.subRecipeId);
    if (Boolean(ingredientId) === Boolean(subRecipeId))
      invalid("Choose one ingredient or prep per line.");
    const sourceComponentId = id(row.sourceComponentId);
    if (sourceComponentId && seen.has(sourceComponentId))
      invalid("A source line was repeated.");
    if (sourceComponentId) seen.add(sourceComponentId);
    const unit = row.unit == null ? null : row.unit;
    if (unit !== null && (typeof unit !== "string" || unit.length > 100))
      invalid("Invalid recipe unit.");
    return {
      sourceComponentId,
      ingredientId,
      subRecipeId,
      quantity: numeric(row.quantity),
      unit,
    };
  });
  return {
    name,
    kind: raw.kind,
    batchYieldOz,
    lines,
    ...(raw.alternativeIngredientId !== undefined
      ? { alternativeIngredientId: alternative }
      : {}),
    ...(raw.batchYieldFlOz !== undefined ? { batchYieldFlOz } : {}),
  };
}

type Snapshot = {
  id: string;
  sequence: string;
  effectiveDate: string | null;
  recordedAt: string;
  actorEmail: string | null;
  replaced: string | null;
  definition: RecipeDefinition;
};
type Loaded = {
  recipeId: string;
  revision: string;
  definition: RecipeDefinition;
  versionId: string | null;
  firstEffectiveDate: string | null;
  versions: Snapshot[];
  workbookDefinition?: RecipeDefinition;
};
const jsonLine = (alias: string, source: string, unit: string) =>
  `jsonb_build_object('sourceComponentId', ${alias}.${source}, 'ingredientId', ${alias}.ingredient_id,
     'subRecipeId', ${alias}.sub_recipe_id, 'quantity', ${alias}.quantity, 'unit', ${alias}.${unit},
     'targetName', COALESCE(i.name, child.name))`;
const targets = (alias: string) =>
  `LEFT JOIN recipe_catalog.ingredients i ON i.brand_key = ${alias}.brand_key AND i.id = ${alias}.ingredient_id
   LEFT JOIN recipe_catalog.recipes child ON child.brand_key = ${alias}.brand_key AND child.id = ${alias}.sub_recipe_id`;

async function loadRecipe(
  db: Query,
  recipeId: string,
  date: string,
): Promise<Loaded | null> {
  const rows = await db.query<Snapshot>(
    `SELECT v.id, v.sequence, CASE WHEN v.is_baseline THEN NULL ELSE v.effective_date::text END AS "effectiveDate",
      to_char(v.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "recordedAt",
      u.email AS "actorEmail", v.replaced_version_id AS replaced, jsonb_build_object(
        'name',v.name,'kind',v.kind,'batchYieldOz',v.batch_yield_oz,'batchYieldFlOz',v.batch_yield_fl_oz,'alternativeIngredientId',v.alternative_ingredient_id,'lines',
        COALESCE((SELECT jsonb_agg(${jsonLine("l", "source_component_id", "unit")} ||
          jsonb_strip_nulls(jsonb_build_object('portionConfirmationRevision', l.portion_confirmed_version_id,
            'purchasePortion', CASE WHEN l.purchase_ingredient_id IS NOT NULL THEN jsonb_build_object(
              'ingredientId',l.purchase_ingredient_id,'unit',l.purchase_unit,'quantity',l.purchase_quantity) END)) ORDER BY l.position)
          FROM recipe_catalog.recipe_version_lines l ${targets("l")} WHERE l.version_id=v.id),'[]'::jsonb)
      ) AS definition
     FROM recipe_catalog.recipe_versions v LEFT JOIN public.users u ON u.id=v.recorded_by
     WHERE v.brand_key=$1 AND v.recipe_id=$2 ORDER BY v.sequence DESC`,
    [brand, recipeId],
  );
  const versions = rows.rows;
  if (versions.length) {
    // Rows are already newest first for ties on effective date.
    const timeline = [...versions].sort((a, b) =>
      (b.effectiveDate ?? "").localeCompare(a.effectiveDate ?? ""),
    );
    const firstEffectiveDate = timeline[timeline.length - 1].effectiveDate;
    const effective = timeline.find((v) => (v.effectiveDate ?? "") <= date);
    // For a future-only, app-created recipe the editor can still open its first scheduled revision.
    const source =
      effective ??
      timeline.find((v) => v.effectiveDate === firstEffectiveDate)!;
    const definition = source.definition;
    return {
      recipeId,
      revision: versions[0].id,
      definition:
        definition.kind === "prep"
          ? {
              ...definition,
              ...resolvedBatchYield(
                timeline,
                source,
                (v) => v.effectiveDate,
                (v) => v.definition,
                (v) =>
                  prepFormulationKey(v.definition.kind, v.definition.lines),
                (v) => Number(v.sequence),
              ),
            }
          : definition,
      versionId: effective?.id ?? null,
      firstEffectiveDate,
      versions,
    };
  }
  const {
    rows: [row],
  } = await db.query<{ revision: string; definition: RecipeDefinition }>(
    `SELECT r.source_import_id::text AS revision, jsonb_build_object('name',r.name,'kind',r.kind,'batchYieldOz',null,'lines',
       COALESCE((SELECT jsonb_agg(${jsonLine("l", "id", "unit_raw")} ORDER BY l.position,l.source_ordinal,l.id)
        FROM recipe_catalog.recipe_components l ${targets("l")} WHERE l.brand_key=r.brand_key
        AND l.recipe_id=r.id AND l.retired_at IS NULL),'[]'::jsonb)) AS definition
     FROM recipe_catalog.recipes r JOIN recipe_catalog.imports imp ON imp.id=r.source_import_id AND imp.status='active'
     WHERE r.id=$2 AND r.brand_key=$1 AND imp.source_system <> 'dashboard_editor'`,
    [brand, recipeId],
  );
  return row
    ? {
        recipeId,
        ...row,
        versionId: null,
        firstEffectiveDate: null,
        versions: [],
      }
    : null;
}

type ImportedAmount = {
  sourceComponentId: string;
  quantity: number | null;
  unit: string | null;
  bagWeightOz?: number;
};

async function editorWorkbookAmounts(db: Query, recipe: Loaded) {
  const { definition } = recipe;
  // Match the workbook target as well as its row ID. A later import can reuse
  // a spreadsheet row for another ingredient or retire a still-referenced row.
  const { rows: workbook } = await db.query<
    ImportedAmount & {
      matched: boolean;
      active: boolean;
      prepSourceId: string | null;
      ingredientSourceId: string | null;
    }
  >(
    `SELECT c.id AS "sourceComponentId", c.quantity::float8 AS quantity, c.unit_raw AS unit,
       line."sourceComponentId" IS NOT NULL AS matched, c.retired_at IS NULL AS active,
       c.source_data->>'Master ID' AS "prepSourceId",
       CASE WHEN c.ingredient_id IS NOT NULL THEN c.source_data->>'Child ID' END AS "ingredientSourceId"
     FROM recipe_catalog.recipe_components c JOIN recipe_catalog.imports imp
       ON imp.id=c.source_import_id AND imp.source_system='mooyah_workbook'
     LEFT JOIN jsonb_to_recordset($3::jsonb) AS line("sourceComponentId" uuid,"ingredientId" uuid,"subRecipeId" uuid)
       ON c.id=line."sourceComponentId" AND c.ingredient_id IS NOT DISTINCT FROM line."ingredientId"
       AND c.sub_recipe_id IS NOT DISTINCT FROM line."subRecipeId"
     WHERE c.brand_key=$1 AND c.recipe_id=$2 ORDER BY c.position,c.source_ordinal,c.id`,
    [brand, recipe.recipeId, JSON.stringify(definition.lines)],
  );
  const rows = workbook.filter((row) => row.matched);
  const activeWorkbook = workbook.filter((row) => row.active);
  const rule = acceptedBagQuantity(
    activeWorkbook[0]?.prepSourceId ?? null,
    definition.kind,
    activeWorkbook,
  );
  const bag = rows.find(
    (row) => rule && row.active && row.ingredientSourceId === rule.ingredientId,
  );
  const importedAmounts: ImportedAmount[] = rows.map(
    ({ sourceComponentId, quantity, unit }) => ({
      sourceComponentId,
      quantity,
      unit,
      ...(bag?.sourceComponentId === sourceComponentId &&
        rule && { bagWeightOz: rule.bagWeightOz }),
    }),
  );
  if (!rule || !bag) return { definition, importedAmounts };
  const active = new Map(
    definition.lines.map((line) => [line.sourceComponentId, line]),
  );
  const unchanged =
    activeWorkbook.length === definition.lines.length &&
    activeWorkbook.every((row) => {
      const line = active.get(row.sourceComponentId);
      return line && line.quantity === row.quantity && line.unit === row.unit;
    });
  const lines = definition.lines.map((line) => {
    if (
      line.sourceComponentId !== bag.sourceComponentId ||
      line.unit !== rule.sourceRecipeUnit
    )
      return line;
    const useWorkbookCount =
      unchanged && !line.portionConfirmationRevision && !line.purchasePortion;
    return {
      ...line,
      bagWeightOz: rule.bagWeightOz,
      quantity: useWorkbookCount
        ? Number(rule.inferredQuantity)
        : line.quantity,
    };
  });
  return { definition: { ...definition, lines }, importedAmounts };
}

export async function getRecipeEditor(recipeId: string, asOfDate: string) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const date = parseRecipeDate(asOfDate);
    const recipe = await loadRecipe(db, id(recipeId)!, date);
    if (!recipe) {
      await db.query("COMMIT");
      return null;
    }
    const { definition, importedAmounts } = await editorWorkbookAmounts(
      db,
      recipe,
    );
    const impact = await affectedRecipes(db, recipeId, date);
    const snapshots = new Map(recipe.versions.map((v) => [v.id, v.definition]));
    const history = recipe.versions
      .filter((v) => v.effectiveDate !== null)
      .map((v) => ({
        versionId: v.id,
        effectiveDate: v.effectiveDate!,
        recordedAt: v.recordedAt,
        actorEmail: v.actorEmail,
        definition: v.definition,
        previousDefinition: v.replaced
          ? (snapshots.get(v.replaced) ?? null)
          : null,
      }));
    await db.query("COMMIT");
    return {
      recipeId,
      definition,
      importedAmounts,
      revision: recipe.revision,
      firstEffectiveDate: recipe.firstEffectiveDate,
      impact,
      history,
    };
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}

export async function listRecipeChoices(asOfDate: string) {
  return recipePortionChoices(pool, brand, parseRecipeDate(asOfDate));
}

export function verifyRecipeLines(
  definition: RecipeDefinition,
  source: RecipeDefinition | null,
  ingredients: ReadonlyMap<string, "ea" | "fl oz" | null>,
  preps: ReadonlyMap<string, "fl oz" | null>,
  confirmPortionPosition?: number,
  weightYieldPreps: ReadonlySet<string> = new Set(),
  confirmedUnits?: readonly MeasuredPortionUnit[],
) {
  if (
    confirmPortionPosition !== undefined &&
    (!Number.isInteger(confirmPortionPosition) ||
      confirmPortionPosition < 1 ||
      confirmPortionPosition > definition.lines.length)
  )
    invalid("Choose an existing recipe portion to confirm.");
  const remaining = [...(source?.lines ?? [])];
  for (const [indexInRecipe, line] of definition.lines.entries()) {
    const confirming = indexInRecipe + 1 === confirmPortionPosition;
    if (confirming) {
      const selected = source?.lines[indexInRecipe];
      if (
        !selected ||
        selected.sourceComponentId !== line.sourceComponentId ||
        selected.ingredientId !== line.ingredientId ||
        selected.subRecipeId !== line.subRecipeId
      )
        invalid(
          "Reload the recipe and select its original portion to confirm.",
        );
      if (
        line.ingredientId
          ? !ingredients.has(line.ingredientId)
          : !preps.has(line.subRecipeId!)
      )
        invalid(
          "This ingredient or prep is unavailable on the effective date.",
        );
    }
    // Editor-created lines have no workbook component ID. Match their exact
    // amount once so a newly added line cannot inherit a historical unit.
    const index = remaining.findIndex(
      (old) =>
        old.sourceComponentId === line.sourceComponentId &&
        old.ingredientId === line.ingredientId &&
        old.subRecipeId === line.subRecipeId &&
        (line.sourceComponentId !== null ||
          (old.quantity === line.quantity && old.unit === line.unit)),
    );
    const old = index < 0 ? undefined : remaining.splice(index, 1)[0];
    if (line.sourceComponentId && !old)
      invalid("Choose the replacement as a new ingredient or prep line.");
    if (
      !confirming &&
      old &&
      old.quantity === line.quantity &&
      old.unit === line.unit
    )
      continue;
    const positive =
      line.quantity !== null &&
      Number.isFinite(line.quantity) &&
      line.quantity > 0;
    const portionUnit = line.ingredientId
      ? ingredients.get(line.ingredientId)
      : preps.get(line.subRecipeId!);
    if (confirming) {
      const allowed =
        confirmedUnits ??
        portionReviewUnits(
          portionUnit,
          null,
          !!line.subRecipeId && weightYieldPreps.has(line.subRecipeId),
        );
      if (!positive || !allowed.some((u) => u === line.unit))
        invalid(
          `Enter a positive measured portion in ${allowed.join(" or ")}.`,
        );
      continue;
    }
    if (old?.bagWeightOz && line.unit === "ea" && positive) continue;
    if (portionUnit === "ea") {
      if (!positive || line.unit !== "ea")
        invalid("Enter a positive count (ea) for this ingredient.");
      continue;
    }
    if (portionUnit === "fl oz") {
      if (!positive || line.unit !== "fl oz")
        invalid("Enter a positive volume in US fl oz for this portion.");
      continue;
    }
    const previous = old ?? source?.lines[indexInRecipe];
    if (
      positive &&
      line.unit === "fl oz" &&
      previous?.unit === "fl oz" &&
      previous.sourceComponentId === line.sourceComponentId &&
      previous.ingredientId === line.ingredientId &&
      previous.subRecipeId === line.subRecipeId &&
      !(line.subRecipeId && weightYieldPreps.has(line.subRecipeId))
    )
      continue;
    if (!positive || (line.unit !== "lb" && line.unit !== "oz"))
      invalid(
        "Enter a positive weight in oz or lb for each added or changed line.",
      );
  }
}

async function validateTargets(
  db: Query,
  input: RecipeInput,
  source: Loaded | null,
  confirmPortionPosition?: number,
  groupFlagUnits?: MeasuredPortionUnit[],
) {
  const def = input.definition;
  if (
    input.recipeId &&
    source?.definition.alternativeIngredientId &&
    def.alternativeIngredientId === undefined
  )
    conflict("Reload the recipe editor to review the purchased alternative.");
  if (input.recipeId && source && def.kind !== source.definition.kind)
    invalid("An existing recipe's type cannot change.");
  if (!source && def.kind === "recipe")
    invalid("Choose menu item or prep for a new recipe.");
  if (
    source?.definition.batchYieldFlOz != null &&
    def.batchYieldFlOz === undefined &&
    def.kind === "prep"
  )
    conflict("Reload the recipe editor to review the finished batch volume.");
  const checkWeightYield =
    source &&
    def.batchYieldOz != null &&
    (!input.recipeId ||
      !source.versionId ||
      def.batchYieldOz !== source.definition.batchYieldOz);
  const ingredientIds = [
    ...new Set(
      def.lines.flatMap((l) => (l.ingredientId ? [l.ingredientId] : [])),
    ),
  ];
  const childIds = [
    ...new Set(
      def.lines.flatMap((l) => (l.subRecipeId ? [l.subRecipeId] : [])),
    ),
  ];
  const available = await recipePortionChoices(db, brand, input.effectiveDate, {
    ingredients: def.alternativeIngredientId
      ? [...ingredientIds, def.alternativeIngredientId]
      : ingredientIds,
    preps: checkWeightYield ? [...childIds, source.recipeId] : childIds,
  });
  if (
    def.alternativeIngredientId &&
    !available.ingredients.some((i) => i.id === def.alternativeIngredientId)
  )
    invalid("Choose an ingredient from the active catalog.");
  if (checkWeightYield) {
    const prep = available.preps.find(
      (choice) => choice.id === source.recipeId,
    );
    let yieldUnit = prep?.yieldUnit;
    // A future-only copy or a copy made into a menu item has no prep choice
    // on this date, but still carries its original workbook identity.
    if (!prep) {
      const {
        rows: [origin],
      } = await db.query<{ external_id: string }>(
        `SELECT m.external_id FROM recipe_catalog.recipes r
         JOIN recipe_catalog.source_mappings m ON m.brand_key=r.brand_key
           AND m.entity_kind='recipe' AND m.source_system='mooyah_workbook'
           AND m.recipe_id::text=COALESCE(r.source_data->>'sourceRecipeId',r.id::text)
         WHERE r.id=$1 AND r.brand_key=$2`,
        [source.recipeId, brand],
      );
      yieldUnit =
        workbookPrepYieldUnit(brand, origin?.external_id) ?? undefined;
    }
    if (yieldUnit === "fl oz")
      invalid("Enter the finished batch volume in US fl oz.");
  }
  const ingredients = new Map(
    available.ingredients.map(({ id, portionUnit }) => [id, portionUnit]),
  );
  const preps = new Map(
    available.preps.map(({ id, portionUnit }) => [id, portionUnit]),
  );
  let confirmedUnits = groupFlagUnits;
  const position = confirmPortionPosition;
  const selected =
    position === undefined ? null : source?.definition.lines[position - 1];
  if (position !== undefined && selected && input.recipeId && !confirmedUnits) {
    const context = await loadRecipePriceContext(
      brand,
      input.recipeId,
      undefined,
      undefined,
      { kind: "measurements", date: input.effectiveDate },
      db,
    );
    const component = context?.rows.find((r) => r.id === input.recipeId)
      ?.components[position - 1];
    if (
      context &&
      component &&
      component.ingredientId === selected.ingredientId &&
      component.childId === selected.subRecipeId
    ) {
      const flags = collectRecipeFlags(
        brand,
        input.effectiveDate,
        context.savedRows,
        context.rows,
        available,
        context.purchases,
        context.measurements,
        context.priceSource,
      );
      const flagId = `portion:${input.recipeId}:${component.id}`;
      const flag =
        flags.find((f) => f.id === flagId) ??
        flags.find((f) =>
          f.portionGroup?.members.some((m) => m.flagId === flagId),
        );
      confirmedUnits = flag?.allowedUnits;
      if (
        !confirmedUnits &&
        component.sharedConversion?.reviewedMembers?.[flagId]?.rule
      ) {
        confirmedUnits = [component.sharedConversion.purchaseUnit];
      }
      if (!confirmedUnits && component.workbookUnitConfirmed) {
        const confirmed = workbookUnitInterpretation(component);
        if (confirmed) confirmedUnits = [confirmed.unit];
        else if (
          component.sourceUnit === "oz" &&
          (component.unit === "oz" || component.unit === "fl oz")
        )
          confirmedUnits = [component.unit];
      }
    }
  }
  verifyRecipeLines(
    def,
    source?.definition ?? null,
    ingredients,
    preps,
    confirmPortionPosition,
    new Set(
      available.preps.filter((p) => p.batchWeightOz != null).map((p) => p.id),
    ),
    confirmedUnits,
  );
  const missing = childIds.filter((childId) => !preps.has(childId));
  const retiredChildren = new Set(
    missing.length
      ? (
          await db.query<{ id: string }>(
            `SELECT r.id FROM recipe_catalog.recipes r JOIN recipe_catalog.imports i ON i.id=r.source_import_id
       WHERE r.brand_key=$1 AND r.id=ANY($2::uuid[]) AND i.status='superseded'`,
            [brand, missing],
          )
        ).rows.map(({ id }) => id)
      : [],
  );
  const inherited = [...(source?.definition.lines ?? [])];
  for (const line of def.lines) {
    if (
      (line.ingredientId && ingredients.has(line.ingredientId)) ||
      (line.subRecipeId && preps.has(line.subRecipeId))
    )
      continue;
    // Preserve an existing source MENUITEM child and historical inputs subsequently
    // retired from the workbook. They cannot be added as new editor choices.
    const inheritedIndex = inherited.findIndex(
      (old) =>
        old.sourceComponentId === line.sourceComponentId &&
        old.ingredientId === line.ingredientId &&
        old.subRecipeId === line.subRecipeId &&
        old.quantity === line.quantity &&
        old.unit === line.unit,
    );
    if (
      inheritedIndex < 0 ||
      (!input.recipeId &&
        (line.ingredientId || retiredChildren.has(line.subRecipeId!)))
    ) {
      invalid(
        line.ingredientId
          ? "Choose an existing MOOYAH ingredient."
          : "Choose a MOOYAH prep that exists on the effective date.",
      );
    }
    // Backdating a future recipe must not create a reference to a still-future prep.
    if (
      source?.firstEffectiveDate &&
      input.effectiveDate < source.firstEffectiveDate &&
      line.subRecipeId &&
      !retiredChildren.has(line.subRecipeId)
    )
      invalid("A nested recipe must exist on the effective date.");
    inherited.splice(inheritedIndex, 1);
  }
  const impact = input.recipeId
    ? await affectedRecipes(db, input.recipeId, input.effectiveDate)
    : [];
  if (
    childIds.some(
      (child) =>
        child === input.recipeId ||
        impact.some((parent) => parent.recipeId === child),
    )
  )
    invalid("A prep cannot contain itself through another recipe.");
  return impact;
}
async function findSource(db: Query, input: RecipeInput) {
  const sourceId = id(input.recipeId ?? input.duplicateFromRecipeId);
  if (!sourceId) return null;
  const source = await loadRecipe(db, sourceId, input.effectiveDate);
  if (!source) throw new RecipeVersionError(404, "Recipe not found.");
  if (
    source.definition.kind !== "prep" ||
    !source.definition.lines.some((line) => line.unit === "ea")
  )
    return source;
  const { definition } = await editorWorkbookAmounts(db, source);
  return { ...source, definition, workbookDefinition: source.definition };
}
export async function validateRecipeInput(input: RecipeInput) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const source = await findSource(db, input);
    await validateTargets(db, input, source);
    await db.query("COMMIT");
    const changed = editedBagCounts(input.definition, source);
    const inherited = matchingPriorLines(
      input.definition.lines,
      input.recipeId ? source?.definition.lines : undefined,
    );
    return inherited.map((previous, i) => {
      const line = input.definition.lines[i];
      return line.sourceComponentId && changed.has(line.sourceComponentId)
        ? { ...line, portionConfirmationRevision: source!.revision }
        : previous;
    });
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}

const editorImport = catalogId(brand, "dashboard_editor", "import");
async function createRecipe(db: Query, recipeId: string, input: RecipeInput) {
  // Existing readers and imported POS mappings share the recipe identity.
  // Authored rows have their own provenance, independent of the workbook import.
  await db.query(
    `INSERT INTO recipe_catalog.imports
    (id,brand_key,source_system,content_sha256,status,source_files,source_snapshot,counts,completed_at)
    VALUES ($1,$2,'dashboard_editor',$3,'active','[]','{}','{}',now()) ON CONFLICT (id) DO NOTHING`,
    [
      editorImport,
      brand,
      createHash("sha256")
        .update("dashboard360:mooyah:recipe-editor")
        .digest("hex"),
    ],
  );
  await db.query(
    `INSERT INTO recipe_catalog.recipes (id,brand_key,kind,name,source_import_id,source_data)
    VALUES ($1,$2,$3,$4,$5,jsonb_strip_nulls(jsonb_build_object('duplicatedFromRecipeId',$6::text,
      'sourceRecipeId',COALESCE((SELECT source_data->>'sourceRecipeId' FROM recipe_catalog.recipes WHERE id=$6::uuid),$6::text))))`,
    [
      recipeId,
      brand,
      input.definition.kind,
      input.definition.name,
      editorImport,
      input.duplicateFromRecipeId ?? null,
    ],
  );
  await db.query(
    `INSERT INTO recipe_catalog.source_mappings
    (id,brand_key,source_system,entity_kind,external_id,recipe_id,last_import_id,source_data)
    VALUES ($1,$2,'dashboard_editor','recipe',$3,$4,$5,'{}')`,
    [randomUUID(), brand, recipeId, recipeId, editorImport],
  );
}
// Workbook lines have a stable source identity. Authored lines only have a
// stable position within the definition, so never move their review to a different row.
function matchingPriorLines(lines: RecipeLine[], previous: RecipeLine[] = []) {
  const bySource = new Map(
    previous
      .filter((line) => line.sourceComponentId)
      .map((line) => [line.sourceComponentId, line]),
  );
  return lines.map((line, index) => {
    const old = line.sourceComponentId
      ? bySource.get(line.sourceComponentId)
      : previous[index];
    return old &&
      old.sourceComponentId === line.sourceComponentId &&
      old.ingredientId === line.ingredientId &&
      old.subRecipeId === line.subRecipeId &&
      old.quantity === line.quantity &&
      old.unit === line.unit
      ? old
      : undefined;
  });
}

async function writeSnapshot(
  db: Query,
  recipeId: string,
  def: RecipeDefinition,
  options: {
    date: string | null;
    actorId: number | null;
    replaced: string | null;
    requestId?: string | null;
    requestHash?: string | null;
    inheritedLines?: (RecipeLine | undefined)[];
    confirmPurchasePortion?: SaveRecipeInput["confirmPurchasePortion"];
    confirmPortionPosition?: number;
    changedBagCounts?: Set<string>;
  },
) {
  const versionId = randomUUID();
  await db.query(
    `INSERT INTO recipe_catalog.recipe_versions
    (id,recipe_id,brand_key,effective_date,recorded_by,is_baseline,name,kind,batch_yield_oz,replaced_version_id,request_id,request_hash,batch_yield_fl_oz,alternative_ingredient_id)
    VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      versionId,
      recipeId,
      brand,
      options.date ?? "-infinity",
      options.actorId,
      options.date === null,
      def.name,
      def.kind,
      def.batchYieldOz,
      options.replaced,
      options.requestId ?? null,
      options.requestHash ?? null,
      def.batchYieldFlOz ?? null,
      def.alternativeIngredientId ?? null,
    ],
  );
  const rows = def.lines.map((line, index) => ({
    id: randomUUID(),
    position: index + 1,
    source: line.sourceComponentId,
    ingredient: line.ingredientId,
    child: line.subRecipeId,
    quantity: line.quantity,
    unit: line.unit,
    confirmation:
      options.confirmPortionPosition === index + 1 ||
      (line.sourceComponentId != null &&
        options.changedBagCounts?.has(line.sourceComponentId))
        ? versionId
        : (options.inheritedLines?.[index]?.portionConfirmationRevision ??
          null),
    purchase:
      options.confirmPurchasePortion?.position === index + 1
        ? options.confirmPurchasePortion
        : options.confirmPortionPosition === index + 1
          ? null
          : options.inheritedLines?.[index]?.purchasePortion,
  }));
  await db.query(
    `INSERT INTO recipe_catalog.recipe_version_lines
    (id,brand_key,version_id,position,source_component_id,ingredient_id,sub_recipe_id,quantity,quantity_raw,unit,portion_confirmed_version_id,
     purchase_ingredient_id,purchase_quantity,purchase_unit)
    SELECT line.id,$1,$2,line.position,line.source,line.ingredient,line.child,line.quantity,
      CASE WHEN c.quantity IS NOT DISTINCT FROM line.quantity AND c.unit_raw IS NOT DISTINCT FROM line.unit
        THEN c.quantity_raw ELSE line.quantity::text END, line.unit, line.confirmation,
      (line.purchase->>'ingredientId')::uuid,(line.purchase->>'quantity')::numeric,line.purchase->>'unit'
    FROM jsonb_to_recordset($3::jsonb) AS line(id uuid, position int, source uuid,ingredient uuid,child uuid,quantity numeric,unit text,confirmation uuid,purchase jsonb)
    LEFT JOIN recipe_catalog.recipe_components c ON c.brand_key=$1 AND c.id=line.source`,
    [brand, versionId, JSON.stringify(rows)],
  );
  return versionId;
}

// An intentional change to 2.75 bags must stay 2.75 even though the original
// workbook cell has that same number. Track explicit count edits like other measured portions.
function editedBagCounts(definition: RecipeDefinition, source: Loaded | null) {
  const previousCounts = new Map(
    source?.definition.lines
      .filter((line) => line.bagWeightOz)
      .map((line) => [line.sourceComponentId, line]),
  );
  return new Set(
    definition.lines.flatMap((line) => {
      const previous = previousCounts.get(line.sourceComponentId);
      return previous &&
        line.sourceComponentId &&
        line.ingredientId === previous.ingredientId &&
        line.unit === "ea" &&
        line.quantity !== previous.quantity
        ? [line.sourceComponentId]
        : [];
    }),
  );
}

async function persistRecipeDefinition(
  db: Query,
  input: SaveRecipeInput,
  source: Loaded | null,
  requestId: string | null,
  requestHash: string | null,
) {
  const recipeId = input.recipeId ?? randomUUID();
  let replaced = input.recipeId ? source!.versionId : null;
  if (!input.recipeId) {
    await createRecipe(db, recipeId, input);
  } else if (source && !source.versions.length) {
    replaced = await writeSnapshot(
      db,
      recipeId,
      source.workbookDefinition ?? source.definition,
      {
        date: null,
        actorId: null,
        replaced: null,
      },
    );
  }
  const changedBagCounts = editedBagCounts(input.definition, source);
  const revision = await writeSnapshot(db, recipeId, input.definition, {
    changedBagCounts,
    date: input.effectiveDate,
    actorId: input.actorId,
    replaced,
    requestId,
    requestHash,
    inheritedLines: matchingPriorLines(
      input.definition.lines,
      input.recipeId ? source?.definition.lines : undefined,
    ),
    confirmPortionPosition: input.confirmPortionPosition,
    confirmPurchasePortion: input.confirmPurchasePortion,
  });
  return { recipeId, revision };
}

// This is only used inside the transaction holding the workbook advisory lock.
// The serving and its scope have been re-derived from the same dated flag list.
export async function confirmMenuServingInTransaction(
  db: Query,
  member: {
    recipeId: string;
    expectedRevision: string;
    position: number;
    componentId: string;
    subRecipeId: string;
    allowedUnits: MeasuredPortionUnit[];
  },
  date: string,
  quantity: number,
  unit: string,
  actorId: number,
  requestId: string | null,
  requestHash: string | null,
) {
  const source = await loadRecipe(db, member.recipeId, date);
  const line = source?.definition.lines[member.position - 1];
  if (
    !source ||
    source.revision !== member.expectedRevision ||
    source.definition.kind !== "menu" ||
    !line ||
    line.sourceComponentId !== member.componentId ||
    line.subRecipeId !== member.subRecipeId ||
    line.ingredientId ||
    line.portionConfirmationRevision ||
    line.purchasePortion
  )
    conflict("A recipe portion changed. Refresh the flags before saving.");
  const input: SaveRecipeInput = {
    recipeId: member.recipeId,
    effectiveDate: date,
    actorId,
    expectedRevision: source.revision,
    acknowledgedImpactIds: [],
    confirmPortionPosition: member.position,
    definition: {
      ...source.definition,
      lines: source.definition.lines.map((current, i) =>
        i === member.position - 1 ? { ...current, quantity, unit } : current,
      ),
    },
  };
  const affected = await validateTargets(
    db,
    input,
    source,
    member.position,
    member.allowedUnits,
  );
  if (affected.length)
    conflict(
      "A selected recipe has dependent recipes. Review its portion individually.",
    );
  return persistRecipeDefinition(db, input, source, requestId, requestHash);
}

export async function saveRecipeVersion(input: SaveRecipeInput) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    // A different prep/parent edit can introduce a cycle even if this recipe's version is current.
    // Share the source importer's advisory lock, so its raw definition cannot change during save.
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `recipe_catalog:${brand}:mooyah_workbook`,
    ]);
    const requestId = id(input.requestId);
    const requestHash = requestId
      ? createHash("sha256")
          .update(
            JSON.stringify({
              recipeId: input.recipeId ?? null,
              duplicateFromRecipeId: input.duplicateFromRecipeId ?? null,
              date: input.effectiveDate,
              definition: input.definition,
              expectedRevision: input.expectedRevision,
              impact: [...new Set(input.acknowledgedImpactIds)].sort(),
              confirmPortionPosition: input.confirmPortionPosition,
              confirmPurchasePortion: input.confirmPurchasePortion,
            }),
          )
          .digest("hex")
      : null;
    if (requestId) {
      const {
        rows: [previous],
      } = await db.query<{ recipeId: string; revision: string; hash: string }>(
        `SELECT recipe_id AS "recipeId",id AS revision, request_hash AS hash FROM recipe_catalog.recipe_versions
        WHERE recorded_by=$1 AND request_id=$2`,
        [input.actorId, requestId],
      );
      if (previous) {
        if (previous.hash !== requestHash)
          conflict("Start a new save after changing the recipe.");
        await db.query("COMMIT");
        return { recipeId: previous.recipeId, revision: previous.revision };
      }
    }
    const source = await findSource(db, input);
    if (input.recipeId && input.expectedRevision !== source?.revision)
      conflict(
        "This recipe has changed. Reload the editor to review the latest definition.",
      );
    if (input.confirmPortionPosition !== undefined && !input.recipeId)
      invalid("Only an existing recipe portion can be confirmed.");
    const affected = await validateTargets(
      db,
      input,
      source,
      input.confirmPortionPosition,
    );
    if (input.confirmPurchasePortion) {
      const { position, ingredientId, unit, quantity } =
        input.confirmPurchasePortion;
      if (
        !input.recipeId ||
        !source ||
        input.confirmPortionPosition !== undefined ||
        !Number.isInteger(position) ||
        position < 1 ||
        position > source.definition.lines.length ||
        !Number.isFinite(quantity) ||
        quantity <= 0
      )
        invalid(
          "Choose an existing purchase-unit portion and a positive measured amount.",
        );
      const prior = matchingPriorLines(
        input.definition.lines,
        source.definition.lines,
      );
      if (
        (input.definition.alternativeIngredientId ?? null) !==
          (source.definition.alternativeIngredientId ?? null) ||
        prior.length !== source.definition.lines.length ||
        prior.some((line, i) => !line || line !== source.definition.lines[i]) ||
        input.definition.name !== source.definition.name ||
        input.definition.batchYieldOz !== source.definition.batchYieldOz ||
        (input.definition.batchYieldFlOz ?? null) !==
          (source.definition.batchYieldFlOz ?? null)
      )
        invalid("Reload the recipe before confirming its ingredient amount.");
      // The raw pack and the child prep have their own lifetimes. Re-run the
      // same flag across the catalog: another recipe can make this line part
      // of a shared measurement after an individual form was opened.
      const context = await loadRecipePriceContext(
        brand,
        undefined,
        undefined,
        undefined,
        { kind: "measurements", date: input.effectiveDate },
        db,
      );
      const choices = await recipePortionChoices(
        db,
        brand,
        input.effectiveDate,
      );
      const flags =
        context &&
        collectRecipeFlags(
          brand,
          input.effectiveDate,
          context.savedRows,
          context.rows,
          choices,
          context.purchases,
          context.measurements,
          context.priceSource,
        );
      if (
        !flags?.some(
          (flag) =>
            !flag.portionGroup &&
            flag.recipeId === input.recipeId &&
            flag.position === position &&
            flag.purchasePortion?.ingredientId === ingredientId &&
            flag.allowedUnits.includes(unit),
        )
      )
        conflict(
          "The ingredient or its purchase unit has changed. Reload the recipe flags.",
        );
    }
    const acknowledged = new Set(input.acknowledgedImpactIds);
    if (
      affected.length !== acknowledged.size ||
      affected.some((r) => !acknowledged.has(r.recipeId))
    )
      conflict("Review the affected recipes before saving this change.");
    const result = await persistRecipeDefinition(
      db,
      input,
      source,
      requestId,
      requestHash,
    );
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
