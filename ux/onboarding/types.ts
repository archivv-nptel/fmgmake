export const ONBOARDING_TABLE_MODEL = "fmgmake_onboarding_progress_f19" as const;

export const ONBOARDING_CLOUDEVENT_TYPE =
  "com.meridian.r22.zero_friction_importer_interactive_templates.v1" as const;

export const ONBOARDING_OWNERSHIP = {
  tier: "Core-Unique",
  contract: "internal.core.v1",
  authority: "CANONICAL-OWNER",
  featureId: "R22-F19",
} as const;

export const LCP_SLA_THRESHOLD_MS = 1200 as const;

export const ONBOARDING_STEPS = [
  "welcome",
  "source_import",
  "template_select",
  "live_preview",
  "activated",
] as const;

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const ONBOARDING_PERSONAS = [
  "saas_growth",
  "hr_recruiting",
  "product_research",
  "event_ops",
  "agency_client",
] as const;

export type OnboardingPersona = (typeof ONBOARDING_PERSONAS)[number];

export type ImportSourceFormat = "typeform" | "google_forms" | "json_schema";

export type NormalizedFieldType =
  | "short_text"
  | "long_text"
  | "email"
  | "number"
  | "single_select"
  | "multi_select"
  | "boolean"
  | "date"
  | "rating";

export interface NormalizedFormField {
  readonly id: string;
  readonly label: string;
  readonly type: NormalizedFieldType;
  readonly required: boolean;
  readonly options?: readonly string[];
  readonly placeholder?: string;
}

export interface NormalizedFormSchema {
  readonly title: string;
  readonly description?: string;
  readonly sourceFormat: ImportSourceFormat;
  readonly fields: readonly NormalizedFormField[];
  readonly warnings: readonly string[];
  readonly importedAt: string;
}

export interface InteractiveTemplate {
  readonly templateId: string;
  readonly name: string;
  readonly description: string;
  readonly personas: readonly OnboardingPersona[];
  readonly estimatedSetupSeconds: number;
  readonly interactivePreviewEnabled: boolean;
  readonly previewAccentColor: string;
  readonly tags: readonly string[];
  readonly fields: readonly NormalizedFormField[];
}

export interface LcpTelemetrySample {
  readonly sampleId: string;
  readonly step: OnboardingStep;
  readonly lcpMs: number;
  readonly withinSla: boolean;
  readonly route: string;
  readonly recordedAt: string;
}

export interface LcpSlaSummary {
  readonly sampleCount: number;
  readonly compliantCount: number;
  readonly violationCount: number;
  readonly slaThresholdMs: number;
  readonly complianceRate: number;
  readonly averageLcpMs: number;
  readonly maxLcpMs: number;
  readonly allWithinSla: boolean;
}

export interface OnboardingProgressRecord {
  readonly tableModel: typeof ONBOARDING_TABLE_MODEL;
  readonly sessionId: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly persona: OnboardingPersona;
  readonly currentStep: OnboardingStep;
  readonly completedSteps: readonly OnboardingStep[];
  readonly importedSchema: NormalizedFormSchema | null;
  readonly selectedTemplateId: string | null;
  readonly livePreviewUrl: string | null;
  readonly activatedFormId: string | null;
  readonly appliedIdempotencyKeys: readonly string[];
  readonly lcpSamples: readonly LcpTelemetrySample[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type OnboardingCloudEventAction =
  | "session_started"
  | "step_transitioned"
  | "form_imported"
  | "template_selected"
  | "lcp_recorded"
  | "onboarding_activated";

export interface OnboardingCloudEventData {
  readonly action: OnboardingCloudEventAction;
  readonly sessionId: string;
  readonly organizationId: string;
  readonly step: OnboardingStep;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface OnboardingCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof ONBOARDING_CLOUDEVENT_TYPE;
  readonly source: string;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly organizationId: string;
  readonly data: OnboardingCloudEventData;
}

export type CloudEventSink = (event: OnboardingCloudEvent) => void;

export interface StartOnboardingInput {
  readonly organizationId: string;
  readonly userId: string;
  readonly persona: OnboardingPersona;
  readonly sessionId?: string;
  readonly idempotencyKey?: string;
}

export interface TransitionStepInput {
  readonly organizationId: string;
  readonly sessionId: string;
  readonly targetStep: OnboardingStep;
  readonly idempotencyKey?: string;
}

export interface ImportFormInput {
  readonly organizationId: string;
  readonly sessionId: string;
  readonly sourceFormat: ImportSourceFormat;
  readonly payload: unknown;
  readonly idempotencyKey?: string;
}

export interface SelectTemplateInput {
  readonly organizationId: string;
  readonly sessionId: string;
  readonly templateId: string;
  readonly idempotencyKey?: string;
}

export interface RecordLcpInput {
  readonly organizationId: string;
  readonly sessionId: string;
  readonly lcpMs: number;
  readonly route: string;
  readonly step?: OnboardingStep;
}

export interface TemplateCatalogQuery {
  readonly persona?: OnboardingPersona;
  readonly search?: string;
  readonly interactiveOnly?: boolean;
}

export interface OnboardingTransitionResult {
  readonly record: OnboardingProgressRecord;
  readonly idempotentReplay: boolean;
  readonly emittedEvent: OnboardingCloudEvent | null;
}

export interface ImportFormResult {
  readonly record: OnboardingProgressRecord;
  readonly schema: NormalizedFormSchema;
  readonly idempotentReplay: boolean;
  readonly emittedEvent: OnboardingCloudEvent | null;
}

export interface SelectTemplateResult {
  readonly record: OnboardingProgressRecord;
  readonly template: InteractiveTemplate;
  readonly idempotentReplay: boolean;
  readonly emittedEvent: OnboardingCloudEvent | null;
}

export interface RecordLcpResult {
  readonly record: OnboardingProgressRecord;
  readonly sample: LcpTelemetrySample;
  readonly summary: LcpSlaSummary;
  readonly emittedEvent: OnboardingCloudEvent;
}

export type OnboardingErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "INVALID_TRANSITION"
  | "IMPORT_NORMALIZATION_ERROR"
  | "TEMPLATE_NOT_FOUND"
  | "TENANT_MISMATCH";

export class OnboardingDomainError extends Error {
  readonly code: OnboardingErrorCode;
  readonly statusCode: number;

  constructor(code: OnboardingErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "OnboardingDomainError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
