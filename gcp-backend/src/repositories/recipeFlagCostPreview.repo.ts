import {
  currentRecipeSummary,
  type loadRecipePriceContext,
  loadViewerContext,
} from "./recipeCatalogCostHistory.repo";
import { listRecipeFlags } from "./recipeFlags.repo";
import { RecipeVersionError } from "../services/recipeCatalog/recipeVersions";
import type { RecipeFlag } from "../services/recipeCatalog/costing/recipeFlags";
import { recipeServingGroups } from "../services/recipeCatalog/costing/recipeServingGroups";
import {
  costGraphAt,
  costHistoryThroughDate,
  type CostRecipeRow,
  type CostVersion,
} from "../services/recipeCatalog/costing/recipeDefinitionTimeline";

type Unit = RecipeFlag["allowedUnits"][number];
type Context = NonNullable<Awaited<ReturnType<typeof loadRecipePriceContext>>>;
export type FlagCostInput = {
  flagId: string;
  expectedRevision: string;
  effectiveDate: string;
  quantity: number;
  unit: Unit;
  recipeIds: string[];
  groupId?: string;
  memberIds?: string[];
  locationId?: string;
};

function stale(): never {
  throw new RecipeVersionError(
    409,
    "Reopen this measurement to preview its current recipes.",
  );
}

function proposedVersion(
  row: CostRecipeRow,
  flag: RecipeFlag,
  effectiveDate: string,
  quantity: number,
  unit: Unit,
): CostRecipeRow {
  const prior = row.versions?.find(
    (v) => v.baseline || v.effectiveDate <= effectiveDate,
  );
  const version: CostVersion = prior
    ? {
        ...prior,
        baseline: false,
        effectiveDate,
        components: prior.components.map((line) => ({
          ...line,
          portionRecordedHere: false,
        })),
      }
    : {
        effectiveDate,
        baseline: false,
        name: row.name,
        kind: row.kind,
        batchYieldOz: row.batchYieldOz ?? null,
        batchYieldFlOz: row.batchYieldFlOz ?? null,
        components: row.components.map((c) => ({
          ...c,
          quantity: c.sourceQuantity ?? c.quantity,
          unit: c.sourceUnit ?? c.unit,
        })),
      };
  version.sequence = Infinity;
  if (flag.kind === "prep_yield") {
    if (version.kind !== "prep" || unit === "ea") stale();
    version.batchYieldOz =
      unit === "fl oz" ? null : quantity * (unit === "lb" ? 16 : 1);
    version.batchYieldFlOz = unit === "fl oz" ? quantity : null;
  } else {
    const index = (flag.position ?? 0) - 1;
    const line = version.components[index];
    if (
      !line ||
      line.id !== flag.componentId ||
      line.childId !== flag.subRecipeId ||
      line.ingredientId !== flag.ingredientId
    )
      stale();
    if (flag.purchasePortion) {
      if (flag.purchasePortion.unit !== unit) stale();
      version.components[index] = {
        ...line,
        purchasePortion: {
          ingredientId: flag.purchasePortion.ingredientId,
          unit,
          quantity,
        },
      };
    } else {
      version.components[index] = {
        ...line,
        unit,
        quantity: String(quantity),
        sourceUnit: unit,
        sourceQuantity: String(quantity),
        evidence: {},
        purchasePortion: null,
        portionConfirmed: true,
        portionRecordedHere: true,
      };
    }
  }
  const versions = [version, ...(row.versions ?? [])].sort(
    (a, b) =>
      Number(a.baseline) - Number(b.baseline) ||
      b.effectiveDate.localeCompare(a.effectiveDate),
  );
  return { ...row, versions };
}

/** Apply the proposed change only to this in-memory cost graph, with the same dated review scope as the writer. */
export function contextAfterFlagAnswer(
  context: Context,
  flags: RecipeFlag[],
  input: Pick<FlagCostInput, "quantity" | "unit" | "effectiveDate">,
  perWorkbookUnit: boolean,
): Context {
  let { savedRows, measurements, conversions, prepBatchMeasurements } = context;
  const { quantity, unit, effectiveDate } = input;
  for (const flag of flags) {
    if (!flag.allowedUnits.includes(unit)) stale();
    if (flag.kind === "product_measurement") {
      const { ingredientId, productId, purchaseUnit } = flag;
      if (!ingredientId || !productId || !purchaseUnit || unit !== "oz")
        stale();
      measurements = [
        {
          ingredientId,
          productId,
          purchaseUnit,
          weightOz: quantity,
          effectiveDate,
        },
        ...measurements.filter(
          (m) =>
            !(
              m.ingredientId === ingredientId &&
              m.productId === productId &&
              m.purchaseUnit === purchaseUnit &&
              m.effectiveDate === effectiveDate
            ),
        ),
      ];
    } else if (flag.portionGroup) {
      const { sourceUnit, members } = flag.portionGroup;
      const direct = members.filter((m) => !m.viaPrep);
      if (sourceUnit === "Batch") {
        if (unit !== "oz" && unit !== "fl oz") stale();
        const prepId = flag.id.split(":")[1];
        const reviewedMembers = Object.fromEntries(
          direct.map((m) => [
            m.flagId,
            {
              sourceQuantity: m.sourceQuantity,
              basis: m.batchBasis ?? stale(),
            },
          ]),
        );
        prepBatchMeasurements = [
          {
            prepId,
            quantity,
            unit,
            effectiveDate,
            reviewedMembers,
            recordedAt: Infinity,
          },
          ...prepBatchMeasurements,
        ];
      } else {
        const ingredientId = flag.id.split(":")[1];
        const ounce = flag.id.startsWith("workbook_oz:");
        if (
          unit === "lb" ||
          (ounce ? quantity !== 1 : unit !== flag.id.split(":")[3])
        )
          stale();
        const reviewedMembers = Object.fromEntries(
          direct.map((m) => [
            m.flagId,
            {
              sourceQuantity: m.sourceQuantity,
              ...(m.unitRule && { rule: m.unitRule }),
            },
          ]),
        );
        conversions = [
          {
            ingredientId,
            sourceUnit,
            purchaseUnit: unit,
            quantity,
            effectiveDate,
            reviewKind: ounce ? "workbook_unit" : "measurement",
            recordedAt: Infinity,
            reviewedMembers,
          },
          ...conversions,
        ];
      }
    } else {
      const amount =
        quantity * (perWorkbookUnit ? Number(flag.workbookLine?.quantity) : 1);
      if (!Number.isFinite(amount) || amount <= 0) stale();
      if (!savedRows.some((row) => row.id === flag.recipeId)) stale();
      savedRows = savedRows.map((row) =>
        row.id === flag.recipeId
          ? proposedVersion(row, flag, effectiveDate, amount, unit)
          : row,
      );
    }
  }
  return {
    ...context,
    savedRows,
    measurements,
    conversions,
    prepBatchMeasurements,
    rows: costGraphAt(
      "mooyah",
      savedRows,
      effectiveDate,
      conversions,
      prepBatchMeasurements,
    ),
    throughDate: costHistoryThroughDate(
      savedRows,
      measurements,
      effectiveDate,
      context.priceSource?.end,
      conversions,
      prepBatchMeasurements,
    ),
  };
}

export async function previewFlagCosts(input: FlagCostInput) {
  const flags = await listRecipeFlags("mooyah", input.effectiveDate);
  const primary = flags.find((f) => f.id === input.flagId);
  if (!primary) stale();
  let selected = [primary];
  let perWorkbookUnit = false;
  if (input.groupId) {
    const group = recipeServingGroups(flags, input.effectiveDate).find(
      (g) => g.id === input.groupId,
    );
    if (
      !group ||
      group.expectedRevision !== input.expectedRevision ||
      !group.memberIds.includes(primary.id) ||
      !input.memberIds?.length ||
      input.memberIds.some((id) => !group.memberIds.includes(id))
    )
      stale();
    selected = flags.filter((f) => input.memberIds!.includes(f.id));
    perWorkbookUnit = !!group.perWorkbookUnit;
  } else if (
    primary.expectedRevision !== input.expectedRevision ||
    input.memberIds
  )
    stale();
  const roots = [
    ...new Set([...input.recipeIds, ...selected.map((f) => f.recipeId)]),
  ];
  const { context, roster } = await loadViewerContext(
    "mooyah",
    undefined,
    undefined,
    { childIds: roots, ingredientIds: [] },
    { kind: "current", date: input.effectiveDate },
  );
  if (!context) stale();
  const after = contextAfterFlagAnswer(
    context,
    selected,
    input,
    perWorkbookUnit,
  );
  const location = roster
    ? roster.resolve(input.locationId)
    : (input.locationId ?? null);
  function summarize(ctx: Context, id: string) {
    const value = currentRecipeSummary(ctx, id, location).histories.find(
      (h) => h.storeId === location,
    )?.summary;
    return value
      ? {
          complete: value.complete,
          total: value.total,
          knownSubtotal: value.knownSubtotal,
        }
      : null;
  }
  return {
    recipes: input.recipeIds.map((id) => ({
      id,
      before: summarize(context, id),
      after: summarize(after, id),
    })),
  };
}
