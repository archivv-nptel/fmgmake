import { InMemoryOnboardingRepository, type OnboardingRepository } from "./repository";
import {
  type CloudEventSink,
  type ImportFormInput,
  type ImportFormResult,
  type ImportSourceFormat,
  type InteractiveTemplate,
  LCP_SLA_THRESHOLD_MS,
  type LcpSlaSummary,
  type LcpTelemetrySample,
  type NormalizedFieldType,
  type NormalizedFormField,
  type NormalizedFormSchema,
  ONBOARDING_CLOUDEVENT_TYPE,
  ONBOARDING_PERSONAS,
  ONBOARDING_STEPS,
  ONBOARDING_TABLE_MODEL,
  type OnboardingCloudEvent,
  type OnboardingCloudEventAction,
  OnboardingDomainError,
  type OnboardingPersona,
  type OnboardingProgressRecord,
  type OnboardingStep,
  type OnboardingTransitionResult,
  type RecordLcpInput,
  type RecordLcpResult,
  type SelectTemplateInput,
  type SelectTemplateResult,
  type StartOnboardingInput,
  type TemplateCatalogQuery,
  type TransitionStepInput,
} from "./types";

const CLOUDEVENT_SOURCE = "/api/v2/fmgmake/zero-friction-importer-interactive-templates" as const;

export const INTERACTIVE_TEMPLATE_CATALOG: readonly InteractiveTemplate[] = [
  {
    templateId: "tpl-saas-demo-qualification",
    name: "SaaS Product Demo & Lead Qualification",
    description:
      "Multi-step interactive lead qualification flow with automatic routing and instant calendar handoff.",
    personas: ["saas_growth", "agency_client"],
    estimatedSetupSeconds: 45,
    interactivePreviewEnabled: true,
    previewAccentColor: "#2563EB",
    tags: ["lead-gen", "b2b", "qualification", "crm"],
    fields: [
      {
        id: "work_email",
        label: "Work Email",
        type: "email",
        required: true,
        placeholder: "alex@company.com",
      },
      {
        id: "team_size",
        label: "Team Size",
        type: "single_select",
        required: true,
        options: ["1-10", "11-50", "51-200", "201+"],
      },
      {
        id: "primary_goal",
        label: "Primary Goal",
        type: "long_text",
        required: false,
        placeholder: "Tell us what you want to automate first",
      },
    ],
  },
  {
    templateId: "tpl-hr-candidate-intake",
    name: "Fast-Track Candidate Application",
    description:
      "Zero-friction recruiting intake form with role matching, availability date, and portfolio capture.",
    personas: ["hr_recruiting"],
    estimatedSetupSeconds: 60,
    interactivePreviewEnabled: true,
    previewAccentColor: "#0D9488",
    tags: ["recruiting", "hiring", "ats", "intake"],
    fields: [
      {
        id: "candidate_name",
        label: "Full Name",
        type: "short_text",
        required: true,
      },
      {
        id: "candidate_email",
        label: "Email Address",
        type: "email",
        required: true,
      },
      {
        id: "earliest_start",
        label: "Earliest Start Date",
        type: "date",
        required: false,
      },
      {
        id: "remote_preference",
        label: "Work Preference",
        type: "single_select",
        required: true,
        options: ["Remote", "Hybrid", "On-site"],
      },
    ],
  },
  {
    templateId: "tpl-product-nps-pulse",
    name: "In-App Product NPS & Feature Pulse",
    description:
      "Lightweight interactive pulse survey built for high response rates and segmented feedback routing.",
    personas: ["product_research", "saas_growth"],
    estimatedSetupSeconds: 30,
    interactivePreviewEnabled: true,
    previewAccentColor: "#7C3AED",
    tags: ["nps", "research", "feedback", "product"],
    fields: [
      {
        id: "nps_score",
        label: "How likely are you to recommend us?",
        type: "rating",
        required: true,
      },
      {
        id: "requested_areas",
        label: "Areas to improve",
        type: "multi_select",
        required: false,
        options: ["Speed", "Templates", "Integrations", "Analytics"],
      },
      {
        id: "open_feedback",
        label: "Additional comments",
        type: "long_text",
        required: false,
      },
    ],
  },
  {
    templateId: "tpl-event-rsvp-check-in",
    name: "Interactive Event RSVP & Session Picker",
    description:
      "Conference and workshop registration with track selection, dietary notes, and instant confirmation.",
    personas: ["event_ops"],
    estimatedSetupSeconds: 50,
    interactivePreviewEnabled: true,
    previewAccentColor: "#EA580C",
    tags: ["events", "rsvp", "registration", "sessions"],
    fields: [
      {
        id: "attendee_name",
        label: "Attendee Name",
        type: "short_text",
        required: true,
      },
      {
        id: "attendee_email",
        label: "Attendee Email",
        type: "email",
        required: true,
      },
      {
        id: "tracks",
        label: "Preferred Tracks",
        type: "multi_select",
        required: true,
        options: ["Keynote", "Engineering", "Design", "Growth"],
      },
    ],
  },
  {
    templateId: "tpl-agency-client-brief",
    name: "Client Discovery & Creative Brief",
    description:
      "Structured onboarding brief for agencies collecting launch dates, scope, and stakeholder sign-off.",
    personas: ["agency_client"],
    estimatedSetupSeconds: 55,
    interactivePreviewEnabled: true,
    previewAccentColor: "#DB2777",
    tags: ["agency", "brief", "client-onboarding", "creative"],
    fields: [
      {
        id: "company_name",
        label: "Company Name",
        type: "short_text",
        required: true,
      },
      {
        id: "target_launch",
        label: "Target Launch Date",
        type: "date",
        required: true,
      },
      {
        id: "requires_copywriting",
        label: "Include copywriting support?",
        type: "boolean",
        required: false,
      },
    ],
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function slugifyId(input: string, index: number): string {
  const normalized = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized.length > 0 ? normalized : `field_${index + 1}`;
}

function mapTypeformType(rawType: string): NormalizedFieldType {
  switch (rawType.toLowerCase()) {
    case "email":
      return "email";
    case "long_text":
      return "long_text";
    case "number":
      return "number";
    case "yes_no":
      return "boolean";
    case "date":
      return "date";
    case "rating":
    case "opinion_scale":
      return "rating";
    case "multiple_choice":
    case "dropdown":
      return "single_select";
    case "checkboxes":
      return "multi_select";
    default:
      return "short_text";
  }
}

function normalizeTypeformPayload(payload: Record<string, unknown>, nowIso: string): NormalizedFormSchema {
  const title = readNonEmptyString(payload["title"]) ?? "Imported Typeform";
  const rawFields = payload["fields"];
  if (!Array.isArray(rawFields) || rawFields.length === 0) {
    throw new OnboardingDomainError(
      "IMPORT_NORMALIZATION_ERROR",
      "Typeform payload must include a non-empty fields array.",
      400
    );
  }

  const fields: NormalizedFormField[] = [];
  const warnings: string[] = [];

  for (let index = 0; index < rawFields.length; index += 1) {
    const item = rawFields[index];
    if (!isRecord(item)) {
      warnings.push(`Skipped non-object Typeform field at index ${index}.`);
      continue;
    }

    const label = readNonEmptyString(item["title"]) ?? `Question ${index + 1}`;
    const id = readNonEmptyString(item["id"]) ?? readNonEmptyString(item["ref"]) ?? slugifyId(label, index);
    const rawType = readNonEmptyString(item["type"]) ?? "short_text";
    const properties = isRecord(item["properties"]) ? item["properties"] : null;
    const allowMultiple = properties !== null && readBoolean(properties["allow_multiple_selection"], false);
    const mappedType: NormalizedFieldType =
      rawType.toLowerCase() === "multiple_choice" && allowMultiple
        ? "multi_select"
        : mapTypeformType(rawType);

    const validations = isRecord(item["validations"]) ? item["validations"] : null;
    const required = validations !== null && readBoolean(validations["required"], false);

    const options: string[] = [];
    if (properties !== null && Array.isArray(properties["choices"])) {
      for (const choice of properties["choices"]) {
        if (isRecord(choice)) {
          const choiceLabel = readNonEmptyString(choice["label"]);
          if (choiceLabel !== null) {
            options.push(choiceLabel);
          }
        }
      }
    }

    const field: NormalizedFormField =
      options.length > 0
        ? { id, label, type: mappedType, required, options }
        : { id, label, type: mappedType, required };
    fields.push(field);
  }

  if (fields.length === 0) {
    throw new OnboardingDomainError(
      "IMPORT_NORMALIZATION_ERROR",
      "Typeform payload contained no valid fields.",
      400
    );
  }

  return {
    title,
    sourceFormat: "typeform",
    fields,
    warnings,
    importedAt: nowIso,
  };
}

function normalizeGoogleFormsPayload(payload: Record<string, unknown>, nowIso: string): NormalizedFormSchema {
  const info = isRecord(payload["info"]) ? payload["info"] : null;
  const title =
    (info ? readNonEmptyString(info["title"]) : null) ??
    readNonEmptyString(payload["title"]) ??
    "Imported Google Form";
  const description = info ? (readNonEmptyString(info["description"]) ?? undefined) : undefined;

  const rawItems = payload["items"];
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new OnboardingDomainError(
      "IMPORT_NORMALIZATION_ERROR",
      "Google Forms payload must include a non-empty items array.",
      400
    );
  }

  const fields: NormalizedFormField[] = [];
  const warnings: string[] = [];

  for (let index = 0; index < rawItems.length; index += 1) {
    const item = rawItems[index];
    if (!isRecord(item)) {
      warnings.push(`Skipped non-object Google Forms item at index ${index}.`);
      continue;
    }

    const label = readNonEmptyString(item["title"]) ?? `Item ${index + 1}`;
    const id = readNonEmptyString(item["itemId"]) ?? slugifyId(label, index);
    const questionItem = isRecord(item["questionItem"]) ? item["questionItem"] : null;
    const question = questionItem && isRecord(questionItem["question"]) ? questionItem["question"] : null;

    if (!question) {
      warnings.push(`Skipped non-question Google Forms item "${label}".`);
      continue;
    }

    const required = readBoolean(question["required"], false);
    let fieldType: NormalizedFieldType = "short_text";
    const options: string[] = [];

    if (isRecord(question["choiceQuestion"])) {
      const choiceQuestion = question["choiceQuestion"];
      const choiceType = readNonEmptyString(choiceQuestion["type"]) ?? "RADIO";
      fieldType = choiceType.toUpperCase() === "CHECKBOX" ? "multi_select" : "single_select";
      if (Array.isArray(choiceQuestion["options"])) {
        for (const opt of choiceQuestion["options"]) {
          if (isRecord(opt)) {
            const val = readNonEmptyString(opt["value"]);
            if (val !== null) {
              options.push(val);
            }
          }
        }
      }
    } else if (isRecord(question["textQuestion"])) {
      fieldType = readBoolean(question["textQuestion"]["paragraph"], false) ? "long_text" : "short_text";
    } else if (isRecord(question["scaleQuestion"])) {
      fieldType = "rating";
    } else if (isRecord(question["dateQuestion"])) {
      fieldType = "date";
    }

    const field: NormalizedFormField =
      options.length > 0
        ? { id, label, type: fieldType, required, options }
        : { id, label, type: fieldType, required };
    fields.push(field);
  }

  if (fields.length === 0) {
    throw new OnboardingDomainError(
      "IMPORT_NORMALIZATION_ERROR",
      "Google Forms payload contained no valid question items.",
      400
    );
  }

  return description !== undefined
    ? {
        title,
        description,
        sourceFormat: "google_forms",
        fields,
        warnings,
        importedAt: nowIso,
      }
    : {
        title,
        sourceFormat: "google_forms",
        fields,
        warnings,
        importedAt: nowIso,
      };
}

function mapJsonSchemaFieldType(schemaProp: Record<string, unknown>): NormalizedFieldType {
  if (Array.isArray(schemaProp["enum"]) && schemaProp["enum"].length > 0) {
    return "single_select";
  }
  const format = readNonEmptyString(schemaProp["format"])?.toLowerCase();
  if (format === "email") {
    return "email";
  }
  if (format === "date" || format === "date-time") {
    return "date";
  }
  const rawType = readNonEmptyString(schemaProp["type"])?.toLowerCase();
  switch (rawType) {
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "array":
      return "multi_select";
    default:
      return "short_text";
  }
}

function normalizeJsonSchemaPayload(payload: Record<string, unknown>, nowIso: string): NormalizedFormSchema {
  const title = readNonEmptyString(payload["title"]) ?? "Imported JSON Schema";
  const description = readNonEmptyString(payload["description"]) ?? undefined;
  const properties = payload["properties"];
  if (!isRecord(properties)) {
    throw new OnboardingDomainError(
      "IMPORT_NORMALIZATION_ERROR",
      "JSON Schema payload must include a properties object.",
      400
    );
  }

  const requiredSet = new Set<string>();
  if (Array.isArray(payload["required"])) {
    for (const key of payload["required"]) {
      const reqKey = readNonEmptyString(key);
      if (reqKey !== null) {
        requiredSet.add(reqKey);
      }
    }
  }

  const fields: NormalizedFormField[] = [];
  const warnings: string[] = [];

  for (const [propKey, propVal] of Object.entries(properties)) {
    if (!isRecord(propVal)) {
      warnings.push(`Skipped non-object JSON Schema property "${propKey}".`);
      continue;
    }

    const label = readNonEmptyString(propVal["title"]) ?? propKey;
    const fieldType = mapJsonSchemaFieldType(propVal);
    const options: string[] = [];
    if (Array.isArray(propVal["enum"])) {
      for (const entry of propVal["enum"]) {
        if (typeof entry === "string" && entry.trim().length > 0) {
          options.push(entry.trim());
        }
      }
    } else if (
      fieldType === "multi_select" &&
      isRecord(propVal["items"]) &&
      Array.isArray(propVal["items"]["enum"])
    ) {
      for (const entry of propVal["items"]["enum"]) {
        if (typeof entry === "string" && entry.trim().length > 0) {
          options.push(entry.trim());
        }
      }
    }

    const field: NormalizedFormField =
      options.length > 0
        ? {
            id: propKey,
            label,
            type: fieldType,
            required: requiredSet.has(propKey),
            options,
          }
        : {
            id: propKey,
            label,
            type: fieldType,
            required: requiredSet.has(propKey),
          };
    fields.push(field);
  }

  if (fields.length === 0) {
    throw new OnboardingDomainError(
      "IMPORT_NORMALIZATION_ERROR",
      "JSON Schema payload contained no valid properties.",
      400
    );
  }

  return description !== undefined
    ? {
        title,
        description,
        sourceFormat: "json_schema",
        fields,
        warnings,
        importedAt: nowIso,
      }
    : {
        title,
        sourceFormat: "json_schema",
        fields,
        warnings,
        importedAt: nowIso,
      };
}

export function normalizeImportedForm(
  sourceFormat: ImportSourceFormat,
  payload: unknown,
  nowIso: string
): NormalizedFormSchema {
  if (!isRecord(payload)) {
    throw new OnboardingDomainError(
      "IMPORT_NORMALIZATION_ERROR",
      "Import payload must be a JSON object.",
      400
    );
  }

  switch (sourceFormat) {
    case "typeform":
      return normalizeTypeformPayload(payload, nowIso);
    case "google_forms":
      return normalizeGoogleFormsPayload(payload, nowIso);
    case "json_schema":
      return normalizeJsonSchemaPayload(payload, nowIso);
    default:
      throw new OnboardingDomainError(
        "IMPORT_NORMALIZATION_ERROR",
        `Unsupported import format: ${String(sourceFormat)}`,
        400
      );
  }
}

export function computeLcpSlaSummary(samples: readonly LcpTelemetrySample[]): LcpSlaSummary {
  if (samples.length === 0) {
    return {
      sampleCount: 0,
      compliantCount: 0,
      violationCount: 0,
      slaThresholdMs: LCP_SLA_THRESHOLD_MS,
      complianceRate: 1,
      averageLcpMs: 0,
      maxLcpMs: 0,
      allWithinSla: true,
    };
  }

  let compliantCount = 0;
  let totalLcpMs = 0;
  let maxLcpMs = 0;

  for (const sample of samples) {
    if (sample.withinSla) {
      compliantCount += 1;
    }
    totalLcpMs += sample.lcpMs;
    if (sample.lcpMs > maxLcpMs) {
      maxLcpMs = sample.lcpMs;
    }
  }

  const sampleCount = samples.length;
  const violationCount = sampleCount - compliantCount;

  return {
    sampleCount,
    compliantCount,
    violationCount,
    slaThresholdMs: LCP_SLA_THRESHOLD_MS,
    complianceRate: Number((compliantCount / sampleCount).toFixed(4)),
    averageLcpMs: Number((totalLcpMs / sampleCount).toFixed(2)),
    maxLcpMs,
    allWithinSla: violationCount === 0,
  };
}

export function isValidOnboardingPersona(value: unknown): value is OnboardingPersona {
  return typeof value === "string" && (ONBOARDING_PERSONAS as readonly string[]).includes(value);
}

export function isValidOnboardingStep(value: unknown): value is OnboardingStep {
  return typeof value === "string" && (ONBOARDING_STEPS as readonly string[]).includes(value);
}

export function isValidImportSourceFormat(value: unknown): value is ImportSourceFormat {
  return value === "typeform" || value === "google_forms" || value === "json_schema";
}

export interface ZeroFrictionOnboardingServiceOptions {
  readonly repository?: OnboardingRepository;
  readonly eventSink?: CloudEventSink;
  readonly clock?: () => Date;
  readonly idGenerator?: () => string;
}

export class ZeroFrictionOnboardingService {
  private readonly repository: OnboardingRepository;
  private readonly eventSink: CloudEventSink | null;
  private readonly clock: () => Date;
  private readonly idGenerator: () => string;
  private readonly emittedEvents: OnboardingCloudEvent[] = [];
  private sequenceCounter = 0;

  constructor(options: ZeroFrictionOnboardingServiceOptions = {}) {
    this.repository = options.repository ?? new InMemoryOnboardingRepository();
    this.eventSink = options.eventSink ?? null;
    this.clock = options.clock ?? (() => new Date());
    this.idGenerator =
      options.idGenerator ??
      (() => {
        this.sequenceCounter += 1;
        return `f19_${this.clock().getTime()}_${this.sequenceCounter}`;
      });
  }

  startSession(input: StartOnboardingInput): OnboardingProgressRecord {
    const organizationId = this.requireNonEmpty(input.organizationId, "organizationId");
    const userId = this.requireNonEmpty(input.userId, "userId");
    if (!isValidOnboardingPersona(input.persona)) {
      throw new OnboardingDomainError(
        "INVALID_INPUT",
        `Unsupported onboarding persona: ${String(input.persona)}.`,
        400
      );
    }

    const sessionId =
      input.sessionId && input.sessionId.trim().length > 0
        ? input.sessionId.trim()
        : `sess_${this.idGenerator()}`;

    const existing = this.repository.findById(organizationId, sessionId);
    if (existing) {
      if (input.idempotencyKey && existing.appliedIdempotencyKeys.includes(input.idempotencyKey)) {
        return existing;
      }
      throw new OnboardingDomainError(
        "INVALID_INPUT",
        `Onboarding session "${sessionId}" already exists for organization "${organizationId}".`,
        409
      );
    }

    const nowIso = this.clock().toISOString();
    const appliedKeys = input.idempotencyKey ? [input.idempotencyKey] : [];
    const record: OnboardingProgressRecord = {
      tableModel: ONBOARDING_TABLE_MODEL,
      sessionId,
      organizationId,
      userId,
      persona: input.persona,
      currentStep: "welcome",
      completedSteps: [],
      importedSchema: null,
      selectedTemplateId: null,
      livePreviewUrl: null,
      activatedFormId: null,
      appliedIdempotencyKeys: appliedKeys,
      lcpSamples: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const saved = this.repository.save(record);
    this.emitCloudEvent(saved, "session_started", {
      userId: saved.userId,
      persona: saved.persona,
    });
    return saved;
  }

  getSession(organizationId: string, sessionId: string): OnboardingProgressRecord {
    const validOrg = this.requireNonEmpty(organizationId, "organizationId");
    const validSession = this.requireNonEmpty(sessionId, "sessionId");
    const record = this.repository.findById(validOrg, validSession);
    if (!record) {
      throw new OnboardingDomainError(
        "NOT_FOUND",
        `Onboarding session "${validSession}" not found for organization "${validOrg}".`,
        404
      );
    }
    return record;
  }

  listSessions(organizationId: string): readonly OnboardingProgressRecord[] {
    const validOrg = this.requireNonEmpty(organizationId, "organizationId");
    return this.repository.listByOrganization(validOrg);
  }

  transitionStep(input: TransitionStepInput): OnboardingTransitionResult {
    if (!isValidOnboardingStep(input.targetStep)) {
      throw new OnboardingDomainError(
        "INVALID_INPUT",
        `Invalid onboarding step: ${String(input.targetStep)}.`,
        400
      );
    }

    const existing = this.getSession(input.organizationId, input.sessionId);

    if (input.idempotencyKey && existing.appliedIdempotencyKeys.includes(input.idempotencyKey)) {
      return {
        record: existing,
        idempotentReplay: true,
        emittedEvent: null,
      };
    }

    if (existing.currentStep === input.targetStep) {
      return {
        record: existing,
        idempotentReplay: true,
        emittedEvent: null,
      };
    }

    const currentIndex = ONBOARDING_STEPS.indexOf(existing.currentStep);
    const targetIndex = ONBOARDING_STEPS.indexOf(input.targetStep);

    if (targetIndex !== currentIndex + 1) {
      throw new OnboardingDomainError(
        "INVALID_TRANSITION",
        `Cannot transition onboarding session from "${existing.currentStep}" to "${input.targetStep}". Expected next step "${ONBOARDING_STEPS[currentIndex + 1] ?? "none"}".`,
        409
      );
    }

    const nowIso = this.clock().toISOString();
    const completedSteps = existing.completedSteps.includes(existing.currentStep)
      ? existing.completedSteps
      : [...existing.completedSteps, existing.currentStep];

    const appliedIdempotencyKeys = input.idempotencyKey
      ? [...existing.appliedIdempotencyKeys, input.idempotencyKey]
      : existing.appliedIdempotencyKeys;

    const livePreviewUrl =
      input.targetStep === "live_preview"
        ? `https://preview.fmgmake.internal/${existing.organizationId}/${existing.sessionId}`
        : existing.livePreviewUrl;

    const activatedFormId =
      input.targetStep === "activated" ? `form_${this.idGenerator()}` : existing.activatedFormId;

    const updated = this.repository.save({
      ...existing,
      currentStep: input.targetStep,
      completedSteps: input.targetStep === "activated" ? [...completedSteps, "activated"] : completedSteps,
      livePreviewUrl,
      activatedFormId,
      appliedIdempotencyKeys,
      updatedAt: nowIso,
    });

    const action: OnboardingCloudEventAction =
      input.targetStep === "activated" ? "onboarding_activated" : "step_transitioned";

    const emittedEvent = this.emitCloudEvent(updated, action, {
      fromStep: existing.currentStep,
      toStep: input.targetStep,
      livePreviewUrl: updated.livePreviewUrl,
      activatedFormId: updated.activatedFormId,
    });

    return {
      record: updated,
      idempotentReplay: false,
      emittedEvent,
    };
  }

  importForm(input: ImportFormInput): ImportFormResult {
    if (!isValidImportSourceFormat(input.sourceFormat)) {
      throw new OnboardingDomainError(
        "INVALID_INPUT",
        `Unsupported import source format: ${String(input.sourceFormat)}.`,
        400
      );
    }

    const existing = this.getSession(input.organizationId, input.sessionId);

    if (
      input.idempotencyKey &&
      existing.appliedIdempotencyKeys.includes(input.idempotencyKey) &&
      existing.importedSchema !== null
    ) {
      return {
        record: existing,
        schema: existing.importedSchema,
        idempotentReplay: true,
        emittedEvent: null,
      };
    }

    if (existing.currentStep !== "welcome" && existing.currentStep !== "source_import") {
      throw new OnboardingDomainError(
        "INVALID_TRANSITION",
        `Form import is only allowed during "welcome" or "source_import", not "${existing.currentStep}".`,
        409
      );
    }

    const nowIso = this.clock().toISOString();
    const schema = normalizeImportedForm(input.sourceFormat, input.payload, nowIso);

    const completedSteps = existing.completedSteps.includes("welcome")
      ? existing.completedSteps
      : [...existing.completedSteps, "welcome" as const];

    const appliedIdempotencyKeys = input.idempotencyKey
      ? [...existing.appliedIdempotencyKeys, input.idempotencyKey]
      : existing.appliedIdempotencyKeys;

    const updated = this.repository.save({
      ...existing,
      currentStep: "source_import",
      completedSteps,
      importedSchema: schema,
      appliedIdempotencyKeys,
      updatedAt: nowIso,
    });

    const emittedEvent = this.emitCloudEvent(updated, "form_imported", {
      sourceFormat: schema.sourceFormat,
      title: schema.title,
      fieldCount: schema.fields.length,
      warningCount: schema.warnings.length,
    });

    return {
      record: updated,
      schema,
      idempotentReplay: false,
      emittedEvent,
    };
  }

  listTemplates(query: TemplateCatalogQuery = {}): readonly InteractiveTemplate[] {
    const normalizedSearch = query.search?.trim().toLowerCase() ?? "";

    return INTERACTIVE_TEMPLATE_CATALOG.filter((template) => {
      if (query.persona && !template.personas.includes(query.persona)) {
        return false;
      }
      if (query.interactiveOnly && !template.interactivePreviewEnabled) {
        return false;
      }
      if (normalizedSearch.length > 0) {
        const haystack = [template.name, template.description, ...template.tags].join(" ").toLowerCase();
        if (!haystack.includes(normalizedSearch)) {
          return false;
        }
      }
      return true;
    });
  }

  selectTemplate(input: SelectTemplateInput): SelectTemplateResult {
    const existing = this.getSession(input.organizationId, input.sessionId);
    const templateId = this.requireNonEmpty(input.templateId, "templateId");
    const template = INTERACTIVE_TEMPLATE_CATALOG.find((candidate) => candidate.templateId === templateId);

    if (!template) {
      throw new OnboardingDomainError(
        "TEMPLATE_NOT_FOUND",
        `Interactive template "${templateId}" does not exist.`,
        404
      );
    }

    if (
      input.idempotencyKey &&
      existing.appliedIdempotencyKeys.includes(input.idempotencyKey) &&
      existing.selectedTemplateId === templateId
    ) {
      return {
        record: existing,
        template,
        idempotentReplay: true,
        emittedEvent: null,
      };
    }

    if (existing.currentStep !== "source_import" && existing.currentStep !== "template_select") {
      throw new OnboardingDomainError(
        "INVALID_TRANSITION",
        `Template selection requires step "source_import" or "template_select", not "${existing.currentStep}".`,
        409
      );
    }

    const nowIso = this.clock().toISOString();
    const completedSteps = existing.completedSteps.includes("source_import")
      ? existing.completedSteps
      : [...existing.completedSteps, "source_import" as const];

    const appliedIdempotencyKeys = input.idempotencyKey
      ? [...existing.appliedIdempotencyKeys, input.idempotencyKey]
      : existing.appliedIdempotencyKeys;

    const updated = this.repository.save({
      ...existing,
      currentStep: "template_select",
      completedSteps,
      selectedTemplateId: template.templateId,
      appliedIdempotencyKeys,
      updatedAt: nowIso,
    });

    const emittedEvent = this.emitCloudEvent(updated, "template_selected", {
      templateId: template.templateId,
      templateName: template.name,
      persona: updated.persona,
    });

    return {
      record: updated,
      template,
      idempotentReplay: false,
      emittedEvent,
    };
  }

  recordLcpTelemetry(input: RecordLcpInput): RecordLcpResult {
    if (typeof input.lcpMs !== "number" || !Number.isFinite(input.lcpMs) || input.lcpMs < 0) {
      throw new OnboardingDomainError("INVALID_INPUT", "lcpMs must be a non-negative finite number.", 400);
    }

    const route = this.requireNonEmpty(input.route, "route");
    const existing = this.getSession(input.organizationId, input.sessionId);
    const step = input.step ?? existing.currentStep;
    if (!isValidOnboardingStep(step)) {
      throw new OnboardingDomainError("INVALID_INPUT", `Invalid telemetry step: ${String(step)}.`, 400);
    }

    const nowIso = this.clock().toISOString();
    const sample: LcpTelemetrySample = {
      sampleId: `lcp_${this.idGenerator()}`,
      step,
      lcpMs: input.lcpMs,
      withinSla: input.lcpMs < LCP_SLA_THRESHOLD_MS,
      route,
      recordedAt: nowIso,
    };

    const updated = this.repository.save({
      ...existing,
      lcpSamples: [...existing.lcpSamples, sample],
      updatedAt: nowIso,
    });

    const summary = computeLcpSlaSummary(updated.lcpSamples);
    const emittedEvent = this.emitCloudEvent(updated, "lcp_recorded", {
      sampleId: sample.sampleId,
      lcpMs: sample.lcpMs,
      withinSla: sample.withinSla,
      slaThresholdMs: LCP_SLA_THRESHOLD_MS,
      route: sample.route,
    });

    return {
      record: updated,
      sample,
      summary,
      emittedEvent,
    };
  }

  getLcpSummary(organizationId: string, sessionId: string): LcpSlaSummary {
    const record = this.getSession(organizationId, sessionId);
    return computeLcpSlaSummary(record.lcpSamples);
  }

  getEmittedEvents(organizationId?: string): readonly OnboardingCloudEvent[] {
    if (organizationId === undefined) {
      return [...this.emittedEvents];
    }
    const validOrg = this.requireNonEmpty(organizationId, "organizationId");
    return this.emittedEvents.filter((event) => event.organizationId === validOrg);
  }

  private requireNonEmpty(value: string, fieldName: string): string {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (trimmed.length === 0) {
      throw new OnboardingDomainError("INVALID_INPUT", `${fieldName} must be a non-empty string.`, 400);
    }
    return trimmed;
  }

  private emitCloudEvent(
    record: OnboardingProgressRecord,
    action: OnboardingCloudEventAction,
    details: Readonly<Record<string, unknown>>
  ): OnboardingCloudEvent {
    const event: OnboardingCloudEvent = {
      specversion: "1.0",
      id: `evt_${this.idGenerator()}`,
      type: ONBOARDING_CLOUDEVENT_TYPE,
      source: CLOUDEVENT_SOURCE,
      subject: `${ONBOARDING_TABLE_MODEL}/${record.organizationId}/${record.sessionId}`,
      time: this.clock().toISOString(),
      datacontenttype: "application/json",
      organizationId: record.organizationId,
      data: {
        action,
        sessionId: record.sessionId,
        organizationId: record.organizationId,
        step: record.currentStep,
        details,
      },
    };

    this.emittedEvents.push(event);
    if (this.eventSink) {
      this.eventSink(event);
    }
    return event;
  }
}
