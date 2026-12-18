import {
  type PipingValue,
  defaultAnswerPipingMathService,
} from "../../../../../../../core/answer-piping-math";

const TENANT_HEADER = "x-tenant-id";

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractTenantId(request: Request): string | null {
  const raw = request.headers.get(TENANT_HEADER);
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" ? value : undefined;
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}

function readNumberRecord(value: unknown): Record<string, number> | null {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    return null;
  }
  const result: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "number") {
      return null;
    }
    result[key] = entry;
  }
  return result;
}

function readStringRecord(value: unknown): Record<string, string> | null {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    return null;
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") {
      return null;
    }
    result[key] = entry;
  }
  return result;
}

function isPipingValue(value: unknown): value is PipingValue {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function readPipingRecord(value: unknown): Record<string, PipingValue> | null {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    return null;
  }
  const result: Record<string, PipingValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isPipingValue(entry)) {
      return null;
    }
    result[key] = entry;
  }
  return result;
}

function handleEvaluateAction(body: Record<string, unknown>): Response {
  const expression = readOptionalString(body, "expression");
  if (!expression) {
    return jsonResponse({ error: "expression must be a non-empty string" }, 400);
  }
  const variables = readNumberRecord(body.variables);
  if (variables === null) {
    return jsonResponse({ error: "variables must be a map of numbers" }, 400);
  }
  const fallbackValue = readOptionalNumber(body, "fallbackValue");
  const result = defaultAnswerPipingMathService.evaluateExpression(expression, {
    variables,
    fallbackValue,
  });
  return jsonResponse({ result }, result.ok ? 200 : 422);
}

function handleRenderAction(body: Record<string, unknown>): Response {
  const template = readOptionalString(body, "template");
  if (template === undefined) {
    return jsonResponse({ error: "template must be a string" }, 400);
  }
  const answers = readPipingRecord(body.answers);
  if (answers === null) {
    return jsonResponse({ error: "answers must be a flat map of primitive values" }, 400);
  }
  const formulas = readStringRecord(body.formulas);
  if (formulas === null) {
    return jsonResponse({ error: "formulas must be a map of expression strings" }, 400);
  }
  const numericFallback = readOptionalNumber(body, "numericFallback");
  const escapeHtmlFlag = readOptionalBoolean(body, "escapeHtml");
  const result = defaultAnswerPipingMathService.renderTemplate(template, {
    answers,
    formulas,
    numericFallback,
    escapeHtml: escapeHtmlFlag,
  });
  return jsonResponse({ result }, 200);
}

function handleCreateRuleAction(tenantId: string, body: Record<string, unknown>): Response {
  const name = readOptionalString(body, "name");
  const expression = readOptionalString(body, "expression");
  const template = readOptionalString(body, "template");
  if (!name || !expression || template === undefined) {
    return jsonResponse({ error: "name, expression, and template are required" }, 400);
  }
  const fallbackValue = readOptionalNumber(body, "fallbackValue");
  const rule = defaultAnswerPipingMathService.createRule(tenantId, {
    name,
    expression,
    template,
    fallbackValue,
  });
  return jsonResponse({ rule }, 201);
}

function handleExecuteRuleAction(tenantId: string, body: Record<string, unknown>): Response {
  const ruleId = readOptionalString(body, "ruleId");
  if (!ruleId) {
    return jsonResponse({ error: "ruleId is required" }, 400);
  }
  const answers = readPipingRecord(body.answers);
  if (answers === null) {
    return jsonResponse({ error: "answers must be a flat map of primitive values" }, 400);
  }
  const outcome = defaultAnswerPipingMathService.executeRuleForTenant(tenantId, ruleId, answers);
  switch (outcome.status) {
    case "not_found":
      return jsonResponse({ error: "Rule not found" }, 404);
    case "forbidden":
      return jsonResponse({ error: "Cross-tenant access denied" }, 403);
    case "ok":
      return jsonResponse(
        {
          rule: outcome.rule,
          evaluation: outcome.evaluation,
          render: outcome.render,
        },
        200
      );
    default:
      return jsonResponse({ error: "Unexpected rule execution state" }, 500);
  }
}

export async function handleGet(request: Request): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return jsonResponse({ error: "Missing x-tenant-id header" }, 401);
  }

  const url = new URL(request.url);
  const requestedTenant = url.searchParams.get("tenantId");
  if (requestedTenant && requestedTenant !== tenantId) {
    return jsonResponse({ error: "Cross-tenant access denied" }, 403);
  }

  const ruleId = url.searchParams.get("ruleId");
  if (!ruleId) {
    const rules = defaultAnswerPipingMathService.listRules(tenantId);
    return jsonResponse({ tenantId, rules }, 200);
  }

  const lookup = defaultAnswerPipingMathService.getRuleForTenant(tenantId, ruleId);
  switch (lookup.status) {
    case "not_found":
      return jsonResponse({ error: "Rule not found" }, 404);
    case "forbidden":
      return jsonResponse({ error: "Cross-tenant access denied" }, 403);
    case "ok":
      return jsonResponse({ rule: lookup.rule }, 200);
    default:
      return jsonResponse({ error: "Unexpected lookup state" }, 500);
  }
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function handlePost(request: Request): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return jsonResponse({ error: "Missing x-tenant-id header" }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: "Request body must be a JSON object" }, 400);
  }

  const bodyTenantId = readOptionalString(body, "tenantId");
  if (bodyTenantId && bodyTenantId !== tenantId) {
    return jsonResponse({ error: "Cross-tenant access denied" }, 403);
  }

  const action = readOptionalString(body, "action") ?? "";
  switch (action) {
    case "evaluate":
      return handleEvaluateAction(body);
    case "render":
      return handleRenderAction(body);
    case "create_rule":
      return handleCreateRuleAction(tenantId, body);
    case "execute_rule":
      return handleExecuteRuleAction(tenantId, body);
    default:
      return jsonResponse({ error: `Unsupported action '${action}'` }, 400);
  }
}
