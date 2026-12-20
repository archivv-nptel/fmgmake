"use client";

import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { BATCH9_CONTRACTS } from "./schemas";

type FeatureTabKey = "f41" | "f42" | "f43" | "f44" | "f45";

type RecordData = Record<string, unknown>;

interface FeatureTabMeta {
  readonly key: FeatureTabKey;
  readonly label: string;
  readonly featureId: string;
  readonly contractVersion: string;
  readonly slug: string;
  readonly slaDesc: string;
}

interface F41FormState {
  readonly runId: string;
  readonly surveyId: string;
  readonly sampleSize: string;
  readonly factor: string;
  readonly correlation: string;
  readonly varianceShare: string;
}

interface F42FormState {
  readonly action: "save" | "resume";
  readonly formId: string;
  readonly currentPage: string;
  readonly totalPages: string;
  readonly ttlDays: string;
  readonly draftNote: string;
  readonly resumeToken: string;
}

interface F43FormState {
  readonly eventName: string;
  readonly sessionKey: string;
  readonly surveyId: string;
  readonly cooldownSeconds: string;
  readonly promptSummary: string;
}

interface F44FormState {
  readonly billingPeriod: string;
  readonly submittedResponses: string;
  readonly botFilteredResponses: string;
}

interface F45FormState {
  readonly respondentId: string;
  readonly formId: string;
  readonly slotKey: string;
  readonly userUtterance: string;
  readonly expectedPattern: "email" | "number" | "text";
}

const FEATURE_TABS: readonly FeatureTabMeta[] = [
  {
    key: "f41",
    label: "F41 NPS Regression",
    featureId: BATCH9_CONTRACTS.f41.featureId,
    contractVersion: BATCH9_CONTRACTS.f41.contractVersion,
    slug: BATCH9_CONTRACTS.f41.routeSlug,
    slaDesc: BATCH9_CONTRACTS.f41.slaDesc,
  },
  {
    key: "f42",
    label: "F42 Partial Resume",
    featureId: BATCH9_CONTRACTS.f42.featureId,
    contractVersion: BATCH9_CONTRACTS.f42.contractVersion,
    slug: BATCH9_CONTRACTS.f42.routeSlug,
    slaDesc: BATCH9_CONTRACTS.f42.slaDesc,
  },
  {
    key: "f43",
    label: "F43 Behavioral Trigger",
    featureId: BATCH9_CONTRACTS.f43.featureId,
    contractVersion: BATCH9_CONTRACTS.f43.contractVersion,
    slug: BATCH9_CONTRACTS.f43.routeSlug,
    slaDesc: BATCH9_CONTRACTS.f43.slaDesc,
  },
  {
    key: "f44",
    label: "F44 Zero-MTU Metering",
    featureId: BATCH9_CONTRACTS.f44.featureId,
    contractVersion: BATCH9_CONTRACTS.f44.contractVersion,
    slug: BATCH9_CONTRACTS.f44.routeSlug,
    slaDesc: BATCH9_CONTRACTS.f44.slaDesc,
  },
  {
    key: "f45",
    label: "F45 Conversational Form",
    featureId: BATCH9_CONTRACTS.f45.featureId,
    contractVersion: BATCH9_CONTRACTS.f45.contractVersion,
    slug: BATCH9_CONTRACTS.f45.routeSlug,
    slaDesc: BATCH9_CONTRACTS.f45.slaDesc,
  },
];

const INITIAL_F41: F41FormState = {
  runId: "run_nps_q4_001",
  surveyId: "srv_nps_main",
  sampleSize: "180",
  factor: "onboarding_speed",
  correlation: "0.72",
  varianceShare: "0.45",
};

const INITIAL_F42: F42FormState = {
  action: "save",
  formId: "form_clinical_intake",
  currentPage: "2",
  totalPages: "5",
  ttlDays: "14",
  draftNote: "Step 1 completed, awaiting consent signature",
  resumeToken: "",
};

const INITIAL_F43: F43FormState = {
  eventName: "checkout.completed",
  sessionKey: "sess_usr_42",
  surveyId: "srv_post_checkout",
  cooldownSeconds: "300",
  promptSummary: "Post-checkout satisfaction prompt",
};

const INITIAL_F44: F44FormState = {
  billingPeriod: "2026-12",
  submittedResponses: "1250",
  botFilteredResponses: "50",
};

const INITIAL_F45: F45FormState = {
  respondentId: "resp_user_01",
  formId: "form_lead_intake",
  slotKey: "work_email",
  userUtterance: "My email is ops@example.org",
  expectedPattern: "email",
};

function getTabMeta(key: FeatureTabKey): FeatureTabMeta {
  return FEATURE_TABS.find((tab) => tab.key === key) ?? FEATURE_TABS[0];
}

function isRecord(value: unknown): value is RecordData {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseApiErrorMessage(payload: unknown, fallbackStatus: number): string {
  if (!isRecord(payload)) {
    return `Request failed with HTTP ${String(fallbackStatus)}`;
  }
  const errorValue = payload.error;
  if (typeof errorValue === "string" && errorValue.length > 0) {
    const code = typeof payload.code === "string" ? `[${payload.code}] ` : "";
    return `${code}${errorValue}`;
  }
  if (isRecord(errorValue)) {
    const msg = typeof errorValue.message === "string" ? errorValue.message : "Request rejected";
    const code = typeof errorValue.code === "string" ? `[${errorValue.code}] ` : "";
    return `${code}${msg}`;
  }
  return `Request failed with HTTP ${String(fallbackStatus)}`;
}

function extractRecords(payload: unknown): readonly RecordData[] {
  if (!isRecord(payload)) {
    return [];
  }
  const candidate = payload.items ?? payload.records ?? payload.data;
  if (!Array.isArray(candidate)) {
    return [];
  }
  return candidate.filter((entry): entry is RecordData => isRecord(entry));
}

function extractInspectRecord(payload: unknown): RecordData | null {
  if (!isRecord(payload)) {
    return null;
  }
  if (isRecord(payload.item)) {
    return payload.item;
  }
  if (isRecord(payload.record)) {
    return payload.record;
  }
  if (isRecord(payload.data)) {
    return payload.data;
  }
  return payload;
}

function getRecordId(record: RecordData, index: number): string {
  const idValue = record.id ?? record.runId ?? record.recordId ?? record.sessionKey ?? record.formId;
  if (typeof idValue === "string" && idValue.length > 0) {
    return idValue;
  }
  return `row-${String(index + 1)}`;
}

function getRecordTitle(record: RecordData, fallbackId: string): string {
  const titleCandidate =
    record.runId ??
    record.formId ??
    record.eventName ??
    record.billingPeriod ??
    record.slotKey ??
    record.surveyId;
  if (typeof titleCandidate === "string" && titleCandidate.length > 0) {
    return titleCandidate;
  }
  return fallbackId;
}

function getRecordStatus(record: RecordData): string {
  const statusCandidate = record.status ?? record.state ?? record.decision ?? record.action;
  if (typeof statusCandidate === "string" && statusCandidate.length > 0) {
    return statusCandidate.toUpperCase();
  }
  return "RECORDED";
}

function getStatusBadgeClass(status: string): string {
  if (
    status.includes("ERROR") ||
    status.includes("FAIL") ||
    status.includes("REJECT") ||
    status.includes("EXPIR")
  ) {
    return "inline-flex items-center rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-medium text-rose-800";
  }
  if (
    status.includes("WARN") ||
    status.includes("PEND") ||
    status.includes("COOLDOWN") ||
    status.includes("PARTIAL")
  ) {
    return "inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800";
  }
  return "inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800";
}

function formatFieldValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "—";
  }
  if (typeof value === "string") {
    return value.length > 0 ? value : "—";
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `${String(value.length)} item(s)`;
  }
  return JSON.stringify(value);
}

function formatFieldLabel(key: string): string {
  return key
    .replaceAll("_", " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim();
}

function buildF41Payload(form: F41FormState): RecordData {
  return {
    runId: form.runId.trim(),
    surveyId: form.surveyId.trim(),
    sampleSize: Number.parseInt(form.sampleSize, 10) || 1,
    drivers: [
      {
        factor: form.factor.trim(),
        correlation: Number.parseFloat(form.correlation) || 0,
        varianceShare: Number.parseFloat(form.varianceShare) || 0,
      },
    ],
  };
}

function buildF42Payload(form: F42FormState): RecordData {
  const payload: RecordData = {
    action: form.action,
    formId: form.formId.trim(),
    currentPage: Number.parseInt(form.currentPage, 10) || 1,
    totalPages: Number.parseInt(form.totalPages, 10) || 1,
    ttlDays: Number.parseInt(form.ttlDays, 10) || 14,
  };
  if (form.action === "save") {
    payload.draftPayloadJson = JSON.stringify({ note: form.draftNote.trim() });
  }
  if (form.resumeToken.trim().length > 0) {
    payload.resumeToken = form.resumeToken.trim();
  }
  return payload;
}

function buildF43Payload(form: F43FormState): RecordData {
  return {
    eventName: form.eventName.trim(),
    sessionKey: form.sessionKey.trim(),
    surveyId: form.surveyId.trim(),
    cooldownSeconds: Number.parseInt(form.cooldownSeconds, 10) || 300,
    promptSummary: form.promptSummary.trim(),
  };
}

function buildF44Payload(form: F44FormState): RecordData {
  return {
    billingPeriod: form.billingPeriod.trim(),
    submittedResponses: Number.parseInt(form.submittedResponses, 10) || 0,
    botFilteredResponses: Number.parseInt(form.botFilteredResponses, 10) || 0,
  };
}

function buildF45Payload(form: F45FormState): RecordData {
  return {
    respondentId: form.respondentId.trim(),
    formId: form.formId.trim(),
    slotKey: form.slotKey.trim(),
    userUtterance: form.userUtterance.trim(),
    expectedPattern: form.expectedPattern,
  };
}

function getTabButtonClass(isActive: boolean): string {
  if (isActive) {
    return "rounded-md bg-slate-900 px-3.5 py-2 text-sm font-medium text-white shadow-sm";
  }
  return "rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50";
}

function KpiSummaryRow(props: {
  readonly recordCount: number;
  readonly activeContract: FeatureTabMeta;
  readonly workspaceId: string;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Loaded Records</p>
        <p className="mt-1 text-2xl font-semibold text-slate-900">{String(props.recordCount)}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Active Feature Contract</p>
        <p className="mt-1 text-lg font-semibold text-slate-900">{props.activeContract.featureId}</p>
        <p className="mt-0.5 text-xs text-slate-500">{props.activeContract.contractVersion}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Workspace Org ID</p>
        <p className="mt-1 truncate text-sm font-semibold text-slate-900">{props.workspaceId}</p>
        <p className="mt-0.5 text-xs text-slate-500">Tenant-scoped header active</p>
      </div>
    </div>
  );
}

function F41FormFields(props: {
  readonly value: F41FormState;
  readonly onChange: (next: F41FormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <div>
        <label htmlFor="f41-run-id" className="block text-xs font-medium text-slate-700">
          Run ID
        </label>
        <input
          id="f41-run-id"
          type="text"
          required
          value={value.runId}
          onChange={(e) => onChange({ ...value, runId: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f41-survey-id" className="block text-xs font-medium text-slate-700">
          Survey ID
        </label>
        <input
          id="f41-survey-id"
          type="text"
          required
          value={value.surveyId}
          onChange={(e) => onChange({ ...value, surveyId: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f41-sample-size" className="block text-xs font-medium text-slate-700">
          Sample Size
        </label>
        <input
          id="f41-sample-size"
          type="number"
          min={1}
          max={1000000}
          required
          value={value.sampleSize}
          onChange={(e) => onChange({ ...value, sampleSize: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f41-factor" className="block text-xs font-medium text-slate-700">
          Primary Driver Factor
        </label>
        <input
          id="f41-factor"
          type="text"
          required
          value={value.factor}
          onChange={(e) => onChange({ ...value, factor: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f41-correlation" className="block text-xs font-medium text-slate-700">
          Correlation (-1 to 1)
        </label>
        <input
          id="f41-correlation"
          type="number"
          step="0.01"
          min={-1}
          max={1}
          required
          value={value.correlation}
          onChange={(e) => onChange({ ...value, correlation: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f41-variance-share" className="block text-xs font-medium text-slate-700">
          Variance Share (0 to 1)
        </label>
        <input
          id="f41-variance-share"
          type="number"
          step="0.01"
          min={0}
          max={1}
          required
          value={value.varianceShare}
          onChange={(e) => onChange({ ...value, varianceShare: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
    </div>
  );
}

function F42FormFields(props: {
  readonly value: F42FormState;
  readonly onChange: (next: F42FormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <div>
        <label htmlFor="f42-action" className="block text-xs font-medium text-slate-700">
          Action
        </label>
        <select
          id="f42-action"
          value={value.action}
          onChange={(e) => onChange({ ...value, action: e.target.value === "resume" ? "resume" : "save" })}
          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
          <option value="save">save</option>
          <option value="resume">resume</option>
        </select>
      </div>
      <div>
        <label htmlFor="f42-form-id" className="block text-xs font-medium text-slate-700">
          Form ID
        </label>
        <input
          id="f42-form-id"
          type="text"
          required
          value={value.formId}
          onChange={(e) => onChange({ ...value, formId: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f42-current-page" className="block text-xs font-medium text-slate-700">
          Current Page
        </label>
        <input
          id="f42-current-page"
          type="number"
          min={1}
          max={50}
          required
          value={value.currentPage}
          onChange={(e) => onChange({ ...value, currentPage: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f42-total-pages" className="block text-xs font-medium text-slate-700">
          Total Pages
        </label>
        <input
          id="f42-total-pages"
          type="number"
          min={1}
          max={50}
          required
          value={value.totalPages}
          onChange={(e) => onChange({ ...value, totalPages: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f42-ttl-days" className="block text-xs font-medium text-slate-700">
          TTL Days (1–14)
        </label>
        <input
          id="f42-ttl-days"
          type="number"
          min={1}
          max={14}
          required
          value={value.ttlDays}
          onChange={(e) => onChange({ ...value, ttlDays: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f42-resume-token" className="block text-xs font-medium text-slate-700">
          Resume Token (for resume)
        </label>
        <input
          id="f42-resume-token"
          type="text"
          value={value.resumeToken}
          placeholder="Optional for save, required for resume"
          onChange={(e) => onChange({ ...value, resumeToken: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div className="sm:col-span-2 lg:col-span-3">
        <label htmlFor="f42-draft-note" className="block text-xs font-medium text-slate-700">
          Draft Note (stored internally in encrypted draft payload)
        </label>
        <input
          id="f42-draft-note"
          type="text"
          value={value.draftNote}
          onChange={(e) => onChange({ ...value, draftNote: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
    </div>
  );
}

function F43FormFields(props: {
  readonly value: F43FormState;
  readonly onChange: (next: F43FormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <div>
        <label htmlFor="f43-event-name" className="block text-xs font-medium text-slate-700">
          Event Name
        </label>
        <input
          id="f43-event-name"
          type="text"
          required
          value={value.eventName}
          onChange={(e) => onChange({ ...value, eventName: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f43-session-key" className="block text-xs font-medium text-slate-700">
          Session Key
        </label>
        <input
          id="f43-session-key"
          type="text"
          required
          value={value.sessionKey}
          onChange={(e) => onChange({ ...value, sessionKey: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f43-survey-id" className="block text-xs font-medium text-slate-700">
          Survey ID
        </label>
        <input
          id="f43-survey-id"
          type="text"
          required
          value={value.surveyId}
          onChange={(e) => onChange({ ...value, surveyId: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f43-cooldown" className="block text-xs font-medium text-slate-700">
          Cooldown Seconds
        </label>
        <input
          id="f43-cooldown"
          type="number"
          min={10}
          max={86400}
          required
          value={value.cooldownSeconds}
          onChange={(e) => onChange({ ...value, cooldownSeconds: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor="f43-prompt-summary" className="block text-xs font-medium text-slate-700">
          Prompt Summary
        </label>
        <input
          id="f43-prompt-summary"
          type="text"
          required
          value={value.promptSummary}
          onChange={(e) => onChange({ ...value, promptSummary: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
    </div>
  );
}

function F44FormFields(props: {
  readonly value: F44FormState;
  readonly onChange: (next: F44FormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <div>
        <label htmlFor="f44-billing-period" className="block text-xs font-medium text-slate-700">
          Billing Period (YYYY-MM)
        </label>
        <input
          id="f44-billing-period"
          type="text"
          required
          pattern="\d{4}-\d{2}"
          placeholder="2026-12"
          value={value.billingPeriod}
          onChange={(e) => onChange({ ...value, billingPeriod: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f44-submitted" className="block text-xs font-medium text-slate-700">
          Submitted Responses
        </label>
        <input
          id="f44-submitted"
          type="number"
          min={0}
          max={10000000}
          required
          value={value.submittedResponses}
          onChange={(e) => onChange({ ...value, submittedResponses: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f44-bot-filtered" className="block text-xs font-medium text-slate-700">
          Bot Filtered Responses
        </label>
        <input
          id="f44-bot-filtered"
          type="number"
          min={0}
          max={10000000}
          required
          value={value.botFilteredResponses}
          onChange={(e) => onChange({ ...value, botFilteredResponses: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
    </div>
  );
}

function parseExpectedPattern(raw: string): "email" | "number" | "text" {
  if (raw === "email") {
    return "email";
  }
  if (raw === "number") {
    return "number";
  }
  return "text";
}

function F45FormFields(props: {
  readonly value: F45FormState;
  readonly onChange: (next: F45FormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <div>
        <label htmlFor="f45-respondent-id" className="block text-xs font-medium text-slate-700">
          Respondent ID
        </label>
        <input
          id="f45-respondent-id"
          type="text"
          required
          value={value.respondentId}
          onChange={(e) => onChange({ ...value, respondentId: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f45-form-id" className="block text-xs font-medium text-slate-700">
          Form ID
        </label>
        <input
          id="f45-form-id"
          type="text"
          required
          value={value.formId}
          onChange={(e) => onChange({ ...value, formId: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f45-slot-key" className="block text-xs font-medium text-slate-700">
          Slot Key
        </label>
        <input
          id="f45-slot-key"
          type="text"
          required
          value={value.slotKey}
          onChange={(e) => onChange({ ...value, slotKey: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="f45-expected-pattern" className="block text-xs font-medium text-slate-700">
          Expected Pattern
        </label>
        <select
          id="f45-expected-pattern"
          value={value.expectedPattern}
          onChange={(e) => onChange({ ...value, expectedPattern: parseExpectedPattern(e.target.value) })}
          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
          <option value="email">email</option>
          <option value="number">number</option>
          <option value="text">text</option>
        </select>
      </div>
      <div className="sm:col-span-2">
        <label htmlFor="f45-user-utterance" className="block text-xs font-medium text-slate-700">
          User Utterance
        </label>
        <input
          id="f45-user-utterance"
          type="text"
          required
          value={value.userUtterance}
          onChange={(e) => onChange({ ...value, userUtterance: e.target.value })}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
    </div>
  );
}

function RecordCard(props: {
  readonly record: RecordData;
  readonly index: number;
  readonly busy: boolean;
  readonly onInspect: (recordId: string) => void;
}) {
  const recordId = getRecordId(props.record, props.index);
  const title = getRecordTitle(props.record, recordId);
  const status = getRecordStatus(props.record);
  const previewEntries = Object.entries(props.record).slice(0, 4);

  return (
    <article className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="truncate text-sm font-semibold text-slate-900">{title}</h3>
          <span className={getStatusBadgeClass(status)}>{status}</span>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-600 sm:grid-cols-4">
          {previewEntries.map(([key, value]) => (
            <div key={key} className="min-w-0">
              <dt className="truncate font-medium text-slate-500">{formatFieldLabel(key)}</dt>
              <dd className="truncate text-slate-800">{formatFieldValue(value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          disabled={props.busy}
          onClick={() => props.onInspect(recordId)}
          className="rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50">
          Inspect
        </button>
      </div>
    </article>
  );
}

function InspectDetailCard(props: { readonly record: RecordData; readonly onClose: () => void }) {
  const entries = Object.entries(props.record);
  return (
    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">Inspected Record Details</h3>
        <button
          type="button"
          onClick={props.onClose}
          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
          Close
        </button>
      </div>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {entries.map(([key, value]) => (
          <div key={key} className="rounded-md border border-slate-200 bg-white p-2.5">
            <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">
              {formatFieldLabel(key)}
            </dt>
            <dd className="mt-1 text-sm break-words text-slate-900">{formatFieldValue(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function ActiveFormFields(props: {
  readonly activeTab: FeatureTabKey;
  readonly f41: F41FormState;
  readonly f42: F42FormState;
  readonly f43: F43FormState;
  readonly f44: F44FormState;
  readonly f45: F45FormState;
  readonly setF41: (next: F41FormState) => void;
  readonly setF42: (next: F42FormState) => void;
  readonly setF43: (next: F43FormState) => void;
  readonly setF44: (next: F44FormState) => void;
  readonly setF45: (next: F45FormState) => void;
}) {
  if (props.activeTab === "f41") {
    return <F41FormFields value={props.f41} onChange={props.setF41} />;
  }
  if (props.activeTab === "f42") {
    return <F42FormFields value={props.f42} onChange={props.setF42} />;
  }
  if (props.activeTab === "f43") {
    return <F43FormFields value={props.f43} onChange={props.setF43} />;
  }
  if (props.activeTab === "f44") {
    return <F44FormFields value={props.f44} onChange={props.setF44} />;
  }
  return <F45FormFields value={props.f45} onChange={props.setF45} />;
}

export function Batch9OperationsPanel(props: { readonly workspaceId: string }) {
  const [activeTab, setActiveTab] = useState<FeatureTabKey>("f41");
  const [records, setRecords] = useState<readonly RecordData[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [inspectedRecord, setInspectedRecord] = useState<RecordData | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>("Ready");
  const [busy, setBusy] = useState<boolean>(false);

  const [f41, setF41] = useState<F41FormState>(INITIAL_F41);
  const [f42, setF42] = useState<F42FormState>(INITIAL_F42);
  const [f43, setF43] = useState<F43FormState>(INITIAL_F43);
  const [f44, setF44] = useState<F44FormState>(INITIAL_F44);
  const [f45, setF45] = useState<F45FormState>(INITIAL_F45);

  const currentTab = getTabMeta(activeTab);

  const loadRecords = useCallback(
    async (tabKey: FeatureTabKey) => {
      const meta = getTabMeta(tabKey);
      setBusy(true);
      setErrorMessage(null);
      setStatusMessage(`Loading ${meta.label} records...`);
      try {
        const res = await fetch(`/api/v2/fmgmake/${meta.slug}?limit=25`, {
          method: "GET",
          credentials: "include",
          headers: {
            "x-workspace-org-id": props.workspaceId,
          },
        });
        const data: unknown = await res.json();
        if (!res.ok) {
          setErrorMessage(parseApiErrorMessage(data, res.status));
          setRecords([]);
          setStatusMessage(`Failed to load ${meta.label}`);
          return;
        }
        const parsedRecords = extractRecords(data);
        setRecords(parsedRecords);
        setStatusMessage(`Loaded ${String(parsedRecords.length)} record(s) for ${meta.label}`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Failed to load records";
        setErrorMessage(msg);
        setStatusMessage("Load error");
      } finally {
        setBusy(false);
      }
    },
    [props.workspaceId]
  );

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadRecords(activeTab);
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [activeTab, loadRecords]);

  const buildActivePayload = (): RecordData => {
    if (activeTab === "f41") {
      return buildF41Payload(f41);
    }
    if (activeTab === "f42") {
      return buildF42Payload(f42);
    }
    if (activeTab === "f43") {
      return buildF43Payload(f43);
    }
    if (activeTab === "f44") {
      return buildF44Payload(f44);
    }
    return buildF45Payload(f45);
  };

  const handleSelectTab = (nextKey: FeatureTabKey) => {
    const nextMeta = getTabMeta(nextKey);
    setActiveTab(nextKey);
    setInspectedRecord(null);
    setErrorMessage(null);
    setSearchQuery("");
    setStatusMessage(`Switched to ${nextMeta.label}`);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(`Submitting ${currentTab.label}...`);
    try {
      const payload = buildActivePayload();
      const res = await fetch(`/api/v2/fmgmake/${currentTab.slug}`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
          "x-workspace-org-id": props.workspaceId,
        },
        body: JSON.stringify(payload),
      });
      const data: unknown = await res.json();
      if (!res.ok) {
        setErrorMessage(parseApiErrorMessage(data, res.status));
        setStatusMessage(`Submit failed (HTTP ${String(res.status)})`);
        return;
      }
      setInspectedRecord(extractInspectRecord(data));
      setStatusMessage(`${currentTab.label} submitted (HTTP ${String(res.status)})`);
      await loadRecords(activeTab);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Submission failed";
      setErrorMessage(msg);
      setStatusMessage("Submit error");
    } finally {
      setBusy(false);
    }
  };

  const handleInspect = async (recordId: string) => {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(`Inspecting ${recordId}...`);
    try {
      const res = await fetch(`/api/v2/fmgmake/${currentTab.slug}?id=${encodeURIComponent(recordId)}`, {
        method: "GET",
        credentials: "include",
        headers: {
          "x-workspace-org-id": props.workspaceId,
        },
      });
      const data: unknown = await res.json();
      if (!res.ok) {
        setErrorMessage(parseApiErrorMessage(data, res.status));
        setStatusMessage(`Inspect failed (HTTP ${String(res.status)})`);
        return;
      }
      setInspectedRecord(extractInspectRecord(data));
      setStatusMessage(`Inspecting record ${recordId}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Inspect failed";
      setErrorMessage(msg);
      setStatusMessage("Inspect error");
    } finally {
      setBusy(false);
    }
  };

  const filteredRecords = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (query.length === 0) {
      return records;
    }
    return records.filter((record) => JSON.stringify(record).toLowerCase().includes(query));
  }, [records, searchQuery]);

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold text-slate-900">
          FMGMake Batch 9 Operations (R22-F41 to R22-F45)
        </h1>
        <p className="text-sm text-slate-600">{currentTab.slaDesc}</p>
      </header>

      <KpiSummaryRow
        recordCount={records.length}
        activeContract={currentTab}
        workspaceId={props.workspaceId}
      />

      <div role="tablist" aria-label="Batch 9 Features" className="flex flex-wrap gap-2">
        {FEATURE_TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            onClick={() => handleSelectTab(tab.key)}
            className={getTabButtonClass(activeTab === tab.key)}>
            {tab.label}
          </button>
        ))}
      </div>

      {errorMessage !== null && (
        <div
          role="alert"
          className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {errorMessage}
        </div>
      )}

      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">{currentTab.label} Operation</h2>
          <span className="text-xs text-slate-500">/api/v2/fmgmake/{currentTab.slug}</span>
        </div>

        <ActiveFormFields
          activeTab={activeTab}
          f41={f41}
          f42={f42}
          f43={f43}
          f44={f44}
          f45={f45}
          setF41={setF41}
          setF42={setF42}
          setF43={setF43}
          setF44={setF44}
          setF45={setF45}
        />

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            Execute {currentTab.featureId}
          </button>
          <output className="text-xs text-slate-600">{statusMessage}</output>
        </div>
      </form>

      {inspectedRecord !== null && (
        <InspectDetailCard record={inspectedRecord} onClose={() => setInspectedRecord(null)} />
      )}

      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter loaded records..."
            aria-label="Filter loaded records"
            className="w-full max-w-sm rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadRecords(activeTab)}
            className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">
            Refresh
          </button>
        </div>

        {filteredRecords.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-600">
            No records match the current view.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredRecords.map((record, index) => (
              <RecordCard
                key={getRecordId(record, index)}
                record={record}
                index={index}
                busy={busy}
                onInspect={(recordId) => void handleInspect(recordId)}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
