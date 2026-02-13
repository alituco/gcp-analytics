import { useMemo, useCallback } from "react";
import { Parser } from "expr-eval";
import type { CalculatedField, DataSourceKey } from "../types";
import { getAggregatedValue, getSampleData } from "../data/sampleData";

const parser = new Parser();

// Add custom functions
parser.functions.SUM = (...args: number[]) => args.reduce((a, b) => a + b, 0);
parser.functions.AVG = (...args: number[]) =>
  args.reduce((a, b) => a + b, 0) / args.length;
parser.functions.MAX = (...args: number[]) => Math.max(...args);
parser.functions.MIN = (...args: number[]) => Math.min(...args);
parser.functions.ABS = (x: number) => Math.abs(x);
parser.functions.ROUND = (x: number, decimals = 0) => {
  const factor = Math.pow(10, decimals);
  return Math.round(x * factor) / factor;
};

export interface FormulaValidationResult {
  valid: boolean;
  error?: string;
  variables?: string[];
}

export interface FormulaEvaluationResult {
  value: number | null;
  error?: string;
}

export function useFormulaEngine() {
  // Validate a formula string
  const validateFormula = useCallback(
    (formula: string, availableFields: string[]): FormulaValidationResult => {
      if (!formula.trim()) {
        return { valid: false, error: "Formula cannot be empty" };
      }

      try {
        const expr = parser.parse(formula);
        const variables = expr.variables();

        // Check if all variables are available fields
        const missingFields = variables.filter(
          (v) =>
            !availableFields.includes(v) &&
            !["SUM", "AVG", "MAX", "MIN", "ABS", "ROUND"].includes(v),
        );

        if (missingFields.length > 0) {
          return {
            valid: false,
            error: `Unknown field(s): ${missingFields.join(", ")}`,
            variables,
          };
        }

        return { valid: true, variables };
      } catch (e) {
        return {
          valid: false,
          error: e instanceof Error ? e.message : "Invalid formula syntax",
        };
      }
    },
    [],
  );

  // Evaluate a formula with given data context
  const evaluateFormula = useCallback(
    (
      formula: string,
      context: Record<string, number>,
    ): FormulaEvaluationResult => {
      try {
        const expr = parser.parse(formula);
        const value = expr.evaluate(context);

        if (typeof value !== "number" || isNaN(value) || !isFinite(value)) {
          return { value: null, error: "Result is not a valid number" };
        }

        return { value };
      } catch (e) {
        return {
          value: null,
          error: e instanceof Error ? e.message : "Evaluation error",
        };
      }
    },
    [],
  );

  // Evaluate formula using data from a data source
  const evaluateWithDataSource = useCallback(
    (formula: string, source: DataSourceKey): FormulaEvaluationResult => {
      try {
        const expr = parser.parse(formula);
        const variables = expr.variables();

        // Build context from data source
        const context: Record<string, number> = {};
        for (const variable of variables) {
          const value = getAggregatedValue(source, variable, "last");
          context[variable] = value;
        }

        return evaluateFormula(formula, context);
      } catch (e) {
        return {
          value: null,
          error: e instanceof Error ? e.message : "Evaluation error",
        };
      }
    },
    [evaluateFormula],
  );

  // Get preview result for formula builder
  const getFormulaPreview = useCallback(
    (formula: string, source: DataSourceKey): string => {
      const result = evaluateWithDataSource(formula, source);

      if (result.error) {
        return `Error: ${result.error}`;
      }

      if (result.value === null) {
        return "No result";
      }

      // Format the number nicely
      if (Math.abs(result.value) >= 1000000) {
        return `$${(result.value / 1000000).toFixed(2)}M`;
      } else if (Math.abs(result.value) >= 1000) {
        return `$${(result.value / 1000).toFixed(1)}K`;
      } else if (Math.abs(result.value) < 1 && result.value !== 0) {
        return `${(result.value * 100).toFixed(1)}%`;
      }

      return result.value.toFixed(2);
    },
    [evaluateWithDataSource],
  );

  // Extract dependencies from a formula
  const getFormulaDependencies = useCallback((formula: string): string[] => {
    try {
      const expr = parser.parse(formula);
      return expr.variables();
    } catch {
      return [];
    }
  }, []);

  return {
    validateFormula,
    evaluateFormula,
    evaluateWithDataSource,
    getFormulaPreview,
    getFormulaDependencies,
  };
}
