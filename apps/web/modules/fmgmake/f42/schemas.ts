import { z } from "zod";

export const BATCH9_CONTRACTS = {
  f41: {
    featureId: "R22-F41",
    contractOwner: "Issue-8",
    contractVersion: "internal.analytics.v1",
    cloudEventType: "com.meridian.r22.key_driver_econometric_nps_regression.v1",
    routeSlug: "key-driver-econometric-nps-regression",
    tableName: "fmgmake_nps_driver_runs_f41",
    slaDesc: "R^2 > 0.75 driver fit with small-N confidence band warning",
  },
  f42: {
    featureId: "R22-F42",
    contractOwner: "Issue-8",
    contractVersion: "internal.intake.v1",
    cloudEventType: "com.meridian.r22.partial_submission_recovery_resume.v1",
    routeSlug: "partial-submission-recovery-resume",
    tableName: "fmgmake_partial_submissions_f42",
    slaDesc: "AES-256-GCM encrypted autosave with 14-day TTL expiry",
  },
  f43: {
    featureId: "R22-F43",
    contractOwner: "Issue-8",
    contractVersion: "internal.events.v1",
    cloudEventType: "com.meridian.r22.r07_behavioral_event_trigger_bridge.v1",
    routeSlug: "r07-behavioral-event-trigger-bridge",
    tableName: "fmgmake_behavioral_event_triggers_f43",
    slaDesc: "< 20ms event-to-prompt with client cooldown cap",
  },
  f44: {
    featureId: "R22-F44",
    contractOwner: "Issue-8",
    contractVersion: "internal.metering.v1",
    cloudEventType: "com.meridian.r22.zero_mtu_fair_volume_metering_core.v1",
    routeSlug: "zero-mtu-fair-volume-metering-core",
    tableName: "fmgmake_fair_volume_ledger_f44",
    slaDesc: "Zero MTU overage bills with F14 bot-shield pre-filter",
  },
  f45: {
    featureId: "R22-F45",
    contractOwner: "Issue-8",
    contractVersion: "internal.conversational.v1",
    cloudEventType: "com.meridian.r22.adaptive_conversational_form_mode.v1",
    routeSlug: "adaptive-conversational-form-mode",
    tableName: "fmgmake_conversational_form_sessions_f45",
    slaDesc: "Slot-filling FSM with hard max-2-turn cap",
  },
} as const;

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: TData;
}

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(128).optional(),
  id: z.string().min(1).max(128).optional(),
});

export const f41NpsRegressionInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  runId: z
    .string()
    .min(3)
    .max(128)
    .regex(/^[a-zA-Z0-9._-]+$/),
  surveyId: z.string().min(2).max(128),
  sampleSize: z.number().int().min(1).max(1_000_000),
  drivers: z
    .array(
      z.object({
        factor: z.string().min(2).max(80),
        correlation: z.number().min(-1).max(1),
        varianceShare: z.number().min(0).max(1),
      })
    )
    .min(1)
    .max(12),
});

export type F41NpsRegressionInput = z.infer<typeof f41NpsRegressionInputSchema>;

export const f42PartialSubmissionInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  action: z.enum(["save", "resume"]).default("save"),
  formId: z.string().min(2).max(128),
  draftPayloadJson: z.string().min(2).max(32_768).optional(),
  currentPage: z.number().int().min(1).max(50).default(1),
  totalPages: z.number().int().min(1).max(50).default(5),
  ttlDays: z.number().int().min(1).max(14).default(14),
  resumeToken: z.string().min(16).max(256).optional(),
});

export type F42PartialSubmissionInput = z.infer<typeof f42PartialSubmissionInputSchema>;

export const f43BehavioralTriggerInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  eventName: z.string().min(2).max(120),
  sessionKey: z.string().min(3).max(128),
  surveyId: z.string().min(2).max(128),
  cooldownSeconds: z.number().int().min(10).max(86_400).default(300),
  promptSummary: z.string().min(2).max(240).default("In-app behavioral prompt"),
});

export type F43BehavioralTriggerInput = z.infer<typeof f43BehavioralTriggerInputSchema>;

export const f44FairVolumeMeterInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  billingPeriod: z.string().regex(/^\d{4}-\d{2}$/),
  submittedResponses: z.number().int().min(0).max(10_000_000),
  botFilteredResponses: z.number().int().min(0).max(10_000_000).default(0),
});

export type F44FairVolumeMeterInput = z.infer<typeof f44FairVolumeMeterInputSchema>;

export const f45ConversationalFormInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  respondentId: z.string().min(3).max(128),
  formId: z.string().min(2).max(128),
  slotKey: z.string().min(2).max(80),
  userUtterance: z.string().min(1).max(2_000),
  expectedPattern: z.enum(["email", "number", "text"]).default("text"),
});

export type F45ConversationalFormInput = z.infer<typeof f45ConversationalFormInputSchema>;
