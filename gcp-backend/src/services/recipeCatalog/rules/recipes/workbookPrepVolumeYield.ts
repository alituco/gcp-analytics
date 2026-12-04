import tractor from "../drinks/tractorServingEstimate.v1.json";
import accepted from "./acceptedRecipeAssumptions.v1.json";

type Input = {
  ingredientSourceId?: string | null;
  quantity: number | string | null;
  unit: string | null;
};

export type PrepVolumeYield = {
  flOz: number;
  assumption: string | null;
  opsConfirmation?: string;
  summedInputVolumes?: boolean;
};

type Rule = {
  sourceId: string;
  inputs: Input[];
  yield: PrepVolumeYield;
};

const rules: Rule[] = [
  {
    sourceId: "2055",
    inputs: [{ ingredientSourceId: "1101", quantity: "16", unit: "fl oz" }],
    yield: {
      flOz: 16,
      assumption:
        "A1 BOTTLE - LINE uses the nominal 16 fl oz fill of A1 Steak Sauce listed in workbook row 473.",
    },
  },
  ...tractor.batches.map((batch) => ({
    sourceId: batch.prepId,
    inputs: batch.expectedPrepInputs,
    yield: {
      flOz: Number(tractor.preparedBatchFlOz),
      assumption: batch.batchSource ?? null,
      ...(batch.confirmation ? { opsConfirmation: batch.confirmation } : {}),
    },
  })),
  ...accepted.portionRules.flatMap((rule) =>
    rule.nominalBatchVolumeFlOz
      ? [
          {
            sourceId: rule.prepId,
            inputs: rule.expectedPrepInputs,
            yield: {
              flOz: Number(rule.nominalBatchVolumeFlOz),
              assumption: `${rule.portionDescription} (Ops pending)`,
            },
          },
        ]
      : [],
  ),
];

/** Match the entire effective workbook definition, including all raw units. */
export function workbookPrepVolumeYield(
  sourceId: string | null | undefined,
  inputs: readonly Input[],
): PrepVolumeYield | null {
  const rule = rules.find((r) => r.sourceId === sourceId);
  if (!rule || inputs.length !== rule.inputs.length) return null;
  const matches = rule.inputs.every(
    (expected) =>
      inputs.filter(
        (input) =>
          input.ingredientSourceId === expected.ingredientSourceId &&
          input.unit === expected.unit &&
          Number(input.quantity) === Number(expected.quantity),
      ).length === 1,
  );
  return matches ? rule.yield : null;
}
