import type {
  CreateFormulaRuleInput,
  FormulaRule,
  MathErrorCode,
  MathEvaluateOptions,
  MathEvaluationError,
  MathEvaluationResult,
  PipingRenderOptions,
  PipingRenderResult,
  PipingValue,
  RuleExecutionResult,
  TenantRuleLookupResult,
} from "./types";

type TokenType = "NUMBER" | "IDENT" | "OP" | "LPAREN" | "RPAREN" | "COMMA" | "EOF";

interface Token {
  readonly type: TokenType;
  readonly value: string;
  readonly position: number;
}

const DEFAULT_MAX_DEPTH = 64;
const PLACEHOLDER_REGEX = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)(?:\|([^}]*))?\s*\}\}/g;

class MathEvalException extends Error {
  readonly code: MathErrorCode;
  readonly position?: number;

  constructor(code: MathErrorCode, message: string, position?: number) {
    super(message);
    this.name = "MathEvalException";
    this.code = code;
    this.position = position;
  }
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

function readNumberToken(
  input: string,
  start: number
): { readonly token: Token; readonly nextIndex: number } {
  let index = start;
  let dotCount = 0;

  while (index < input.length) {
    const ch = input[index] ?? "";
    if (isDigit(ch)) {
      index += 1;
    } else if (ch === ".") {
      dotCount += 1;
      if (dotCount > 1) {
        throw new MathEvalException("SYNTAX_ERROR", "Malformed numeric literal", index);
      }
      index += 1;
    } else {
      break;
    }
  }

  const raw = input.slice(start, index);
  if (raw === ".") {
    throw new MathEvalException("SYNTAX_ERROR", "Unexpected '.'", start);
  }

  return {
    token: { type: "NUMBER", value: raw, position: start },
    nextIndex: index,
  };
}

function readIdentToken(input: string, start: number): { readonly token: Token; readonly nextIndex: number } {
  let index = start;
  while (index < input.length && isIdentPart(input[index] ?? "")) {
    index += 1;
  }
  return {
    token: { type: "IDENT", value: input.slice(start, index), position: start },
    nextIndex: index,
  };
}

function readSingleCharToken(ch: string, position: number): Token {
  switch (ch) {
    case "+":
    case "-":
    case "*":
    case "/":
      return { type: "OP", value: ch, position };
    case "(":
      return { type: "LPAREN", value: ch, position };
    case ")":
      return { type: "RPAREN", value: ch, position };
    case ",":
      return { type: "COMMA", value: ch, position };
    default:
      throw new MathEvalException("SYNTAX_ERROR", `Unexpected character '${ch}'`, position);
  }
}

function tokenize(input: string): readonly Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < input.length) {
    const ch = input[index] ?? "";
    if (isWhitespace(ch)) {
      index += 1;
      continue;
    }
    if (isDigit(ch) || ch === ".") {
      const result = readNumberToken(input, index);
      tokens.push(result.token);
      index = result.nextIndex;
      continue;
    }
    if (isIdentStart(ch)) {
      const result = readIdentToken(input, index);
      tokens.push(result.token);
      index = result.nextIndex;
      continue;
    }
    tokens.push(readSingleCharToken(ch, index));
    index += 1;
  }

  tokens.push({ type: "EOF", value: "", position: input.length });
  return tokens;
}

function assertFinite(value: number, position?: number): number {
  if (!Number.isFinite(value)) {
    throw new MathEvalException("NON_FINITE_RESULT", "Expression evaluated to a non-finite number", position);
  }
  return value;
}

function evaluateRound(args: readonly number[], position: number): number {
  if (args.length < 1 || args.length > 2) {
    throw new MathEvalException("INVALID_ARGUMENTS", "round expects 1 or 2 arguments", position);
  }
  const value = args[0];
  if (value === undefined) {
    throw new MathEvalException("INVALID_ARGUMENTS", "round requires a numeric value", position);
  }
  if (args.length === 1) {
    return assertFinite(Math.round(value), position);
  }
  const precision = args[1] ?? 0;
  const clampedPrecision = Math.min(Math.max(Math.trunc(precision), 0), 12);
  const factor = 10 ** clampedPrecision;
  return assertFinite(Math.round(value * factor) / factor, position);
}

function evaluateClamp(args: readonly number[], position: number): number {
  if (args.length !== 3) {
    throw new MathEvalException("INVALID_ARGUMENTS", "clamp expects 3 arguments (value, min, max)", position);
  }
  const value = args[0];
  const minVal = args[1];
  const maxVal = args[2];
  if (value === undefined || minVal === undefined || maxVal === undefined) {
    throw new MathEvalException("INVALID_ARGUMENTS", "clamp arguments must be numbers", position);
  }
  if (minVal > maxVal) {
    throw new MathEvalException("INVALID_ARGUMENTS", "clamp min cannot exceed max", position);
  }
  return assertFinite(Math.min(Math.max(value, minVal), maxVal), position);
}

function evaluateSafeFunction(name: string, args: readonly number[], position: number): number {
  switch (name) {
    case "min": {
      if (args.length < 1) {
        throw new MathEvalException("INVALID_ARGUMENTS", "min expects at least 1 argument", position);
      }
      return assertFinite(Math.min(...args), position);
    }
    case "max": {
      if (args.length < 1) {
        throw new MathEvalException("INVALID_ARGUMENTS", "max expects at least 1 argument", position);
      }
      return assertFinite(Math.max(...args), position);
    }
    case "abs": {
      const value = args[0];
      if (args.length !== 1 || value === undefined) {
        throw new MathEvalException("INVALID_ARGUMENTS", "abs expects exactly 1 argument", position);
      }
      return assertFinite(Math.abs(value), position);
    }
    case "round":
      return evaluateRound(args, position);
    case "clamp":
      return evaluateClamp(args, position);
    default:
      throw new MathEvalException("UNKNOWN_FUNCTION", `Unsupported function '${name}'`, position);
  }
}

class SafeMathParser {
  private readonly tokens: readonly Token[];
  private readonly variables: Readonly<Record<string, number>>;
  private readonly maxDepth: number;
  private cursor = 0;
  private depth = 0;

  constructor(tokens: readonly Token[], variables: Readonly<Record<string, number>>, maxDepth: number) {
    this.tokens = tokens;
    this.variables = variables;
    this.maxDepth = maxDepth;
  }

  parse(): number {
    const result = this.parseExpression();
    const trailing = this.peek();
    if (trailing.type !== "EOF") {
      throw new MathEvalException("SYNTAX_ERROR", `Unexpected token '${trailing.value}'`, trailing.position);
    }
    return assertFinite(result);
  }

  private peek(): Token {
    return this.tokens[this.cursor] ?? { type: "EOF", value: "", position: 0 };
  }

  private consume(): Token {
    const token = this.peek();
    this.cursor += 1;
    return token;
  }

  private withDepthGuard<T>(fn: () => T): T {
    this.depth += 1;
    if (this.depth > this.maxDepth) {
      throw new MathEvalException("MAX_DEPTH_EXCEEDED", "Expression nesting depth exceeded");
    }
    try {
      return fn();
    } finally {
      this.depth -= 1;
    }
  }

  private parseExpression(): number {
    return this.withDepthGuard(() => this.parseAdditive());
  }

  private parseAdditive(): number {
    let left = this.parseMultiplicative();
    while (this.peek().type === "OP" && (this.peek().value === "+" || this.peek().value === "-")) {
      const op = this.consume();
      const right = this.parseMultiplicative();
      left = op.value === "+" ? left + right : left - right;
      assertFinite(left, op.position);
    }
    return left;
  }

  private parseMultiplicative(): number {
    let left = this.parseUnary();
    while (this.peek().type === "OP" && (this.peek().value === "*" || this.peek().value === "/")) {
      const op = this.consume();
      const right = this.parseUnary();
      if (op.value === "/") {
        if (right === 0) {
          throw new MathEvalException("DIVISION_BY_ZERO", "Division by zero is not allowed", op.position);
        }
        left /= right;
      } else {
        left *= right;
      }
      assertFinite(left, op.position);
    }
    return left;
  }

  private parseUnary(): number {
    const token = this.peek();
    if (token.type === "OP" && (token.value === "-" || token.value === "+")) {
      this.consume();
      const operand = this.withDepthGuard(() => this.parseUnary());
      return token.value === "-" ? assertFinite(-operand, token.position) : operand;
    }
    return this.parsePrimary();
  }

  private parsePrimary(): number {
    const token = this.peek();
    switch (token.type) {
      case "NUMBER":
        this.consume();
        return assertFinite(Number(token.value), token.position);
      case "LPAREN":
        return this.parseParenthesized();
      case "IDENT":
        return this.parseIdentifierOrCall();
      default:
        throw new MathEvalException(
          "SYNTAX_ERROR",
          `Expected number, variable, or '(' but found '${token.value || "end of input"}'`,
          token.position
        );
    }
  }

  private parseParenthesized(): number {
    this.consume();
    const value = this.parseExpression();
    const closing = this.peek();
    if (closing.type !== "RPAREN") {
      throw new MathEvalException("SYNTAX_ERROR", "Missing closing ')'", closing.position);
    }
    this.consume();
    return value;
  }

  private parseIdentifierOrCall(): number {
    const ident = this.consume();
    if (this.peek().type === "LPAREN") {
      return this.parseFunctionCall(ident);
    }
    const variableValue = this.variables[ident.value];
    if (variableValue === undefined) {
      throw new MathEvalException("UNKNOWN_VARIABLE", `Unknown variable '${ident.value}'`, ident.position);
    }
    return assertFinite(variableValue, ident.position);
  }

  private parseFunctionCall(ident: Token): number {
    this.consume();
    const args: number[] = [];

    if (this.peek().type !== "RPAREN") {
      args.push(this.parseExpression());
      while (this.peek().type === "COMMA") {
        this.consume();
        args.push(this.parseExpression());
      }
    }

    const closing = this.peek();
    if (closing.type !== "RPAREN") {
      throw new MathEvalException("SYNTAX_ERROR", "Missing closing ')' in function call", closing.position);
    }
    this.consume();
    return evaluateSafeFunction(ident.value, args, ident.position);
  }
}

function shouldUseFallback(code: MathErrorCode, fallbackValue?: number): fallbackValue is number {
  const isNumericGuardError = code === "DIVISION_BY_ZERO" || code === "NON_FINITE_RESULT";
  return isNumericGuardError && fallbackValue !== undefined && Number.isFinite(fallbackValue);
}

export function evaluateMathExpression(
  expression: string,
  options: MathEvaluateOptions = {}
): MathEvaluationResult {
  const trimmed = expression.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: { code: "EMPTY_EXPRESSION", message: "Expression cannot be empty", position: 0 },
    };
  }

  const variables = options.variables ?? {};
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;

  try {
    const tokens = tokenize(trimmed);
    const parser = new SafeMathParser(tokens, variables, maxDepth);
    const value = parser.parse();
    return { ok: true, value, usedFallback: false };
  } catch (err: unknown) {
    if (err instanceof MathEvalException) {
      if (shouldUseFallback(err.code, options.fallbackValue)) {
        return { ok: true, value: options.fallbackValue, usedFallback: true };
      }
      return {
        ok: false,
        error: { code: err.code, message: err.message, position: err.position },
      };
    }
    return {
      ok: false,
      error: { code: "SYNTAX_ERROR", message: "Failed to evaluate expression" },
    };
  }
}

function escapeHtmlChar(ch: string): string {
  switch (ch) {
    case "&":
      return "&amp;";
    case "<":
      return "&lt;";
    case ">":
      return "&gt;";
    case '"':
      return "&quot;";
    case "'":
      return "&#39;";
    default:
      return ch;
  }
}

export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, escapeHtmlChar);
}

function extractNumericVariables(answers: Readonly<Record<string, PipingValue>>): Record<string, number> {
  const numericVars: Record<string, number> = {};
  for (const [key, rawValue] of Object.entries(answers)) {
    if (typeof rawValue === "number") {
      numericVars[key] = rawValue;
    } else if (typeof rawValue === "string") {
      const trimmed = rawValue.trim();
      if (trimmed.length > 0) {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
          numericVars[key] = parsed;
        }
      }
    }
  }
  return numericVars;
}

function computeFormulas(
  formulas: Readonly<Record<string, string>>,
  numericVars: Record<string, number>,
  numericFallback?: number
): {
  readonly computedValues: Record<string, number>;
  readonly formulaErrors: Record<string, MathEvaluationError>;
} {
  const computedValues: Record<string, number> = {};
  const formulaErrors: Record<string, MathEvaluationError> = {};

  for (const [name, expression] of Object.entries(formulas)) {
    const result = evaluateMathExpression(expression, {
      variables: numericVars,
      fallbackValue: numericFallback,
    });
    if (result.ok) {
      computedValues[name] = result.value;
      numericVars[name] = result.value;
    } else {
      formulaErrors[name] = result.error;
    }
  }

  return { computedValues, formulaErrors };
}

function resolveRawPipingValue(
  key: string,
  computedValues: Readonly<Record<string, number>>,
  answers: Readonly<Record<string, PipingValue>>
): string | undefined {
  const computed = computedValues[key];
  if (computed !== undefined) {
    return String(computed);
  }
  const answer = answers[key];
  if (answer === undefined || answer === null) {
    return undefined;
  }
  const text = String(answer);
  return text.length > 0 ? text : undefined;
}

export function renderPipedTemplate(template: string, options: PipingRenderOptions): PipingRenderResult {
  const numericVars = extractNumericVariables(options.answers);
  const { computedValues, formulaErrors } = computeFormulas(
    options.formulas ?? {},
    numericVars,
    options.numericFallback
  );

  const shouldEscape = options.escapeHtml ?? true;
  const missingSet = new Set<string>();

  const rendered = template.replace(
    PLACEHOLDER_REGEX,
    (_fullMatch: string, key: string, fallbackDefault: string | undefined): string => {
      const resolved = resolveRawPipingValue(key, computedValues, options.answers);
      if (resolved !== undefined) {
        return shouldEscape ? escapeHtml(resolved) : resolved;
      }
      if (fallbackDefault !== undefined) {
        const cleanedFallback = fallbackDefault.trim();
        return shouldEscape ? escapeHtml(cleanedFallback) : cleanedFallback;
      }
      missingSet.add(key);
      return "";
    }
  );

  return {
    rendered,
    computedValues,
    missingVariables: Array.from(missingSet).toSorted((a, b) => a.localeCompare(b)),
    formulaErrors,
  };
}

export class AnswerPipingMathService {
  private readonly rules = new Map<string, FormulaRule>();
  private sequence = 0;

  evaluateExpression(expression: string, options: MathEvaluateOptions = {}): MathEvaluationResult {
    return evaluateMathExpression(expression, options);
  }

  renderTemplate(template: string, options: PipingRenderOptions): PipingRenderResult {
    return renderPipedTemplate(template, options);
  }

  createRule(tenantId: string, input: CreateFormulaRuleInput): FormulaRule {
    this.sequence += 1;
    const now = new Date().toISOString();
    const rule: FormulaRule = {
      id: `rule-${String(this.sequence)}`,
      tenantId,
      name: input.name.trim(),
      expression: input.expression.trim(),
      template: input.template,
      fallbackValue: input.fallbackValue,
      createdAt: now,
      updatedAt: now,
    };
    this.rules.set(rule.id, rule);
    return rule;
  }

  listRules(tenantId: string): readonly FormulaRule[] {
    const tenantRules: FormulaRule[] = [];
    for (const rule of this.rules.values()) {
      if (rule.tenantId === tenantId) {
        tenantRules.push(rule);
      }
    }
    return tenantRules.toSorted((a, b) => a.id.localeCompare(b.id));
  }

  getRuleForTenant(tenantId: string, ruleId: string): TenantRuleLookupResult {
    const rule = this.rules.get(ruleId);
    if (!rule) {
      return { status: "not_found" };
    }
    if (rule.tenantId !== tenantId) {
      return { status: "forbidden" };
    }
    return { status: "ok", rule };
  }

  executeRuleForTenant(
    tenantId: string,
    ruleId: string,
    answers: Readonly<Record<string, PipingValue>>
  ): RuleExecutionResult {
    const lookup = this.getRuleForTenant(tenantId, ruleId);
    if (lookup.status !== "ok") {
      return lookup;
    }

    const { rule } = lookup;
    const numericVars = extractNumericVariables(answers);
    const evaluation = evaluateMathExpression(rule.expression, {
      variables: numericVars,
      fallbackValue: rule.fallbackValue,
    });

    const mergedAnswers: Record<string, PipingValue> = { ...answers };
    if (evaluation.ok) {
      mergedAnswers[rule.name] = evaluation.value;
      mergedAnswers.result = evaluation.value;
    }

    const render = renderPipedTemplate(rule.template, {
      answers: mergedAnswers,
      numericFallback: rule.fallbackValue,
      escapeHtml: true,
    });

    return {
      status: "ok",
      rule,
      evaluation,
      render,
    };
  }

  reset(): void {
    this.rules.clear();
    this.sequence = 0;
  }
}

export const defaultAnswerPipingMathService = new AnswerPipingMathService();
