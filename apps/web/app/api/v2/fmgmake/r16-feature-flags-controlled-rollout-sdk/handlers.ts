import {
  ADAPTER_TIER,
  type AttributeValue,
  CLOUDEVENT_TYPE,
  type ConditionOperator,
  EXPERIMENT_ASSIGNMENTS_TABLE,
  type EvaluationAttributes,
  type ExperimentVariation,
  FlagNotFoundError,
  FlagStoreDegradedError,
  FlagValidationError,
  type FlagValue,
  GrowthBookFlagService,
  MODULE_OWNER,
  MODULE_OWNERSHIP,
  TELEMETRY_CONTRACT,
  type TargetingCondition,
  type TargetingRule,
  type TenantContext,
  TenantIsolationError,
  type TenantRole,
} from "../../../../../../../flags/growthbook/index";

let sharedService = new GrowthBookFlagService();

export function getFlagService(): GrowthBookFlagService {
  return sharedService;
}

export function resetFlagService(): GrowthBookFlagService {
  sharedService = new GrowthBookFlagService();
  return sharedService;
}

function getMetadata(): Record<string, string> {
  return {
    ownership: MODULE_OWNERSHIP,
    contract: TELEMETRY_CONTRACT,
    adapterTier: ADAPTER_TIER,
    owner: MODULE_OWNER,
    table: EXPERIMENT_ASSIGNMENTS_TABLE,
    cloudEventType: CLOUDEVENT_TYPE,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTenantRole(value: unknown): value is TenantRole {
  return (
    value === "flag_admin" || value === "flag_editor" || value === "flag_reader" || value === "sdk_evaluator"
  );
}

function isConditionOperator(value: unknown): value is ConditionOperator {
  return (
    value === "eq" ||
    value === "neq" ||
    value === "in" ||
    value === "not_in" ||
    value === "contains" ||
    value === "gt" ||
    value === "gte" ||
    value === "lt" ||
    value === "lte" ||
    value === "exists"
  );
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isAttributeValue(value: unknown): value is AttributeValue {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    isStringArray(value)
  );
}

function isFlagValue(value: unknown): value is FlagValue {
  return (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    typeof value === "number" ||
    isRecord(value)
  );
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

function parseAttributes(raw: unknown): EvaluationAttributes | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const attributes: EvaluationAttributes = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isAttributeValue(value)) {
      attributes[key] = value;
    }
  }
  return attributes;
}

function parseVariations(raw: unknown): readonly ExperimentVariation[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const parsed: ExperimentVariation[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    const key = readOptionalString(item, "key");
    const weight = readOptionalNumber(item, "weight");
    const value = item["value"];
    if (key !== undefined && weight !== undefined && isFlagValue(value)) {
      parsed.push({ key, value, weight });
    }
  }
  return parsed;
}

function parseConditions(raw: unknown): readonly TargetingCondition[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const conditions: TargetingCondition[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    const attribute = readOptionalString(item, "attribute");
    const operator = item["operator"];
    const rawValue = item["value"];
    if (attribute !== undefined && isConditionOperator(operator)) {
      conditions.push({
        attribute,
        operator,
        value: isAttributeValue(rawValue) ? rawValue : undefined,
      });
    }
  }
  return conditions;
}

function parseRules(raw: unknown): readonly TargetingRule[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const rules: TargetingRule[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    const id = readOptionalString(item, "id");
    const rolloutPercentage = readOptionalNumber(item, "rolloutPercentage");
    if (id === undefined || rolloutPercentage === undefined) {
      continue;
    }
    const rawValue = item["value"];
    rules.push({
      id,
      description: readOptionalString(item, "description"),
      conditions: parseConditions(item["conditions"]),
      rolloutPercentage,
      value: isFlagValue(rawValue) ? rawValue : undefined,
      experimentKey: readOptionalString(item, "experimentKey"),
      variations: parseVariations(item["variations"]),
    });
  }
  return rules;
}

function parseTenantContext(request: Request): TenantContext {
  const url = new URL(request.url);
  const tenantId = request.headers.get("x-tenant-id") ?? url.searchParams.get("tenantId") ?? "";
  const actorId = request.headers.get("x-actor-id") ?? url.searchParams.get("actorId") ?? "anonymous";
  const rawRole = request.headers.get("x-actor-role") ?? url.searchParams.get("role") ?? "sdk_evaluator";

  if (tenantId.trim().length === 0) {
    throw new FlagValidationError("Missing required x-tenant-id header.");
  }
  if (!isTenantRole(rawRole)) {
    throw new FlagValidationError(`Unsupported x-actor-role "${rawRole}".`);
  }
  return { tenantId, actorId, role: rawRole };
}

function mapErrorToResponse(error: unknown): Response {
  if (
    error instanceof TenantIsolationError ||
    error instanceof FlagValidationError ||
    error instanceof FlagNotFoundError ||
    error instanceof FlagStoreDegradedError
  ) {
    return Response.json(
      { error: error.message, code: error.code, metadata: getMetadata() },
      { status: error.statusCode }
    );
  }
  const message = error instanceof Error ? error.message : "Unexpected feature flag error.";
  return Response.json({ error: message, code: "INTERNAL_ERROR", metadata: getMetadata() }, { status: 500 });
}

function handleUpsertAction(
  context: TenantContext,
  body: Record<string, unknown>,
  service: GrowthBookFlagService
): Response {
  const flagKey = readOptionalString(body, "flagKey");
  const defaultValue = body["defaultValue"];
  if (flagKey === undefined || !isFlagValue(defaultValue)) {
    throw new FlagValidationError("upsert_flag requires string flagKey and valid defaultValue.");
  }
  const rawOnValue = body["onValue"];
  const rawKillSwitchValue = body["killSwitchValue"];
  const flag = service.upsertFlag(context, {
    flagKey,
    tenantId: readOptionalString(body, "tenantId"),
    description: readOptionalString(body, "description"),
    enabled: readOptionalBoolean(body, "enabled"),
    killSwitch: readOptionalBoolean(body, "killSwitch"),
    killSwitchValue: isFlagValue(rawKillSwitchValue) ? rawKillSwitchValue : undefined,
    defaultValue,
    onValue: isFlagValue(rawOnValue) ? rawOnValue : undefined,
    rolloutPercentage: readOptionalNumber(body, "rolloutPercentage"),
    hashSeed: readOptionalNumber(body, "hashSeed"),
    hashSalt: readOptionalString(body, "hashSalt"),
    rules: parseRules(body["rules"]),
    experimentKey: readOptionalString(body, "experimentKey"),
    variations: parseVariations(body["variations"]),
  });
  return Response.json({ flag, metadata: getMetadata() }, { status: 201 });
}

function handleEvaluateAction(
  context: TenantContext,
  body: Record<string, unknown>,
  service: GrowthBookFlagService
): Response {
  const flagKey = readOptionalString(body, "flagKey");
  const subjectKey = readOptionalString(body, "subjectKey");
  if (flagKey === undefined || subjectKey === undefined) {
    throw new FlagValidationError("evaluate requires string flagKey and subjectKey.");
  }
  const rawDefault = body["defaultValue"];
  const evaluation = service.evaluateFlag(context, {
    flagKey,
    subjectKey,
    attributes: parseAttributes(body["attributes"]),
    defaultValue: isFlagValue(rawDefault) ? rawDefault : undefined,
    recordAssignment: readOptionalBoolean(body, "recordAssignment"),
  });
  return Response.json({ evaluation, metadata: getMetadata() }, { status: 200 });
}

function handleKillSwitchAction(
  context: TenantContext,
  body: Record<string, unknown>,
  service: GrowthBookFlagService
): Response {
  const flagKey = readOptionalString(body, "flagKey");
  const active = readOptionalBoolean(body, "active");
  if (flagKey === undefined || active === undefined) {
    throw new FlagValidationError("set_kill_switch requires string flagKey and boolean active.");
  }
  const rawKillValue = body["killSwitchValue"];
  const flag = service.setKillSwitch(
    context,
    flagKey,
    active,
    isFlagValue(rawKillValue) ? rawKillValue : undefined
  );
  return Response.json({ flag, metadata: getMetadata() }, { status: 200 });
}

function handleSetOverrideAction(
  context: TenantContext,
  body: Record<string, unknown>,
  service: GrowthBookFlagService
): Response {
  const flagKey = readOptionalString(body, "flagKey");
  const subjectKey = readOptionalString(body, "subjectKey");
  const value = body["value"];
  if (flagKey === undefined || subjectKey === undefined || !isFlagValue(value)) {
    throw new FlagValidationError("set_override requires flagKey, subjectKey, and valid value.");
  }
  const flag = service.setForcedOverride(context, flagKey, {
    subjectKey,
    value,
    variationKey: readOptionalString(body, "variationKey"),
    reason: readOptionalString(body, "reason"),
  });
  return Response.json({ flag, metadata: getMetadata() }, { status: 200 });
}

function handleRemoveOverrideAction(
  context: TenantContext,
  body: Record<string, unknown>,
  service: GrowthBookFlagService
): Response {
  const flagKey = readOptionalString(body, "flagKey");
  const subjectKey = readOptionalString(body, "subjectKey");
  if (flagKey === undefined || subjectKey === undefined) {
    throw new FlagValidationError("remove_override requires string flagKey and subjectKey.");
  }
  const flag = service.removeForcedOverride(context, flagKey, subjectKey);
  return Response.json({ flag, metadata: getMetadata() }, { status: 200 });
}

function handleDegradedModeAction(
  context: TenantContext,
  body: Record<string, unknown>,
  service: GrowthBookFlagService
): Response {
  if (context.role !== "flag_admin") {
    throw new TenantIsolationError(`Role "${context.role}" is not authorized to toggle degraded mode.`);
  }
  const degraded = readOptionalBoolean(body, "degraded");
  if (degraded === undefined) {
    throw new FlagValidationError("set_degraded requires boolean degraded.");
  }
  service.setStoreDegraded(degraded);
  return Response.json({ degraded: service.isStoreDegraded(), metadata: getMetadata() }, { status: 200 });
}

function dispatchPostAction(
  action: string,
  context: TenantContext,
  body: Record<string, unknown>,
  service: GrowthBookFlagService
): Response {
  switch (action) {
    case "upsert_flag":
      return handleUpsertAction(context, body, service);
    case "evaluate":
      return handleEvaluateAction(context, body, service);
    case "set_kill_switch":
      return handleKillSwitchAction(context, body, service);
    case "set_override":
      return handleSetOverrideAction(context, body, service);
    case "remove_override":
      return handleRemoveOverrideAction(context, body, service);
    case "set_degraded":
      return handleDegradedModeAction(context, body, service);
    default:
      throw new FlagValidationError(`Unsupported action "${action}".`);
  }
}

export async function handleGet(request: Request): Promise<Response> {
  try {
    const context = parseTenantContext(request);
    const service = getFlagService();
    const url = new URL(request.url);
    const view = url.searchParams.get("view") ?? "flags";

    if (view === "sla") {
      return Response.json({ sla: service.getSlaSnapshot(), metadata: getMetadata() }, { status: 200 });
    }
    if (view === "events") {
      return Response.json(
        {
          events: service.getCloudEvents(context.tenantId),
          metadata: getMetadata(),
        },
        { status: 200 }
      );
    }
    if (view === "assignments") {
      const assignments = service.listAssignments(context, {
        flagKey: url.searchParams.get("flagKey") ?? undefined,
        experimentKey: url.searchParams.get("experimentKey") ?? undefined,
        subjectKey: url.searchParams.get("subjectKey") ?? undefined,
      });
      return Response.json({ assignments, metadata: getMetadata() }, { status: 200 });
    }

    const flagKey = url.searchParams.get("flagKey");
    if (flagKey !== null && flagKey.length > 0) {
      const flag = service.getFlag(context, flagKey);
      if (flag === undefined) {
        throw new FlagNotFoundError(flagKey);
      }
      return Response.json({ flag, metadata: getMetadata() }, { status: 200 });
    }

    return Response.json(
      {
        flags: service.listFlags(context),
        degraded: service.isStoreDegraded(),
        metadata: getMetadata(),
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    return mapErrorToResponse(error);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  try {
    const context = parseTenantContext(request);
    let parsed: unknown;
    try {
      parsed = await request.json();
    } catch {
      throw new FlagValidationError("Request body must be valid JSON.");
    }
    if (!isRecord(parsed)) {
      throw new FlagValidationError("Request body must be a JSON object.");
    }
    const action = readOptionalString(parsed, "action");
    if (action === undefined) {
      throw new FlagValidationError("Request body must include string action.");
    }
    return dispatchPostAction(action, context, parsed, getFlagService());
  } catch (error: unknown) {
    return mapErrorToResponse(error);
  }
}
