export type MathFunctionName = "min" | "max" | "round" | "abs" | "clamp";

export type MathErrorCode =
  | "EMPTY_EXPRESSION"
  | "SYNTAX_ERROR"
  | "DIVISION_BY_ZERO"
  | "NON_FINITE_RESULT"
  | "UNKNOWN_VARIABLE"
  | "UNKNOWN_FUNCTION"
  | "INVALID_ARGUMENTS"
  | "MAX_DEPTH_EXCEEDED";

export interface MathEvaluationError {
  readonly code: MathErrorCode;
  readonly message: string;
  readonly position?: number;
}

export interface MathEvaluateOptions {
  readonly variables?: Readonly<Record<string, number>>;
  readonly fallbackValue?: number;
  readonly maxDepth?: number;
}

export type MathEvaluationResult =
  | {
      readonly ok: true;
      readonly value: number;
      readonly usedFallback: boolean;
    }
  | {
      readonly ok: false;
      readonly error: MathEvaluationError;
    };

export type PipingValue = string | number | boolean | null | undefined;

export interface PipingRenderOptions {
  readonly answers: Readonly<Record<string, PipingValue>>;
  readonly formulas?: Readonly<Record<string, string>>;
  readonly numericFallback?: number;
  readonly escapeHtml?: boolean;
}

export interface PipingRenderResult {
  readonly rendered: string;
  readonly computedValues: Readonly<Record<string, number>>;
  readonly missingVariables: readonly string[];
  readonly formulaErrors: Readonly<Record<string, MathEvaluationError>>;
}

export interface FormulaRule {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly expression: string;
  readonly template: string;
  readonly fallbackValue?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateFormulaRuleInput {
  readonly name: string;
  readonly expression: string;
  readonly template: string;
  readonly fallbackValue?: number;
}

export type TenantRuleLookupResult =
  | { readonly status: "ok"; readonly rule: FormulaRule }
  | { readonly status: "not_found" }
  | { readonly status: "forbidden" };

export type RuleExecutionResult =
  | {
      readonly status: "ok";
      readonly rule: FormulaRule;
      readonly evaluation: MathEvaluationResult;
      readonly render: PipingRenderResult;
    }
  | { readonly status: "not_found" }
  | { readonly status: "forbidden" };
