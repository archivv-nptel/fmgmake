"use client";

import { type ChangeEvent, type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { BATCH10_CONTRACTS } from "./schemas";

type FeatureTabKey = "f46" | "f47" | "f48" | "f49" | "f50";
type ComplianceProfile = "esign" | "eidas" | "hipaa";
type SignerRole = "signer" | "approver" | "witness";
type OcrMimeType = "application/pdf" | "image/png" | "image/jpeg";

type GenericRecord = Record<string, unknown>;

interface FeatureTabMeta {
  readonly key: FeatureTabKey;
  readonly label: string;
  readonly shortTitle: string;
  readonly slug: string;
  readonly featureId: string;
  readonly contractVersion: string;
  readonly slaDesc: string;
}

interface F46FormState {
  readonly formId: string;
  readonly submissionId: string;
  readonly complianceProfile: ComplianceProfile;
  readonly documentContent: string;
  readonly signerName: string;
  readonly signerEmail: string;
  readonly signerRole: SignerRole;
  readonly simulateR33Degraded: boolean;
}

interface F47FormState {
  readonly documentName: string;
  readonly mimeType: OcrMimeType;
  readonly payloadBase64: string;
  readonly fieldKey: string;
  readonly fieldValue: string;
  readonly confidence: string;
  readonly simulateOcrDegraded: boolean;
}

interface F48FormState {
  readonly respondentEmail: string;
  readonly accountId: string;
  readonly npsScore: string;
  readonly seatWeight: string;
}

interface F49FormState {
  readonly teamUnitId: string;
  readonly parentUnitId: string;
  readonly respondentCount: string;
  readonly scoreValue: string;
  readonly feedbackNotes: string;
}

interface F50FormState {
  readonly studyId: string;
  readonly featuresCsv: string;
  readonly bestFeature: string;
  readonly worstFeature: string;
}

interface DetailEntry {
  readonly label: string;
  readonly value: string;
}

const FEATURE_TABS: readonly FeatureTabMeta[] = [
  {
    key: "f46",
    label: "F46 E-Sign Envelope",
    shortTitle: "E-Sign Envelope",
    slug: BATCH10_CONTRACTS.f46.routeSlug,
    featureId: BATCH10_CONTRACTS.f46.featureId,
    contractVersion: BATCH10_CONTRACTS.f46.contractVersion,
    slaDesc: BATCH10_CONTRACTS.f46.slaDesc,
  },
  {
    key: "f47",
    label: "F47 OCR Auto-Prefill",
    shortTitle: "OCR Auto-Prefill",
    slug: BATCH10_CONTRACTS.f47.routeSlug,
    featureId: BATCH10_CONTRACTS.f47.featureId,
    contractVersion: BATCH10_CONTRACTS.f47.contractVersion,
    slaDesc: BATCH10_CONTRACTS.f47.slaDesc,
  },
  {
    key: "f48",
    label: "F48 B2B Health Rollup",
    shortTitle: "B2B Health Rollup",
    slug: BATCH10_CONTRACTS.f48.routeSlug,
    featureId: BATCH10_CONTRACTS.f48.featureId,
    contractVersion: BATCH10_CONTRACTS.f48.contractVersion,
    slaDesc: BATCH10_CONTRACTS.f48.slaDesc,
  },
  {
    key: "f49",
    label: "F49 Employee 360 Pulse",
    shortTitle: "Employee 360 Pulse",
    slug: BATCH10_CONTRACTS.f49.routeSlug,
    featureId: BATCH10_CONTRACTS.f49.featureId,
    contractVersion: BATCH10_CONTRACTS.f49.contractVersion,
    slaDesc: BATCH10_CONTRACTS.f49.slaDesc,
  },
  {
    key: "f50",
    label: "F50 MaxDiff Research",
    shortTitle: "MaxDiff Research",
    slug: BATCH10_CONTRACTS.f50.routeSlug,
    featureId: BATCH10_CONTRACTS.f50.featureId,
    contractVersion: BATCH10_CONTRACTS.f50.contractVersion,
    slaDesc: BATCH10_CONTRACTS.f50.slaDesc,
  },
];

const INITIAL_F46: F46FormState = {
  formId: "form_nda_01",
  submissionId: "sub_nda_001",
  complianceProfile: "esign",
  documentContent: "Mutual NDA Agreement v2",
  signerName: "Alice Chen",
  signerEmail: "alice@example.org",
  signerRole: "signer",
  simulateR33Degraded: false,
};

const INITIAL_F47: F47FormState = {
  documentName: "w9-form.pdf",
  mimeType: "application/pdf",
  payloadBase64: "JVBERi0xLjQKJUZNR01BS0U=",
  fieldKey: "legal_name",
  fieldValue: "Acme Corp",
  confidence: "0.96",
  simulateOcrDegraded: false,
};

const INITIAL_F48: F48FormState = {
  respondentEmail: "vp@enterprise.io",
  accountId: "",
  npsScore: "9",
  seatWeight: "20",
};

const INITIAL_F49: F49FormState = {
  teamUnitId: "team_platform_core",
  parentUnitId: "org_engineering",
  respondentCount: "6",
  scoreValue: "4",
  feedbackNotes: "Strong sprint velocity, would appreciate clearer specs",
};

const INITIAL_F50: F50FormState = {
  studyId: "study_q4_pricing",
  featuresCsv: "sso, audit_logs, ai_insights, offline_pwa",
  bestFeature: "sso",
  worstFeature: "offline_pwa",
};

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-slate-500 focus:outline-none";
const LABEL_CLASS = "block text-xs font-medium text-slate-700";

function getTabMeta(key: FeatureTabKey): FeatureTabMeta {
  return FEATURE_TABS.find((tab) => tab.key === key) ?? FEATURE_TABS[0];
}

function isObjectRecord(value: unknown): value is GenericRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractApiError(payload: unknown, fallbackStatus: number): string {
  if (isObjectRecord(payload)) {
    const nestedError = payload.error;
    if (isObjectRecord(nestedError)) {
      const code = typeof nestedError.code === "string" ? nestedError.code : "ERROR";
      const message =
        typeof nestedError.message === "string" ? nestedError.message : `HTTP ${String(fallbackStatus)}`;
      return `${code}: ${message}`;
    }
    if (typeof nestedError === "string" && nestedError.length > 0) {
      const code = typeof payload.code === "string" ? `${payload.code}: ` : "";
      return `${code}${nestedError}`;
    }
  }
  return `Request failed with HTTP ${String(fallbackStatus)}`;
}

function extractRecordList(payload: unknown): GenericRecord[] {
  if (Array.isArray(payload)) {
    return payload.filter(isObjectRecord);
  }
  if (!isObjectRecord(payload)) {
    return [];
  }
  if (Array.isArray(payload.items)) {
    return payload.items.filter(isObjectRecord);
  }
  if (Array.isArray(payload.records)) {
    return payload.records.filter(isObjectRecord);
  }
  if (Array.isArray(payload.data)) {
    return payload.data.filter(isObjectRecord);
  }
  return [];
}

function extractInspectedRecord(payload: unknown): GenericRecord | null {
  if (!isObjectRecord(payload)) {
    return null;
  }
  if (isObjectRecord(payload.item)) {
    return payload.item;
  }
  if (isObjectRecord(payload.record)) {
    return payload.record;
  }
  if (isObjectRecord(payload.data)) {
    return payload.data;
  }
  return payload;
}

function readStringField(record: GenericRecord, keys: readonly string[]): string {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "string" && val.length > 0) {
      return val;
    }
    if (typeof val === "number") {
      return String(val);
    }
  }
  return "—";
}

function getRecordId(record: GenericRecord): string {
  return readStringField(record, ["id", "recordId", "envelopeId", "jobId", "studyId", "submissionId"]);
}

function getRecordTitle(record: GenericRecord): string {
  return readStringField(record, [
    "documentName",
    "formId",
    "studyId",
    "teamUnitId",
    "respondentEmail",
    "accountId",
    "id",
  ]);
}

function getRecordStatus(record: GenericRecord): string {
  const status = readStringField(record, ["status", "state", "complianceProfile", "mimeType"]);
  if (status !== "—") {
    return status;
  }
  return "recorded";
}

function getStatusBadgeClass(status: string): string {
  const lower = status.toLowerCase();
  if (lower.includes("fail") || lower.includes("error") || lower.includes("degrad")) {
    return "inline-flex items-center rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-medium text-rose-800";
  }
  if (lower.includes("pend") || lower.includes("suppress") || lower.includes("warn")) {
    return "inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800";
  }
  return "inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800";
}

function formatDetailValue(value: unknown): string {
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
  if (isObjectRecord(value)) {
    const keys = Object.keys(value);
    return keys.length > 0 ? `Object (${keys.slice(0, 4).join(", ")})` : "Empty object";
  }
  return "—";
}

function buildDetailEntries(record: GenericRecord): DetailEntry[] {
  return Object.entries(record).map(([key, value]) => ({
    label: key,
    value: formatDetailValue(value),
  }));
}

function parseNumberInput(raw: string, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function buildF46Payload(state: F46FormState): GenericRecord {
  return {
    formId: state.formId.trim(),
    submissionId: state.submissionId.trim(),
    complianceProfile: state.complianceProfile,
    documentContent: state.documentContent.trim(),
    signers: [
      {
        name: state.signerName.trim(),
        email: state.signerEmail.trim(),
        role: state.signerRole,
      },
    ],
    simulateR33Degraded: state.simulateR33Degraded,
  };
}

function buildF47Payload(state: F47FormState): GenericRecord {
  const confidence = parseNumberInput(state.confidence, 0.9);
  return {
    documentName: state.documentName.trim(),
    mimeType: state.mimeType,
    payloadBase64: state.payloadBase64.trim(),
    candidateFields: [
      {
        fieldKey: state.fieldKey.trim(),
        value: state.fieldValue,
        confidence: Math.min(1, Math.max(0, confidence)),
      },
    ],
    simulateOcrDegraded: state.simulateOcrDegraded,
  };
}

function buildF48Payload(state: F48FormState): GenericRecord {
  const payload: GenericRecord = {
    respondentEmail: state.respondentEmail.trim(),
    responses: [
      {
        npsScore: Math.round(parseNumberInput(state.npsScore, 9)),
        seatWeight: parseNumberInput(state.seatWeight, 1),
      },
    ],
  };
  const trimmedAccount = state.accountId.trim();
  if (trimmedAccount.length > 0) {
    payload.accountId = trimmedAccount;
  }
  return payload;
}

function buildF49Payload(state: F49FormState): GenericRecord {
  return {
    teamUnitId: state.teamUnitId.trim(),
    parentUnitId: state.parentUnitId.trim(),
    respondentCount: Math.max(1, Math.round(parseNumberInput(state.respondentCount, 5))),
    scores: [Math.min(5, Math.max(1, parseNumberInput(state.scoreValue, 4)))],
    feedbackNotes: state.feedbackNotes.trim(),
  };
}

function buildF50Payload(state: F50FormState): GenericRecord {
  const features = state.featuresCsv
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length >= 2);
  return {
    studyId: state.studyId.trim(),
    features,
    tasks: [
      {
        bestFeature: state.bestFeature.trim(),
        worstFeature: state.worstFeature.trim(),
      },
    ],
  };
}

function F46FormFields(props: {
  readonly state: F46FormState;
  readonly onChange: (next: F46FormState) => void;
}) {
  const { state, onChange } = props;
  const setText =
    (field: "formId" | "submissionId" | "documentContent" | "signerName" | "signerEmail") =>
    (event: ChangeEvent<HTMLInputElement>) => {
      onChange({ ...state, [field]: event.target.value });
    };

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="space-y-1">
        <label htmlFor="f46-form-id" className={LABEL_CLASS}>
          Form ID
        </label>
        <input
          id="f46-form-id"
          value={state.formId}
          onChange={setText("formId")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f46-submission-id" className={LABEL_CLASS}>
          Submission ID
        </label>
        <input
          id="f46-submission-id"
          value={state.submissionId}
          onChange={setText("submissionId")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f46-profile" className={LABEL_CLASS}>
          Compliance Profile
        </label>
        <select
          id="f46-profile"
          value={state.complianceProfile}
          onChange={(e) => onChange({ ...state, complianceProfile: e.target.value as ComplianceProfile })}
          className={INPUT_CLASS}>
          <option value="esign">esign</option>
          <option value="eidas">eidas</option>
          <option value="hipaa">hipaa</option>
        </select>
      </div>
      <div className="space-y-1">
        <label htmlFor="f46-doc-content" className={LABEL_CLASS}>
          Document Content
        </label>
        <input
          id="f46-doc-content"
          value={state.documentContent}
          onChange={setText("documentContent")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f46-signer-name" className={LABEL_CLASS}>
          Primary Signer Name
        </label>
        <input
          id="f46-signer-name"
          value={state.signerName}
          onChange={setText("signerName")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f46-signer-email" className={LABEL_CLASS}>
          Primary Signer Email
        </label>
        <input
          id="f46-signer-email"
          type="email"
          value={state.signerEmail}
          onChange={setText("signerEmail")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f46-signer-role" className={LABEL_CLASS}>
          Primary Signer Role
        </label>
        <select
          id="f46-signer-role"
          value={state.signerRole}
          onChange={(e) => onChange({ ...state, signerRole: e.target.value as SignerRole })}
          className={INPUT_CLASS}>
          <option value="signer">signer</option>
          <option value="approver">approver</option>
          <option value="witness">witness</option>
        </select>
      </div>
      <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={state.simulateR33Degraded}
          onChange={(e) => onChange({ ...state, simulateR33Degraded: e.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Simulate R33 degraded mode
      </label>
    </div>
  );
}

function F47FormFields(props: {
  readonly state: F47FormState;
  readonly onChange: (next: F47FormState) => void;
}) {
  const { state, onChange } = props;
  const setText =
    (field: "documentName" | "payloadBase64" | "fieldKey" | "fieldValue" | "confidence") =>
    (event: ChangeEvent<HTMLInputElement>) => {
      onChange({ ...state, [field]: event.target.value });
    };

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="space-y-1">
        <label htmlFor="f47-doc-name" className={LABEL_CLASS}>
          Document Name
        </label>
        <input
          id="f47-doc-name"
          value={state.documentName}
          onChange={setText("documentName")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f47-mime" className={LABEL_CLASS}>
          MIME Type
        </label>
        <select
          id="f47-mime"
          value={state.mimeType}
          onChange={(e) => onChange({ ...state, mimeType: e.target.value as OcrMimeType })}
          className={INPUT_CLASS}>
          <option value="application/pdf">application/pdf</option>
          <option value="image/png">image/png</option>
          <option value="image/jpeg">image/jpeg</option>
        </select>
      </div>
      <div className="space-y-1 md:col-span-2">
        <label htmlFor="f47-b64" className={LABEL_CLASS}>
          Payload Base64
        </label>
        <input
          id="f47-b64"
          value={state.payloadBase64}
          onChange={setText("payloadBase64")}
          className={`${INPUT_CLASS} font-mono text-xs`}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f47-field-key" className={LABEL_CLASS}>
          Candidate Field Key
        </label>
        <input
          id="f47-field-key"
          value={state.fieldKey}
          onChange={setText("fieldKey")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f47-field-value" className={LABEL_CLASS}>
          Candidate Field Value
        </label>
        <input
          id="f47-field-value"
          value={state.fieldValue}
          onChange={setText("fieldValue")}
          className={INPUT_CLASS}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f47-confidence" className={LABEL_CLASS}>
          Confidence (0..1)
        </label>
        <input
          id="f47-confidence"
          type="number"
          min={0}
          max={1}
          step={0.01}
          value={state.confidence}
          onChange={setText("confidence")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={state.simulateOcrDegraded}
          onChange={(e) => onChange({ ...state, simulateOcrDegraded: e.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Simulate OCR degraded mode
      </label>
    </div>
  );
}

function F48FormFields(props: {
  readonly state: F48FormState;
  readonly onChange: (next: F48FormState) => void;
}) {
  const { state, onChange } = props;
  const setText =
    (field: "respondentEmail" | "accountId" | "npsScore" | "seatWeight") =>
    (event: ChangeEvent<HTMLInputElement>) => {
      onChange({ ...state, [field]: event.target.value });
    };

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="space-y-1">
        <label htmlFor="f48-email" className={LABEL_CLASS}>
          Respondent Email
        </label>
        <input
          id="f48-email"
          type="email"
          value={state.respondentEmail}
          onChange={setText("respondentEmail")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f48-account-id" className={LABEL_CLASS}>
          Account ID (optional)
        </label>
        <input
          id="f48-account-id"
          value={state.accountId}
          onChange={setText("accountId")}
          placeholder="Auto-matched by domain if blank"
          className={INPUT_CLASS}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f48-nps" className={LABEL_CLASS}>
          NPS Score (0..10)
        </label>
        <input
          id="f48-nps"
          type="number"
          min={0}
          max={10}
          step={1}
          value={state.npsScore}
          onChange={setText("npsScore")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f48-weight" className={LABEL_CLASS}>
          Seat Weight
        </label>
        <input
          id="f48-weight"
          type="number"
          min={0.1}
          max={1000}
          step={0.1}
          value={state.seatWeight}
          onChange={setText("seatWeight")}
          className={INPUT_CLASS}
          required
        />
      </div>
    </div>
  );
}

function F49FormFields(props: {
  readonly state: F49FormState;
  readonly onChange: (next: F49FormState) => void;
}) {
  const { state, onChange } = props;
  const setText =
    (field: "teamUnitId" | "parentUnitId" | "respondentCount" | "scoreValue" | "feedbackNotes") =>
    (event: ChangeEvent<HTMLInputElement>) => {
      onChange({ ...state, [field]: event.target.value });
    };

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="space-y-1">
        <label htmlFor="f49-team" className={LABEL_CLASS}>
          Team Unit ID
        </label>
        <input
          id="f49-team"
          value={state.teamUnitId}
          onChange={setText("teamUnitId")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f49-parent" className={LABEL_CLASS}>
          Parent Unit ID
        </label>
        <input
          id="f49-parent"
          value={state.parentUnitId}
          onChange={setText("parentUnitId")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f49-count" className={LABEL_CLASS}>
          Respondent Count
        </label>
        <input
          id="f49-count"
          type="number"
          min={1}
          max={50000}
          step={1}
          value={state.respondentCount}
          onChange={setText("respondentCount")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f49-score" className={LABEL_CLASS}>
          Score Value (1..5)
        </label>
        <input
          id="f49-score"
          type="number"
          min={1}
          max={5}
          step={0.5}
          value={state.scoreValue}
          onChange={setText("scoreValue")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1 md:col-span-2">
        <label htmlFor="f49-notes" className={LABEL_CLASS}>
          Feedback Notes
        </label>
        <input
          id="f49-notes"
          value={state.feedbackNotes}
          onChange={setText("feedbackNotes")}
          className={INPUT_CLASS}
          required
        />
      </div>
    </div>
  );
}

function F50FormFields(props: {
  readonly state: F50FormState;
  readonly onChange: (next: F50FormState) => void;
}) {
  const { state, onChange } = props;
  const setText =
    (field: "studyId" | "featuresCsv" | "bestFeature" | "worstFeature") =>
    (event: ChangeEvent<HTMLInputElement>) => {
      onChange({ ...state, [field]: event.target.value });
    };

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="space-y-1">
        <label htmlFor="f50-study" className={LABEL_CLASS}>
          Study ID
        </label>
        <input
          id="f50-study"
          value={state.studyId}
          onChange={setText("studyId")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f50-features" className={LABEL_CLASS}>
          Features CSV (min 3)
        </label>
        <input
          id="f50-features"
          value={state.featuresCsv}
          onChange={setText("featuresCsv")}
          placeholder="sso, audit_logs, ai_insights"
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f50-best" className={LABEL_CLASS}>
          Best Feature
        </label>
        <input
          id="f50-best"
          value={state.bestFeature}
          onChange={setText("bestFeature")}
          className={INPUT_CLASS}
          required
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="f50-worst" className={LABEL_CLASS}>
          Worst Feature
        </label>
        <input
          id="f50-worst"
          value={state.worstFeature}
          onChange={setText("worstFeature")}
          className={INPUT_CLASS}
          required
        />
      </div>
    </div>
  );
}

function KpiSummaryRow(props: {
  readonly recordCount: number;
  readonly contractLabel: string;
  readonly workspaceId: string;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Loaded Records</p>
        <p className="mt-1 text-2xl font-semibold text-slate-900">{String(props.recordCount)}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Active Feature Contract</p>
        <p className="mt-1 truncate text-sm font-semibold text-slate-900">{props.contractLabel}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Workspace Org ID</p>
        <p className="mt-1 truncate font-mono text-sm font-medium text-slate-900">{props.workspaceId}</p>
      </div>
    </div>
  );
}

function InspectedRecordCard(props: { readonly record: GenericRecord; readonly onClose: () => void }) {
  const entries = buildDetailEntries(props.record);
  return (
    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">
          Inspected Record: {getRecordId(props.record)}
        </h3>
        <button
          type="button"
          onClick={props.onClose}
          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
          Close
        </button>
      </div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        {entries.map((entry) => (
          <div key={entry.label} className="rounded border border-slate-200 bg-white px-3 py-2">
            <dt className="text-[11px] font-medium tracking-wide text-slate-500 uppercase">{entry.label}</dt>
            <dd className="mt-0.5 text-xs font-medium break-all text-slate-900">{entry.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function getTabButtonClass(isActive: boolean): string {
  if (isActive) {
    return "rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white shadow-sm";
  }
  return "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50";
}

export function Batch10OperationsPanel(props: { readonly workspaceId: string }) {
  const [activeTab, setActiveTab] = useState<FeatureTabKey>("f46");
  const [records, setRecords] = useState<readonly GenericRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [inspectedRecord, setInspectedRecord] = useState<GenericRecord | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>("Ready");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  const [f46State, setF46State] = useState<F46FormState>(INITIAL_F46);
  const [f47State, setF47State] = useState<F47FormState>(INITIAL_F47);
  const [f48State, setF48State] = useState<F48FormState>(INITIAL_F48);
  const [f49State, setF49State] = useState<F49FormState>(INITIAL_F49);
  const [f50State, setF50State] = useState<F50FormState>(INITIAL_F50);

  const currentTab = getTabMeta(activeTab);

  const buildPayloadForTab = (tabKey: FeatureTabKey): GenericRecord => {
    if (tabKey === "f46") {
      return buildF46Payload(f46State);
    }
    if (tabKey === "f47") {
      return buildF47Payload(f47State);
    }
    if (tabKey === "f48") {
      return buildF48Payload(f48State);
    }
    if (tabKey === "f49") {
      return buildF49Payload(f49State);
    }
    return buildF50Payload(f50State);
  };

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
          headers: { "x-workspace-org-id": props.workspaceId },
        });
        const data: unknown = await res.json();
        if (!res.ok) {
          setErrorMessage(extractApiError(data, res.status));
          setRecords([]);
          setStatusMessage(`Failed to load ${meta.label} (HTTP ${String(res.status)})`);
          return;
        }
        const items = extractRecordList(data);
        setRecords(items);
        setStatusMessage(`Loaded ${String(items.length)} record(s) for ${meta.featureId}`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Failed to load records";
        setErrorMessage(msg);
        setStatusMessage(msg);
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

  const handleSelectTab = (nextKey: FeatureTabKey) => {
    setActiveTab(nextKey);
    setSearchQuery("");
    setInspectedRecord(null);
    setErrorMessage(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const payload = buildPayloadForTab(activeTab);
    if (activeTab === "f50") {
      const features = Array.isArray(payload.features) ? payload.features : [];
      if (features.length < 3) {
        setErrorMessage("VALIDATION_ERROR: Provide at least 3 comma-separated features.");
        return;
      }
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(`Submitting ${currentTab.label}...`);
    try {
      const res = await fetch(`/api/v2/fmgmake/${currentTab.slug}`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "x-workspace-org-id": props.workspaceId,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify(payload),
      });
      const data: unknown = await res.json();
      if (!res.ok) {
        setErrorMessage(extractApiError(data, res.status));
        setStatusMessage(`POST ${currentTab.slug} failed (HTTP ${String(res.status)})`);
        return;
      }
      const created = extractInspectedRecord(data);
      if (created !== null) {
        setInspectedRecord(created);
      }
      setStatusMessage(`Submitted ${currentTab.featureId} (HTTP ${String(res.status)})`);
      await loadRecords(activeTab);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Request failed";
      setErrorMessage(msg);
      setStatusMessage(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleInspect = async (record: GenericRecord) => {
    const recordId = getRecordId(record);
    if (recordId === "—") {
      setInspectedRecord(record);
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(`Inspecting ${recordId}...`);
    try {
      const url = `/api/v2/fmgmake/${currentTab.slug}?id=${encodeURIComponent(recordId)}`;
      const res = await fetch(url, {
        method: "GET",
        credentials: "include",
        headers: { "x-workspace-org-id": props.workspaceId },
      });
      const data: unknown = await res.json();
      if (!res.ok) {
        setErrorMessage(extractApiError(data, res.status));
        setStatusMessage(`Inspect failed (HTTP ${String(res.status)})`);
        return;
      }
      const detail = extractInspectedRecord(data) ?? record;
      setInspectedRecord(detail);
      setStatusMessage(`Inspecting ${recordId}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to inspect record";
      setErrorMessage(msg);
      setStatusMessage(msg);
    } finally {
      setBusy(false);
    }
  };

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q.length === 0) {
      return records;
    }
    return records.filter((record) => {
      const title = getRecordTitle(record).toLowerCase();
      const id = getRecordId(record).toLowerCase();
      const status = getRecordStatus(record).toLowerCase();
      return title.includes(q) || id.includes(q) || status.includes(q);
    });
  }, [records, searchQuery]);

  const renderActiveFormFields = () => {
    if (activeTab === "f46") {
      return <F46FormFields state={f46State} onChange={setF46State} />;
    }
    if (activeTab === "f47") {
      return <F47FormFields state={f47State} onChange={setF47State} />;
    }
    if (activeTab === "f48") {
      return <F48FormFields state={f48State} onChange={setF48State} />;
    }
    if (activeTab === "f49") {
      return <F49FormFields state={f49State} onChange={setF49State} />;
    }
    return <F50FormFields state={f50State} onChange={setF50State} />;
  };

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold text-slate-900">
          FMGMake Batch 10 Operations (R22-F46 to R22-F50)
        </h1>
        <p className="text-sm text-slate-600">{currentTab.slaDesc}</p>
      </header>

      <KpiSummaryRow
        recordCount={records.length}
        contractLabel={`${currentTab.featureId} · ${currentTab.contractVersion}`}
        workspaceId={props.workspaceId}
      />

      <div role="tablist" aria-label="Batch 10 Features" className="flex flex-wrap gap-2">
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
          className="rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {errorMessage}
        </div>
      )}

      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">{currentTab.shortTitle}</h2>
            <p className="text-xs text-slate-500">POST /api/v2/fmgmake/{currentTab.slug}</p>
          </div>
          <output className="text-xs font-medium text-slate-600">{statusMessage}</output>
        </div>

        {renderActiveFormFields()}

        <div className="flex flex-wrap items-center gap-2 pt-2">
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 disabled:opacity-50">
            Execute {currentTab.featureId}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void loadRecords(activeTab);
            }}
            className="rounded-md border border-slate-300 bg-slate-50 px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50">
            Refresh
          </button>
        </div>
      </form>

      {inspectedRecord !== null && (
        <InspectedRecordCard record={inspectedRecord} onClose={() => setInspectedRecord(null)} />
      )}

      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">
            Records ({String(filteredRecords.length)})
          </h2>
          <div className="flex items-center gap-2">
            <label htmlFor="batch10-search" className="sr-only">
              Filter records
            </label>
            <input
              id="batch10-search"
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Filter by ID, title, or status..."
              className="w-64 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void loadRecords(activeTab);
              }}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              Refresh
            </button>
          </div>
        </div>

        {filteredRecords.length === 0 ? (
          <p className="rounded-md border border-dashed border-slate-200 px-4 py-6 text-center text-sm text-slate-500">
            No matching records found for {currentTab.featureId}.
          </p>
        ) : (
          <ul className="divide-y divide-slate-200 rounded-md border border-slate-200">
            {filteredRecords.map((record, index) => {
              const recordId = getRecordId(record);
              const title = getRecordTitle(record);
              const status = getRecordStatus(record);
              const rowKey = recordId !== "—" ? recordId : `row-${String(index)}`;
              return (
                <li
                  key={rowKey}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-slate-900">{title}</p>
                    <p className="truncate font-mono text-xs text-slate-500">{recordId}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={getStatusBadgeClass(status)}>{status}</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void handleInspect(record);
                      }}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                      Inspect
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
