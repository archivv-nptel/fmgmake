"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type FeatureKey = "f61" | "f62" | "f63" | "f64" | "f65";
type PlatformType = "g2" | "trustpilot" | "app_store" | "google_play";
type InstrumentType = "PHQ-9" | "GAD-7" | "NPS" | "CSAT";
type TicketStatusType = "open" | "in_progress" | "closed";
type QuestionType = "text" | "rating" | "nps" | "single_select" | "multi_select";
type JsonRecord = Record<string, unknown>;

interface FeatureMeta {
  readonly key: FeatureKey;
  readonly code: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
}

const FEATURES: readonly FeatureMeta[] = [
  {
    key: "f61",
    code: "R22-F61",
    slug: "survey-triggered-in-app-review-nudge",
    title: "Review Nudge",
    description: "Configure survey-triggered in-app review prompts for external platforms.",
  },
  {
    key: "f62",
    code: "R22-F62",
    slug: "longitudinal-patient-client-cohort-diff",
    title: "Cohort Diff",
    description: "Track baseline, Day 30, and Day 90 clinical or experience score changes.",
  },
  {
    key: "f63",
    code: "R22-F63",
    slug: "r16-experiment-stratified-sampling",
    title: "Stratified Sampling",
    description: "Assign respondents to experiment arms with target quotas and R16 availability.",
  },
  {
    key: "f64",
    code: "R22-F64",
    slug: "automated-closed-loop-ticket-sla",
    title: "Closed-Loop SLA",
    description: "Link detractor responses to R21 tickets, SLA windows, and resurvey triggers.",
  },
  {
    key: "f65",
    code: "R22-F65",
    slug: "declarative-survey-as-code-gitops-cli",
    title: "Survey GitOps",
    description: "Validate declarative survey schema diffs and optional migration versions.",
  },
];

const PLATFORM_OPTIONS: readonly PlatformType[] = ["g2", "trustpilot", "app_store", "google_play"];
const INSTRUMENT_OPTIONS: readonly InstrumentType[] = ["PHQ-9", "GAD-7", "NPS", "CSAT"];
const TICKET_STATUS_OPTIONS: readonly TicketStatusType[] = ["open", "in_progress", "closed"];
const QUESTION_TYPE_OPTIONS: readonly QuestionType[] = [
  "text",
  "rating",
  "nps",
  "single_select",
  "multi_select",
];

interface F61State {
  readonly campaignKey: string;
  readonly targetPlatform: PlatformType;
  readonly productSlug: string;
  readonly promptCopy: string;
  readonly gatedToPromotersOnly: boolean;
}

interface F62State {
  readonly patientKey: string;
  readonly instrument: InstrumentType;
  readonly baselineScore: string;
  readonly day30Score: string;
  readonly day90Score: string;
  readonly clinicianNotes: string;
  readonly hipaaBaaSigned: boolean;
}

interface F63State {
  readonly experimentKey: string;
  readonly arms: string;
  readonly targetQuotaPerArm: string;
  readonly r16Available: boolean;
  readonly respondentId: string;
  readonly arm: string;
}

interface F64State {
  readonly respondentId: string;
  readonly r21TicketId: string;
  readonly assigneeId: string;
  readonly ticketStatus: TicketStatusType;
  readonly detractorComment: string;
  readonly slaHours: string;
  readonly triggerResurvey: boolean;
}

interface F65State {
  readonly surveySlug: string;
  readonly schemaVersion: string;
  readonly migrationVersion: string;
  readonly prevId: string;
  readonly prevType: QuestionType;
  readonly prevLabel: string;
  readonly nextId: string;
  readonly nextType: QuestionType;
  readonly nextLabel: string;
  readonly nextRequired: boolean;
}

const DEFAULT_F61: F61State = {
  campaignKey: "q2-g2-neutral",
  targetPlatform: "g2",
  productSlug: "fmgmake-platform",
  promptCopy: "Share your honest feedback about your experience on G2.",
  gatedToPromotersOnly: false,
};

const DEFAULT_F62: F62State = {
  patientKey: "pat-2041",
  instrument: "PHQ-9",
  baselineScore: "16",
  day30Score: "10",
  day90Score: "",
  clinicianNotes: "Patient reports improved sleep regularity at Day 30.",
  hipaaBaaSigned: true,
};

const DEFAULT_F63: F63State = {
  experimentKey: "exp-onboarding-v3",
  arms: "control, variant_b",
  targetQuotaPerArm: "100",
  r16Available: true,
  respondentId: "resp-1001",
  arm: "control",
};

const DEFAULT_F64: F64State = {
  respondentId: "resp-detractor-88",
  r21TicketId: "R21-4421",
  assigneeId: "agent-priya",
  ticketStatus: "closed",
  detractorComment: "Export button timed out during Q1 report.",
  slaHours: "12",
  triggerResurvey: true,
};

const DEFAULT_F65: F65State = {
  surveySlug: "checkout-nps",
  schemaVersion: "1.1.0",
  migrationVersion: "",
  prevId: "q1",
  prevType: "nps",
  prevLabel: "How likely to recommend?",
  nextId: "q1",
  nextType: "nps",
  nextLabel: "How likely are you to recommend us?",
  nextRequired: true,
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(record: JsonRecord, key: string): string | null {
  const value = record[key];
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return null;
}

function formatErrorRecord(errorValue: JsonRecord, status: number): string {
  const code = readStringField(errorValue, "code");
  const message = readStringField(errorValue, "message");
  if (code && message) {
    return `[${code}] ${message} (HTTP ${status})`;
  }
  if (message) {
    return `${message} (HTTP ${status})`;
  }
  if (code) {
    return `[${code}] Request failed (HTTP ${status})`;
  }
  return `Request failed (HTTP ${status})`;
}

function parseApiError(payload: unknown, status: number): string {
  if (!isRecord(payload)) {
    return `Request failed (HTTP ${status})`;
  }
  const nestedError = payload.error;
  if (isRecord(nestedError)) {
    return formatErrorRecord(nestedError, status);
  }
  const topMessage = readStringField(payload, "message");
  const topError = readStringField(payload, "error");
  if (topError && topMessage) {
    return `[${topError}] ${topMessage} (HTTP ${status})`;
  }
  if (topMessage) {
    return `${topMessage} (HTTP ${status})`;
  }
  if (topError) {
    return `${topError} (HTTP ${status})`;
  }
  return `Request failed (HTTP ${status})`;
}

function extractItems(payload: unknown): JsonRecord[] {
  if (!isRecord(payload)) {
    return [];
  }
  const candidates = [payload.items, payload.records, payload.data];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.filter(isRecord);
    }
  }
  return [];
}

function extractInspectedRecord(payload: unknown): JsonRecord | null {
  if (!isRecord(payload)) {
    return null;
  }
  if (isRecord(payload.record)) {
    return payload.record;
  }
  if (isRecord(payload.item)) {
    return payload.item;
  }
  if (isRecord(payload.data)) {
    return payload.data;
  }
  return null;
}

function getRecordId(item: JsonRecord): string {
  const id = item.id;
  if (typeof id === "string" || typeof id === "number") {
    return String(id);
  }
  return "";
}

function getRecordTitle(item: JsonRecord): string {
  const keys = ["campaignKey", "patientKey", "experimentKey", "r21TicketId", "surveySlug", "id"];
  for (const key of keys) {
    const val = readStringField(item, key);
    if (val) {
      return val;
    }
  }
  return "Unnamed record";
}

function getRecordStatus(item: JsonRecord): string | null {
  const keys = ["status", "ticketStatus", "targetPlatform", "instrument", "schemaVersion"];
  for (const key of keys) {
    const val = readStringField(item, key);
    if (val) {
      return val;
    }
  }
  return null;
}

function getStatusBadgeClass(status: string): string {
  const normalized = status.toLowerCase();
  if (normalized === "closed" || normalized === "ok" || normalized === "active") {
    return "border-emerald-200 bg-emerald-50 text-emerald-700";
  }
  if (normalized === "in_progress" || normalized === "pending") {
    return "border-amber-200 bg-amber-50 text-amber-700";
  }
  if (normalized === "open" || normalized === "breached" || normalized === "blocked") {
    return "border-rose-200 bg-rose-50 text-rose-700";
  }
  return "border-slate-200 bg-slate-100 text-slate-700";
}

function formatFieldLabel(key: string): string {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function formatDisplayValue(value: unknown): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(formatDisplayValue).join(", ");
  }
  if (isRecord(value)) {
    return Object.entries(value)
      .map(([k, v]) => `${formatFieldLabel(k)}: ${formatDisplayValue(v)}`)
      .join(" | ");
  }
  return String(value);
}

function matchesFilter(item: JsonRecord, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) {
    return true;
  }
  return Object.values(item).some((value) => formatDisplayValue(value).toLowerCase().includes(normalized));
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return parsed;
}

function buildF61Payload(state: F61State): JsonRecord {
  return {
    campaignKey: state.campaignKey.trim(),
    targetPlatform: state.targetPlatform,
    productSlug: state.productSlug.trim(),
    promptCopy: state.promptCopy.trim(),
    gatedToPromotersOnly: state.gatedToPromotersOnly,
  };
}

function buildF62Payload(state: F62State): JsonRecord {
  return {
    patientKey: state.patientKey.trim(),
    instrument: state.instrument,
    baselineScore: Number(state.baselineScore),
    day30Score: parseOptionalNumber(state.day30Score),
    day90Score: parseOptionalNumber(state.day90Score),
    clinicianNotes: state.clinicianNotes,
    hipaaBaaSigned: state.hipaaBaaSigned,
  };
}

function buildF63Payload(state: F63State): JsonRecord {
  const arms = state.arms
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const assignment: JsonRecord = { respondentId: state.respondentId.trim() };
  const trimmedArm = state.arm.trim();
  if (trimmedArm.length > 0) {
    assignment.arm = trimmedArm;
  }
  return {
    experimentKey: state.experimentKey.trim(),
    arms,
    targetQuotaPerArm: Number.parseInt(state.targetQuotaPerArm, 10),
    r16Available: state.r16Available,
    assignments: [assignment],
  };
}

function buildF64Payload(state: F64State): JsonRecord {
  return {
    respondentId: state.respondentId.trim(),
    r21TicketId: state.r21TicketId.trim(),
    assigneeId: state.assigneeId.trim(),
    ticketStatus: state.ticketStatus,
    detractorComment: state.detractorComment.trim(),
    slaHours: Number.parseInt(state.slaHours, 10),
    triggerResurvey: state.triggerResurvey,
  };
}

function buildF65Payload(state: F65State): JsonRecord {
  const previousQuestions: JsonRecord[] = [];
  if (state.prevId.trim().length > 0 && state.prevLabel.trim().length > 0) {
    previousQuestions.push({
      id: state.prevId.trim(),
      type: state.prevType,
      label: state.prevLabel.trim(),
      required: false,
    });
  }
  const payload: JsonRecord = {
    surveySlug: state.surveySlug.trim(),
    schemaVersion: state.schemaVersion.trim(),
    previousQuestions,
    nextQuestions: [
      {
        id: state.nextId.trim(),
        type: state.nextType,
        label: state.nextLabel.trim(),
        required: state.nextRequired,
      },
    ],
  };
  const trimmedMigration = state.migrationVersion.trim();
  if (trimmedMigration.length > 0) {
    payload.migrationVersion = trimmedMigration;
  }
  return payload;
}

async function readJsonSafe(res: Response): Promise<unknown> {
  try {
    return (await res.json()) as unknown;
  } catch {
    return null;
  }
}

function KpiSummaryRow(props: {
  readonly loadedCount: number;
  readonly activeFeature: FeatureMeta;
  readonly workspaceId: string;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Loaded Records</p>
        <p className="mt-1 text-2xl font-semibold text-slate-900">{props.loadedCount}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Active Feature</p>
        <p className="mt-1 text-lg font-semibold text-slate-900">{props.activeFeature.code}</p>
        <p className="truncate text-xs text-slate-500">{props.activeFeature.slug}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Workspace Org ID</p>
        <p className="mt-1 truncate text-sm font-semibold text-slate-900">{props.workspaceId}</p>
      </div>
    </div>
  );
}

function ReviewNudgeForm(props: { readonly value: F61State; readonly onChange: (next: F61State) => void }) {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Campaign Key</span>
        <input
          type="text"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.campaignKey}
          onChange={(e) => onChange({ ...value, campaignKey: e.target.value })}
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Target Platform</span>
        <select
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.targetPlatform}
          onChange={(e) => onChange({ ...value, targetPlatform: e.target.value as PlatformType })}>
          {PLATFORM_OPTIONS.map((platform) => (
            <option key={platform} value={platform}>
              {platform}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Product Slug</span>
        <input
          type="text"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.productSlug}
          onChange={(e) => onChange({ ...value, productSlug: e.target.value })}
        />
      </label>
      <label className="flex items-center gap-2 pt-6 text-sm font-medium text-slate-700">
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-slate-300"
          checked={value.gatedToPromotersOnly}
          onChange={(e) => onChange({ ...value, gatedToPromotersOnly: e.target.checked })}
        />
        Gated to promoters only
      </label>
      <label className="space-y-1 text-sm sm:col-span-2">
        <span className="font-medium text-slate-700">Prompt Copy</span>
        <textarea
          rows={2}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.promptCopy}
          onChange={(e) => onChange({ ...value, promptCopy: e.target.value })}
        />
      </label>
    </div>
  );
}

function LongitudinalDiffForm(props: {
  readonly value: F62State;
  readonly onChange: (next: F62State) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Patient Key</span>
        <input
          type="text"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.patientKey}
          onChange={(e) => onChange({ ...value, patientKey: e.target.value })}
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Instrument</span>
        <select
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.instrument}
          onChange={(e) => onChange({ ...value, instrument: e.target.value as InstrumentType })}>
          {INSTRUMENT_OPTIONS.map((inst) => (
            <option key={inst} value={inst}>
              {inst}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Baseline Score (0–100)</span>
        <input
          type="number"
          min={0}
          max={100}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.baselineScore}
          onChange={(e) => onChange({ ...value, baselineScore: e.target.value })}
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Day 30 Score (optional)</span>
        <input
          type="number"
          min={0}
          max={100}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.day30Score}
          onChange={(e) => onChange({ ...value, day30Score: e.target.value })}
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Day 90 Score (optional)</span>
        <input
          type="number"
          min={0}
          max={100}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.day90Score}
          onChange={(e) => onChange({ ...value, day90Score: e.target.value })}
        />
      </label>
      <label className="flex items-center gap-2 pt-6 text-sm font-medium text-slate-700">
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-slate-300"
          checked={value.hipaaBaaSigned}
          onChange={(e) => onChange({ ...value, hipaaBaaSigned: e.target.checked })}
        />
        HIPAA BAA signed
      </label>
      <label className="space-y-1 text-sm sm:col-span-2">
        <span className="font-medium text-slate-700">Clinician Notes</span>
        <textarea
          rows={2}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.clinicianNotes}
          onChange={(e) => onChange({ ...value, clinicianNotes: e.target.value })}
        />
      </label>
    </div>
  );
}

function ExperimentStratifiedForm(props: {
  readonly value: F63State;
  readonly onChange: (next: F63State) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Experiment Key</span>
        <input
          type="text"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.experimentKey}
          onChange={(e) => onChange({ ...value, experimentKey: e.target.value })}
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Arms (comma-separated)</span>
        <input
          type="text"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.arms}
          onChange={(e) => onChange({ ...value, arms: e.target.value })}
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Target Quota Per Arm</span>
        <input
          type="number"
          min={1}
          max={100000}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.targetQuotaPerArm}
          onChange={(e) => onChange({ ...value, targetQuotaPerArm: e.target.value })}
        />
      </label>
      <label className="flex items-center gap-2 pt-6 text-sm font-medium text-slate-700">
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-slate-300"
          checked={value.r16Available}
          onChange={(e) => onChange({ ...value, r16Available: e.target.checked })}
        />
        R16 service available
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Respondent ID</span>
        <input
          type="text"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.respondentId}
          onChange={(e) => onChange({ ...value, respondentId: e.target.value })}
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Assigned Arm</span>
        <input
          type="text"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.arm}
          onChange={(e) => onChange({ ...value, arm: e.target.value })}
        />
      </label>
    </div>
  );
}

function ClosedLoopSlaForm(props: { readonly value: F64State; readonly onChange: (next: F64State) => void }) {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Respondent ID</span>
        <input
          type="text"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.respondentId}
          onChange={(e) => onChange({ ...value, respondentId: e.target.value })}
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">R21 Ticket ID</span>
        <input
          type="text"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.r21TicketId}
          onChange={(e) => onChange({ ...value, r21TicketId: e.target.value })}
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Assignee ID</span>
        <input
          type="text"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.assigneeId}
          onChange={(e) => onChange({ ...value, assigneeId: e.target.value })}
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Ticket Status</span>
        <select
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.ticketStatus}
          onChange={(e) => onChange({ ...value, ticketStatus: e.target.value as TicketStatusType })}>
          {TICKET_STATUS_OPTIONS.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">SLA Hours (1–168)</span>
        <input
          type="number"
          min={1}
          max={168}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.slaHours}
          onChange={(e) => onChange({ ...value, slaHours: e.target.value })}
        />
      </label>
      <label className="flex items-center gap-2 pt-6 text-sm font-medium text-slate-700">
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-slate-300"
          checked={value.triggerResurvey}
          onChange={(e) => onChange({ ...value, triggerResurvey: e.target.checked })}
        />
        Trigger resurvey when closed
      </label>
      <label className="space-y-1 text-sm sm:col-span-2">
        <span className="font-medium text-slate-700">Detractor Comment</span>
        <textarea
          rows={2}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={value.detractorComment}
          onChange={(e) => onChange({ ...value, detractorComment: e.target.value })}
        />
      </label>
    </div>
  );
}

function SurveyGitopsForm(props: { readonly value: F65State; readonly onChange: (next: F65State) => void }) {
  const { value, onChange } = props;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Survey Slug</span>
          <input
            type="text"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            value={value.surveySlug}
            onChange={(e) => onChange({ ...value, surveySlug: e.target.value })}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Schema Version (semver)</span>
          <input
            type="text"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            value={value.schemaVersion}
            onChange={(e) => onChange({ ...value, schemaVersion: e.target.value })}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Migration Version (optional)</span>
          <input
            type="text"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            value={value.migrationVersion}
            onChange={(e) => onChange({ ...value, migrationVersion: e.target.value })}
          />
        </label>
      </div>

      <fieldset className="rounded-md border border-slate-200 p-3">
        <legend className="px-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">
          Previous Question
        </legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Previous ID</span>
            <input
              type="text"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              value={value.prevId}
              onChange={(e) => onChange({ ...value, prevId: e.target.value })}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Previous Type</span>
            <select
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              value={value.prevType}
              onChange={(e) => onChange({ ...value, prevType: e.target.value as QuestionType })}>
              {QUESTION_TYPE_OPTIONS.map((qType) => (
                <option key={qType} value={qType}>
                  {qType}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Previous Label</span>
            <input
              type="text"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              value={value.prevLabel}
              onChange={(e) => onChange({ ...value, prevLabel: e.target.value })}
            />
          </label>
        </div>
      </fieldset>

      <fieldset className="rounded-md border border-slate-200 p-3">
        <legend className="px-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">
          Next Question
        </legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Next ID</span>
            <input
              type="text"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              value={value.nextId}
              onChange={(e) => onChange({ ...value, nextId: e.target.value })}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Next Type</span>
            <select
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              value={value.nextType}
              onChange={(e) => onChange({ ...value, nextType: e.target.value as QuestionType })}>
              {QUESTION_TYPE_OPTIONS.map((qType) => (
                <option key={qType} value={qType}>
                  {qType}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Next Label</span>
            <input
              type="text"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              value={value.nextLabel}
              onChange={(e) => onChange({ ...value, nextLabel: e.target.value })}
            />
          </label>
          <label className="flex items-center gap-2 pt-6 text-sm font-medium text-slate-700">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-slate-300"
              checked={value.nextRequired}
              onChange={(e) => onChange({ ...value, nextRequired: e.target.checked })}
            />
            Required question
          </label>
        </div>
      </fieldset>
    </div>
  );
}

function RecordDetailCard(props: { readonly record: JsonRecord; readonly onClose: () => void }) {
  const entries = Object.entries(props.record);
  return (
    <div className="rounded-lg border border-slate-300 bg-slate-50 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-slate-900">
          Record Details: {getRecordTitle(props.record)}
        </h4>
        <button
          type="button"
          onClick={props.onClose}
          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100">
          Close
        </button>
      </div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
        {entries.map(([key, value]) => (
          <div key={key} className="border-b border-slate-200 pb-1.5">
            <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">
              {formatFieldLabel(key)}
            </dt>
            <dd className="mt-0.5 text-sm break-words text-slate-900">{formatDisplayValue(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function RecordRow(props: {
  readonly item: JsonRecord;
  readonly busy: boolean;
  readonly onInspect: (id: string) => void;
  readonly onDelete: (id: string) => void;
}) {
  const id = getRecordId(props.item);
  const title = getRecordTitle(props.item);
  const status = getRecordStatus(props.item);
  const badgeClass = status ? getStatusBadgeClass(status) : "";

  return (
    <li className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3 sm:flex-row sm:items-center">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-semibold text-slate-900">{title}</span>
          {status ? (
            <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${badgeClass}`}>
              {status}
            </span>
          ) : null}
        </div>
        <p className="truncate text-xs text-slate-500">ID: {id || "—"}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          disabled={props.busy || id.length === 0}
          onClick={() => props.onInspect(id)}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          Inspect
        </button>
        <button
          type="button"
          disabled={props.busy || id.length === 0}
          onClick={() => props.onDelete(id)}
          className="rounded-md border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50">
          Delete
        </button>
      </div>
    </li>
  );
}

export function Batch13OperationsPanel(props: { readonly workspaceId: string }) {
  const [activeTab, setActiveTab] = useState<FeatureKey>("f61");
  const [f61, setF61] = useState<F61State>(DEFAULT_F61);
  const [f62, setF62] = useState<F62State>(DEFAULT_F62);
  const [f63, setF63] = useState<F63State>(DEFAULT_F63);
  const [f64, setF64] = useState<F64State>(DEFAULT_F64);
  const [f65, setF65] = useState<F65State>(DEFAULT_F65);

  const [records, setRecords] = useState<JsonRecord[]>([]);
  const [inspectedRecord, setInspectedRecord] = useState<JsonRecord | null>(null);
  const [filterQuery, setFilterQuery] = useState<string>("");
  const [statusMessage, setStatusMessage] = useState<string>("Ready");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  const activeFeature = FEATURES.find((feat) => feat.key === activeTab) ?? FEATURES[0];

  const getFeatureMeta = useCallback((tab: FeatureKey): FeatureMeta => {
    return FEATURES.find((feat) => feat.key === tab) ?? FEATURES[0];
  }, []);

  const loadRecords = useCallback(
    async (tab: FeatureKey) => {
      const feature = getFeatureMeta(tab);
      setBusy(true);
      setErrorMessage(null);
      try {
        const res = await fetch(`/api/v2/fmgmake/${feature.slug}`, {
          method: "GET",
          credentials: "include",
          headers: { "x-workspace-org-id": props.workspaceId },
        });
        const payload = await readJsonSafe(res);
        if (!res.ok) {
          setRecords([]);
          setErrorMessage(parseApiError(payload, res.status));
          setStatusMessage(`Load failed (${res.status})`);
          return;
        }
        const loaded = extractItems(payload);
        setRecords(loaded);
        setStatusMessage(`Loaded ${loaded.length} records`);
      } catch {
        setRecords([]);
        setErrorMessage("Network error while loading records.");
        setStatusMessage("Load failed");
      } finally {
        setBusy(false);
      }
    },
    [getFeatureMeta, props.workspaceId]
  );

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadRecords(activeTab);
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [activeTab, loadRecords]);

  function buildActivePayload(): JsonRecord {
    switch (activeTab) {
      case "f61":
        return buildF61Payload(f61);
      case "f62":
        return buildF62Payload(f62);
      case "f63":
        return buildF63Payload(f63);
      case "f64":
        return buildF64Payload(f64);
      case "f65":
        return buildF65Payload(f65);
    }
  }

  async function handleSubmit() {
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/v2/fmgmake/${activeFeature.slug}`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
          "x-workspace-org-id": props.workspaceId,
        },
        body: JSON.stringify(buildActivePayload()),
      });
      const payload = await readJsonSafe(res);
      if (!res.ok) {
        setErrorMessage(parseApiError(payload, res.status));
        setStatusMessage(`Save failed (${res.status})`);
        return;
      }
      setStatusMessage(`Saved ${activeFeature.code} record`);
      await loadRecords(activeTab);
    } catch {
      setErrorMessage("Network error while submitting record.");
      setStatusMessage("Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleInspect(recordId: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const query = new URLSearchParams({ id: recordId }).toString();
      const res = await fetch(`/api/v2/fmgmake/${activeFeature.slug}?${query}`, {
        method: "GET",
        credentials: "include",
        headers: { "x-workspace-org-id": props.workspaceId },
      });
      const payload = await readJsonSafe(res);
      if (!res.ok) {
        setInspectedRecord(null);
        setErrorMessage(parseApiError(payload, res.status));
        return;
      }
      const record = extractInspectedRecord(payload);
      if (!record) {
        setInspectedRecord(null);
        setErrorMessage("Record detail was not returned by the server.");
        return;
      }
      setInspectedRecord(record);
      setStatusMessage(`Inspecting ${recordId}`);
    } catch {
      setErrorMessage("Network error while inspecting record.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(recordId: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/v2/fmgmake/${activeFeature.slug}`, {
        method: "DELETE",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "x-workspace-org-id": props.workspaceId,
        },
        body: JSON.stringify({ id: recordId }),
      });
      const payload = await readJsonSafe(res);
      if (!res.ok) {
        setErrorMessage(parseApiError(payload, res.status));
        setStatusMessage(`Delete failed (${res.status})`);
        return;
      }
      if (inspectedRecord && getRecordId(inspectedRecord) === recordId) {
        setInspectedRecord(null);
      }
      setStatusMessage(`Deleted record ${recordId}`);
      await loadRecords(activeTab);
    } catch {
      setErrorMessage("Network error while deleting record.");
      setStatusMessage("Delete failed");
    } finally {
      setBusy(false);
    }
  }

  const filteredRecords = useMemo(() => {
    return records.filter((item) => matchesFilter(item, filterQuery));
  }, [records, filterQuery]);

  function renderActiveForm() {
    switch (activeTab) {
      case "f61":
        return <ReviewNudgeForm value={f61} onChange={setF61} />;
      case "f62":
        return <LongitudinalDiffForm value={f62} onChange={setF62} />;
      case "f63":
        return <ExperimentStratifiedForm value={f63} onChange={setF63} />;
      case "f64":
        return <ClosedLoopSlaForm value={f64} onChange={setF64} />;
      case "f65":
        return <SurveyGitopsForm value={f65} onChange={setF65} />;
    }
  }

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold text-slate-900">FmgMake Batch 13 Operations</h1>
        <p className="text-sm text-slate-600">
          Structured controls for review nudges, longitudinal diffs, stratified sampling, closed-loop SLAs,
          and survey GitOps schemas.
        </p>
      </header>

      <KpiSummaryRow
        loadedCount={records.length}
        activeFeature={activeFeature}
        workspaceId={props.workspaceId}
      />

      <nav className="flex flex-wrap gap-2" aria-label="Batch 13 Features">
        {FEATURES.map((feat) => {
          const isActive = feat.key === activeTab;
          const buttonClass = isActive
            ? "border-slate-900 bg-slate-900 text-white"
            : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50";
          return (
            <button
              key={feat.key}
              type="button"
              onClick={() => {
                setActiveTab(feat.key);
                setInspectedRecord(null);
                setErrorMessage(null);
              }}
              className={`rounded-md border px-3 py-1.5 text-sm font-medium ${buttonClass}`}>
              {feat.code}: {feat.title}
            </button>
          );
        })}
      </nav>

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {errorMessage}
        </div>
      ) : null}

      <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-col justify-between gap-1 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {activeFeature.code} — {activeFeature.title}
            </h2>
            <p className="text-sm text-slate-600">{activeFeature.description}</p>
          </div>
          <span className="text-xs font-medium text-slate-500">/api/v2/fmgmake/{activeFeature.slug}</span>
        </div>

        {renderActiveForm()}

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSubmit()}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            {busy ? "Working..." : `Submit ${activeFeature.code}`}
          </button>
          <span className="text-sm text-slate-600">{statusMessage}</span>
        </div>
      </div>

      {inspectedRecord ? (
        <RecordDetailCard record={inspectedRecord} onClose={() => setInspectedRecord(null)} />
      ) : null}

      <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <h3 className="text-base font-semibold text-slate-900">
            Persisted Records ({filteredRecords.length})
          </h3>
          <div className="flex items-center gap-2">
            <input
              type="search"
              aria-label="Filter records"
              placeholder="Search records..."
              className="w-56 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void loadRecords(activeTab)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              Refresh
            </button>
          </div>
        </div>

        {filteredRecords.length === 0 ? (
          <p className="text-sm text-slate-500">No matching records stored for this feature.</p>
        ) : (
          <ul className="space-y-2">
            {filteredRecords.map((item) => {
              const rowKey = getRecordId(item) || getRecordTitle(item);
              return (
                <RecordRow
                  key={rowKey}
                  item={item}
                  busy={busy}
                  onInspect={(id) => void handleInspect(id)}
                  onDelete={(id) => void handleDelete(id)}
                />
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
