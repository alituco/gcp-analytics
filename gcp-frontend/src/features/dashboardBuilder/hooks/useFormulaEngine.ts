import { useCallback } from "react";
import type { DataSourceKey } from "../types";
import { getAggregatedValue } from "../data/sampleData";

const FORMULA_FUNCTIONS = ["SUM", "AVG", "MAX", "MIN", "ABS", "ROUND"] as const;

type FormulaFunctionName = (typeof FORMULA_FUNCTIONS)[number];
type BinaryOperator = "+" | "-" | "*" | "/";
type UnaryOperator = "+" | "-";

type FormulaNode =
  | { type: "number"; value: number }
  | { type: "variable"; name: string }
  | { type: "unary"; operator: UnaryOperator; value: FormulaNode }
  | {
      type: "binary";
      operator: BinaryOperator;
      left: FormulaNode;
      right: FormulaNode;
    }
  | { type: "call"; name: FormulaFunctionName; args: FormulaNode[] };

type TokenType =
  | "number"
  | "identifier"
  | "plus"
  | "minus"
  | "star"
  | "slash"
  | "comma"
  | "leftParen"
  | "rightParen"
  | "eof";

interface FormulaToken {
  type: TokenType;
  position: number;
  value?: string;
  numberValue?: number;
}

export interface FormulaValidationResult {
  valid: boolean;
  error?: string;
  variables?: string[];
}

export interface FormulaEvaluationResult {
  value: number | null;
  error?: string;
}

function isFormulaFunctionName(value: string): value is FormulaFunctionName {
  return FORMULA_FUNCTIONS.includes(value as FormulaFunctionName);
}

function isDigit(value: string | undefined): boolean {
  return value !== undefined && value >= "0" && value <= "9";
}

function isIdentifierStart(value: string | undefined): boolean {
  return (
    value !== undefined &&
    ((value >= "A" && value <= "Z") ||
      (value >= "a" && value <= "z") ||
      value === "_")
  );
}

function isIdentifierPart(value: string | undefined): boolean {
  return isIdentifierStart(value) || isDigit(value);
}

function tokenizeFormula(formula: string): FormulaToken[] {
  const tokens: FormulaToken[] = [];
  let position = 0;

  while (position < formula.length) {
    const char = formula[position];

    if (/\s/.test(char)) {
      position += 1;
      continue;
    }

    if (isDigit(char) || (char === "." && isDigit(formula[position + 1]))) {
      const start = position;
      let hasDecimal = false;

      while (position < formula.length) {
        const current = formula[position];

        if (current === ".") {
          if (hasDecimal) break;
          hasDecimal = true;
          position += 1;
          continue;
        }

        if (!isDigit(current)) break;
        position += 1;
      }

      const rawValue = formula.slice(start, position);
      const numberValue = Number(rawValue);

      if (!Number.isFinite(numberValue)) {
        throw new Error(`Invalid number at position ${start + 1}`);
      }

      tokens.push({
        type: "number",
        numberValue,
        position: start,
        value: rawValue,
      });
      continue;
    }

    if (isIdentifierStart(char)) {
      const start = position;
      position += 1;

      while (isIdentifierPart(formula[position])) {
        position += 1;
      }

      tokens.push({
        type: "identifier",
        value: formula.slice(start, position),
        position: start,
      });
      continue;
    }

    switch (char) {
      case "+":
        tokens.push({ type: "plus", position });
        break;
      case "-":
        tokens.push({ type: "minus", position });
        break;
      case "*":
        tokens.push({ type: "star", position });
        break;
      case "/":
        tokens.push({ type: "slash", position });
        break;
      case ",":
        tokens.push({ type: "comma", position });
        break;
      case "(":
        tokens.push({ type: "leftParen", position });
        break;
      case ")":
        tokens.push({ type: "rightParen", position });
        break;
      default:
        throw new Error(
          `Unexpected character "${char}" at position ${position + 1}`,
        );
    }

    position += 1;
  }

  tokens.push({ type: "eof", position: formula.length });
  return tokens;
}

class FormulaParser {
  private current = 0;

  constructor(private readonly tokens: FormulaToken[]) {}

  parse(): FormulaNode {
    const expression = this.parseExpression();
    this.consume("eof", `Unexpected token ${this.describeCurrentToken()}`);
    return expression;
  }

  private parseExpression(): FormulaNode {
    let node = this.parseTerm();

    while (this.match("plus") || this.match("minus")) {
      const operator = this.previous().type === "plus" ? "+" : "-";
      const right = this.parseTerm();
      node = { type: "binary", operator, left: node, right };
    }

    return node;
  }

  private parseTerm(): FormulaNode {
    let node = this.parseUnary();

    while (this.match("star") || this.match("slash")) {
      const operator = this.previous().type === "star" ? "*" : "/";
      const right = this.parseUnary();
      node = { type: "binary", operator, left: node, right };
    }

    return node;
  }

  private parseUnary(): FormulaNode {
    if (this.match("plus") || this.match("minus")) {
      const operator = this.previous().type === "plus" ? "+" : "-";
      return { type: "unary", operator, value: this.parseUnary() };
    }

    return this.parsePrimary();
  }

  private parsePrimary(): FormulaNode {
    if (this.match("number")) {
      const value = this.previous().numberValue;

      if (value === undefined) {
        throw new Error("Invalid number");
      }

      return { type: "number", value };
    }

    if (this.match("identifier")) {
      const name = this.previous().value ?? "";

      if (this.match("leftParen")) {
        const functionName = name.toUpperCase();

        if (!isFormulaFunctionName(functionName)) {
          throw new Error(`Unknown function: ${name}`);
        }

        const args: FormulaNode[] = [];

        if (!this.check("rightParen")) {
          do {
            args.push(this.parseExpression());
          } while (this.match("comma"));
        }

        this.consume("rightParen", `Expected ")" after ${name} arguments`);
        return { type: "call", name: functionName, args };
      }

      return { type: "variable", name };
    }

    if (this.match("leftParen")) {
      const expression = this.parseExpression();
      this.consume("rightParen", 'Expected ")" after expression');
      return expression;
    }

    throw new Error(
      `Expected number, field, or "(" at position ${this.peek().position + 1}`,
    );
  }

  private consume(type: TokenType, message: string): FormulaToken {
    if (this.check(type)) return this.advance();
    throw new Error(message);
  }

  private match(...types: TokenType[]): boolean {
    if (!types.some((type) => this.check(type))) return false;

    this.advance();
    return true;
  }

  private check(type: TokenType): boolean {
    return this.peek().type === type;
  }

  private advance(): FormulaToken {
    if (!this.isAtEnd()) {
      this.current += 1;
    }

    return this.previous();
  }

  private isAtEnd(): boolean {
    return this.peek().type === "eof";
  }

  private peek(): FormulaToken {
    return this.tokens[this.current];
  }

  private previous(): FormulaToken {
    return this.tokens[this.current - 1];
  }

  private describeCurrentToken(): string {
    const token = this.peek();

    if (token.type === "eof") return "at end of formula";
    return `"${token.value ?? token.type}" at position ${token.position + 1}`;
  }
}

function parseFormula(formula: string): FormulaNode {
  return new FormulaParser(tokenizeFormula(formula)).parse();
}

function collectVariables(
  node: FormulaNode,
  variables = new Set<string>(),
): Set<string> {
  switch (node.type) {
    case "variable":
      variables.add(node.name);
      break;
    case "unary":
      collectVariables(node.value, variables);
      break;
    case "binary":
      collectVariables(node.left, variables);
      collectVariables(node.right, variables);
      break;
    case "call":
      node.args.forEach((arg) => collectVariables(arg, variables));
      break;
  }

  return variables;
}

function getFormulaVariables(node: FormulaNode): string[] {
  return [...collectVariables(node)];
}

function evaluateFunction(name: FormulaFunctionName, args: number[]): number {
  switch (name) {
    case "SUM":
      if (args.length === 0) throw new Error("SUM requires at least one value");
      return args.reduce((total, value) => total + value, 0);
    case "AVG":
      if (args.length === 0) throw new Error("AVG requires at least one value");
      return args.reduce((total, value) => total + value, 0) / args.length;
    case "MAX":
      if (args.length === 0) throw new Error("MAX requires at least one value");
      return Math.max(...args);
    case "MIN":
      if (args.length === 0) throw new Error("MIN requires at least one value");
      return Math.min(...args);
    case "ABS":
      if (args.length !== 1) throw new Error("ABS requires exactly one value");
      return Math.abs(args[0]);
    case "ROUND": {
      if (args.length < 1 || args.length > 2) {
        throw new Error(
          "ROUND requires one value and an optional decimals value",
        );
      }

      const decimals = args[1] ?? 0;
      const factor = Math.pow(10, decimals);
      return Math.round(args[0] * factor) / factor;
    }
  }
}

function evaluateNode(
  node: FormulaNode,
  context: Record<string, number>,
): number {
  switch (node.type) {
    case "number":
      return node.value;
    case "variable": {
      const value = context[node.name];

      if (!Number.isFinite(value)) {
        throw new Error(`Missing value for ${node.name}`);
      }

      return value;
    }
    case "unary": {
      const value = evaluateNode(node.value, context);
      return node.operator === "-" ? -value : value;
    }
    case "binary": {
      const left = evaluateNode(node.left, context);
      const right = evaluateNode(node.right, context);

      switch (node.operator) {
        case "+":
          return left + right;
        case "-":
          return left - right;
        case "*":
          return left * right;
        case "/":
          return left / right;
      }
    }
    case "call":
      return evaluateFunction(
        node.name,
        node.args.map((arg) => evaluateNode(arg, context)),
      );
  }
}

function evaluateParsedFormula(
  parsedFormula: FormulaNode,
  context: Record<string, number>,
): FormulaEvaluationResult {
  const value = evaluateNode(parsedFormula, context);

  if (!Number.isFinite(value)) {
    return { value: null, error: "Result is not a valid number" };
  }

  return { value };
}

export function useFormulaEngine() {
  const validateFormula = useCallback(
    (formula: string, availableFields: string[]): FormulaValidationResult => {
      if (!formula.trim()) {
        return { valid: false, error: "Formula cannot be empty" };
      }

      try {
        const parsedFormula = parseFormula(formula);
        const variables = getFormulaVariables(parsedFormula);
        const missingFields = variables.filter(
          (v) => !availableFields.includes(v),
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

  const evaluateFormula = useCallback(
    (
      formula: string,
      context: Record<string, number>,
    ): FormulaEvaluationResult => {
      try {
        return evaluateParsedFormula(parseFormula(formula), context);
      } catch (e) {
        return {
          value: null,
          error: e instanceof Error ? e.message : "Evaluation error",
        };
      }
    },
    [],
  );

  const evaluateWithDataSource = useCallback(
    (formula: string, source: DataSourceKey): FormulaEvaluationResult => {
      try {
        const parsedFormula = parseFormula(formula);
        const context: Record<string, number> = {};

        for (const variable of getFormulaVariables(parsedFormula)) {
          context[variable] = getAggregatedValue(source, variable, "last");
        }

        return evaluateParsedFormula(parsedFormula, context);
      } catch (e) {
        return {
          value: null,
          error: e instanceof Error ? e.message : "Evaluation error",
        };
      }
    },
    [],
  );

  const getFormulaPreview = useCallback(
    (formula: string, source: DataSourceKey): string => {
      const result = evaluateWithDataSource(formula, source);

      if (result.error) {
        return `Error: ${result.error}`;
      }

      if (result.value === null) {
        return "No result";
      }

      if (Math.abs(result.value) >= 1000000) {
        return `$${(result.value / 1000000).toFixed(2)}M`;
      }

      if (Math.abs(result.value) >= 1000) {
        return `$${(result.value / 1000).toFixed(1)}K`;
      }

      if (Math.abs(result.value) < 1 && result.value !== 0) {
        return `${(result.value * 100).toFixed(1)}%`;
      }

      return result.value.toFixed(2);
    },
    [evaluateWithDataSource],
  );

  const getFormulaDependencies = useCallback((formula: string): string[] => {
    try {
      return getFormulaVariables(parseFormula(formula));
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
