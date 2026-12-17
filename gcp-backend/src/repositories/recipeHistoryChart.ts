import type { getCatalogRecipeCostHistory } from "./recipeCatalogCostHistory.repo";

type History = NonNullable<
  Awaited<ReturnType<typeof getCatalogRecipeCostHistory>>
>;

// The detail panel still reads the full summary after opening Cost Over Time.
// Only the monthly chart and table can discard the individual cost lines.
export function recipeHistoryChart(history: History) {
  return {
    ...history,
    histories: history.histories.map(({ months, ...entry }) => ({
      ...entry,
      months: months.map((period) => {
        // Same purchase evidence as the itemized chart, including zero-cost lines.
        let priceStart: string | null = null;
        let priceEnd: string | null = null;
        let carriedForward = false;
        for (const line of period.lines) {
          if (line.cost === null) continue;
          if (line.priceStart && (!priceStart || line.priceStart < priceStart))
            priceStart = line.priceStart;
          if (line.priceEnd && (!priceEnd || line.priceEnd > priceEnd))
            priceEnd = line.priceEnd;
          carriedForward ||= line.carriedForward;
        }
        return {
          month: period.month,
          asOf: period.asOf,
          total: period.total,
          knownSubtotal: period.knownSubtotal,
          complete: period.complete,
          pricedInputs: period.pricedInputs,
          missing: period.missing,
          opsConfirmations: period.opsConfirmations,
          priceStart,
          priceEnd,
          carriedForward,
        };
      }),
    })),
  };
}

export type RecipeHistoryChart = ReturnType<typeof recipeHistoryChart>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const date = (value: unknown) =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

function validPeriod(value: unknown): value is Record<string, unknown> {
  return (
    record(value) &&
    typeof value.month === "string" &&
    (value.asOf === null || date(value.asOf)) &&
    typeof value.complete === "boolean" &&
    (value.complete ? Number.isFinite(value.total) : value.total === null) &&
    (value.knownSubtotal === null || Number.isFinite(value.knownSubtotal)) &&
    Number.isInteger(value.pricedInputs) &&
    strings(value.missing) &&
    strings(value.opsConfirmations) &&
    (value.priceStart === null || date(value.priceStart)) &&
    (value.priceEnd === null || date(value.priceEnd)) &&
    typeof value.carriedForward === "boolean"
  );
}

export function isRecipeHistoryChart(
  payload: unknown,
): payload is RecipeHistoryChart {
  if (
    !record(payload) ||
    !date(payload.definitionDate) ||
    (payload.scope !== "listed_recipe_inputs" &&
      payload.scope !== "prep_batch") ||
    (payload.year !== null && payload.year !== 2025 && payload.year !== 2026) ||
    payload.basis !==
      (payload.year === null
        ? "latest_available_purchase_prices"
        : `latest_available_${payload.year}_prices`) ||
    typeof payload.sourceLoaded !== "boolean" ||
    (payload.asOf !== null && !date(payload.asOf)) ||
    (payload.sourceStart !== null && !date(payload.sourceStart)) ||
    (payload.sourceEnd !== null && !date(payload.sourceEnd)) ||
    !strings(payload.assumptions) ||
    !strings(payload.opsConfirmations) ||
    !strings(payload.stores) ||
    !Array.isArray(payload.histories) ||
    payload.histories.length !== payload.stores.length + 1
  )
    return false;

  // Each scope, including All Stores, must appear exactly once.
  const expected = new Set<unknown>([null, ...payload.stores]);
  return payload.histories.every(
    (entry: unknown) =>
      record(entry) &&
      expected.delete(entry.storeId) &&
      validPeriod(entry.summary) &&
      Number.isInteger(entry.summary.requiredInputs) &&
      Array.isArray(entry.summary.lines) &&
      entry.summary.lines.every(record) &&
      Array.isArray(entry.summary.componentCosts) &&
      entry.summary.componentCosts.every(record) &&
      Array.isArray(entry.months) &&
      entry.months.every(
        (month: unknown) =>
          validPeriod(month) &&
          typeof month.month === "string" &&
          /^\d{4}-(0[1-9]|1[0-2])$/.test(month.month) &&
          !("lines" in month) &&
          !("componentCosts" in month),
      ),
  );
}
