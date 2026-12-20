import { sha256Hex } from "../crypto";
import type { PipingMathCreateInput } from "./schemas";

export class UnsafeExpressionError extends Error {
  public readonly statusCode: number;

  constructor(message: string) {
    super(message);
    this.name = "UnsafeExpressionError";
    this.statusCode = 400;
  }
}

type Token =
  | { readonly kind: "num"; readonly value: number }
  | { readonly kind: "op"; readonly value: "+" | "-" | "*" | "/" }
  | { readonly kind: "lparen" }
  | { readonly kind: "rparen" };

const FORBIDDEN_IDENTS = new Set(["eval", "Function", "constructor", "__proto__"]);

function readNumberToken(expr: string, startIndex: number): { token: Token; nextIndex: number } {
  let end = startIndex + 1;
  while (end < expr.length && /[0-9.]/.test(expr[end])) end += 1;
  const raw = expr.slice(startIndex, end);
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new UnsafeExpressionError(`Invalid numeric literal '${raw}'`);
  }
  return { token: { kind: "num", value: num }, nextIndex: end };
}

function readIdentToken(
  expr: string,
  startIndex: number,
  vars: Record<string, number>
): { token: Token; nextIndex: number } {
  let end = startIndex + 1;
  while (end < expr.length && /[a-zA-Z0-9_]/.test(expr[end])) end += 1;
  const ident = expr.slice(startIndex, end);
  if (FORBIDDEN_IDENTS.has(ident)) {
    throw new UnsafeExpressionError(`Forbidden identifier '${ident}' in sandboxed math expression`);
  }
  if (!Object.hasOwn(vars, ident)) {
    throw new UnsafeExpressionError(`Unknown numeric variable '${ident}'`);
  }
  return { token: { kind: "num", value: vars[ident] }, nextIndex: end };
}

function tokenizeSafeMath(expr: string, vars: Record<string, number>): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (ch === " " || ch === "\t" || ch === "\n") {
      i += 1;
    } else if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ kind: "op", value: ch });
      i += 1;
    } else if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i += 1;
    } else if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i += 1;
    } else if (/[0-9.]/.test(ch)) {
      const parsed = readNumberToken(expr, i);
      tokens.push(parsed.token);
      i = parsed.nextIndex;
    } else if (/[a-zA-Z_]/.test(ch)) {
      const parsed = readIdentToken(expr, i, vars);
      tokens.push(parsed.token);
      i = parsed.nextIndex;
    } else {
      throw new UnsafeExpressionError(`Disallowed character '${ch}' in sandboxed math expression`);
    }
  }

  return tokens;
}

function evaluateTokens(tokens: readonly Token[]): { value: number | null; divByZero: boolean } {
  let pos = 0;
  let divByZero = false;

  function parseExpression(): number {
    let left = parseTerm();
    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok.kind === "op" && (tok.value === "+" || tok.value === "-")) {
        pos += 1;
        const right = parseTerm();
        left = tok.value === "+" ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm(): number {
    let left = parseFactor();
    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok.kind === "op" && (tok.value === "*" || tok.value === "/")) {
        pos += 1;
        const right = parseFactor();
        if (tok.value === "/") {
          if (right === 0) {
            divByZero = true;
            return Number.NaN;
          }
          left /= right;
        } else {
          left *= right;
        }
      } else {
        break;
      }
    }
    return left;
  }

  function parseFactor(): number {
    const tok = tokens[pos];
    if (!tok) {
      throw new UnsafeExpressionError("Unexpected end of expression");
    }
    if (tok.kind === "op" && tok.value === "-") {
      pos += 1;
      return -parseFactor();
    }
    if (tok.kind === "num") {
      pos += 1;
      return tok.value;
    }
    if (tok.kind === "lparen") {
      pos += 1;
      const inner = parseExpression();
      const close = tokens[pos];
      if (!close || close.kind !== "rparen") {
        throw new UnsafeExpressionError("Unmatched '(' in expression");
      }
      pos += 1;
      return inner;
    }
    throw new UnsafeExpressionError("Unexpected token in expression");
  }

  const raw = parseExpression();
  if (pos !== tokens.length) {
    throw new UnsafeExpressionError("Trailing tokens in expression");
  }
  if (divByZero || !Number.isFinite(raw)) {
    return { value: null, divByZero: true };
  }
  return { value: Number(raw.toFixed(4)), divByZero: false };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface PipingMathEvaluation {
  readonly numericResult: number | null;
  readonly safeFallbackApplied: boolean;
  readonly guardReason: string | null;
  readonly renderedText: string;
  readonly digestSha256: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.piping.math_evaluated.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly formulaKey: string;
      readonly numericResult: number | null;
      readonly safeFallbackApplied: boolean;
    };
  };
}

export async function evaluatePipingMath(
  tenantId: string,
  input: PipingMathCreateInput
): Promise<PipingMathEvaluation> {
  const tokens = tokenizeSafeMath(input.expression, input.numericVars);
  const evalOut = evaluateTokens(tokens);
  const safeFallbackApplied = evalOut.divByZero;
  const guardReason = safeFallbackApplied ? "division_by_zero_guarded" : null;

  const renderedText = input.pipedTemplate.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    if (key === "result") {
      return evalOut.value === null ? "N/A" : String(evalOut.value);
    }
    if (Object.hasOwn(input.textVars, key)) {
      return escapeHtml(input.textVars[key]);
    }
    if (Object.hasOwn(input.numericVars, key)) {
      return String(input.numericVars[key]);
    }
    return "";
  });

  const digestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      formulaKey: input.formulaKey,
      expression: input.expression,
      numericResult: evalOut.value,
      renderedText,
    })
  );

  return {
    numericResult: evalOut.value,
    safeFallbackApplied,
    guardReason,
    renderedText,
    digestSha256,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.piping.math_evaluated.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f66`,
      id: `math-${digestSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        formulaKey: input.formulaKey,
        numericResult: evalOut.value,
        safeFallbackApplied,
      },
    },
  };
}
