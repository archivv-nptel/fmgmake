"use client";

import type { ChangeEvent, FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

type FeatureId = "f66" | "f67" | "f68" | "f69" | "f70";

type MediaType = "audio" | "video";
type ApprovalState = "draft" | "in_review" | "locked";

interface FeatureConfig {
  readonly id: FeatureId;
  readonly code: string;
  readonly title: string;
  readonly endpoint: string;
  readonly submitLabel: string;
}

type JsonRecord = Record<string, unknown>;

interface F66FormState {
  formulaKey: string;
  expression: string;
  pipedTemplate: string;
  seats: number;
  unitPrice: number;
  months: number;
  name: string;
}

interface F67FormState {
  clipKey: string;
  mediaType: MediaType;
  fileSizeBytes: number;
  resolutionHeight: number;
  consentGranted: boolean;
  consentText: string;
  transcriptPreview: string;
}

interface F68FormState {
  formKey: string;
  targetState: ApprovalState;
  hotfixFastTrack: boolean;
  title: string;
  fields: string;
}

interface F69FormState {
  subOrgSlug: string;
  clientBrandName: string;
  delegatedAdminEmail: string;
  whiteLabelDomain: string;
}

interface F70FormState {
  quotaKey: string;
  maxQuota: number;
  redirectUrl: string;
  incrementBy: number;
}

const FEATURES: readonly FeatureConfig[] = [
  {
    id: "f66",
    code: "R22-F66",
    title: "Dynamic Answer-Piping & Math Engine",
    endpoint: "/api/v2/fmgmake/dynamic-answer-piping-math-engine",
    submitLabel: "Evaluate & Save Formula",
  },
  {
    id: "f67",
    code: "R22-F67",
    title: "Audio/Video Consent-Gate & Transcript",
    endpoint: "/api/v2/fmgmake/audio-video-consent-gate-transcript",
    submitLabel: "Submit Media Clip",
  },
  {
    id: "f68",
    code: "R22-F68",
    title: "Multi-Step Approval & Legal Form Lock",
    endpoint: "/api/v2/fmgmake/multi-step-approval-legal-form-lock",
    submitLabel: "Apply Approval State",
  },
  {
    id: "f69",
    code: "R22-F69",
    title: "White-Label Agency Sub-Org Console",
    endpoint: "/api/v2/fmgmake/white-label-agency-sub-org-console",
    submitLabel: "Provision Sub-Org",
  },
  {
    id: "f70",
    code: "R22-F70",
    title: "Live Response-Quota Waitlist & Redirect",
    endpoint: "/api/v2/fmgmake/live-response-quota-waitlist-redirect",
    submitLabel: "Update Quota Rule",
  },
];

const INITIAL_F66: F66FormState = {
  formulaKey: "enterprise-annual-total",
  expression: "seats * unitPrice * months",
  pipedTemplate: "Quote for {{name}}: {{result}}",
  seats: 10,
  unitPrice: 49,
  months: 12,
  name: "Acme Corp",
};

const INITIAL_F67: F67FormState = {
  clipKey: "onboarding-interview-01",
  mediaType: "video",
  fileSizeBytes: 4_500_000,
  resolutionHeight: 1080,
  consentGranted: true,
  consentText: "Participant consented to recording and transcription.",
  transcriptPreview: "Welcome to the onboarding feedback session.",
};

const INITIAL_F68: F68FormState = {
  formKey: "msa-intake-v2",
  targetState: "in_review",
  hotfixFastTrack: false,
  title: "Master Services Agreement Intake",
  fields: "companyName, signatoryEmail, effectiveDate",
};

const INITIAL_F69: F69FormState = {
  subOrgSlug: "northstar-agency",
  clientBrandName: "Northstar Digital",
  delegatedAdminEmail: "admin@northstar.example",
  whiteLabelDomain: "forms.northstar.example",
};

const INITIAL_F70: F70FormState = {
  quotaKey: "beta-cohort-q4",
  maxQuota: 100,
  redirectUrl: "https://example.com/waitlist",
  incrementBy: 1,
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function parseNumberInput(raw: string, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function formatNestedError(errorValue: unknown): string {
  if (typeof errorValue === "string") {
    return errorValue;
  }
  if (!isRecord(errorValue)) {
    return "";
  }
  const message = asString(errorValue.message);
  const code = asString(errorValue.code);
  if (code && message) {
    return `${code}: ${message}`;
  }
  return message || code;
}

function parseErrorMessage(payload: unknown, status: number): string {
  if (!isRecord(payload)) {
    return `Request failed (HTTP ${String(status)})`;
  }
  const nested = formatNestedError(payload.error);
  if (nested) {
    return nested;
  }
  const directMessage = asString(payload.message);
  if (directMessage) {
    return directMessage;
  }
  return `Request failed (HTTP ${String(status)})`;
}

function extractRecords(payload: unknown): JsonRecord[] {
  if (Array.isArray(payload)) {
    return payload.filter(isRecord);
  }
  if (!isRecord(payload)) {
    return [];
  }
  const candidates = [payload.records, payload.items, payload.data];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.filter(isRecord);
    }
  }
  return [];
}

function extractSingleRecord(payload: unknown): JsonRecord | null {
  if (!isRecord(payload)) {
    return null;
  }
  if (isRecord(payload.record)) {
    return payload.record;
  }
  if (isRecord(payload.data)) {
    return payload.data;
  }
  return payload;
}

function getRecordId(record: JsonRecord): string {
  return asString(record.id) || asString(record.recordId);
}

function getPrimaryKey(record: JsonRecord): string {
  const keys = ["formulaKey", "clipKey", "formKey", "subOrgSlug", "quotaKey", "title", "name"];
  for (const key of keys) {
    const value = asString(record[key]);
    if (value) {
      return value;
    }
  }
  return getRecordId(record) || "Unnamed record";
}

function getRecordStatus(record: JsonRecord): string {
  return (
    asString(record.status) ||
    asString(record.state) ||
    asString(record.targetState) ||
    asString(record.approvalState) ||
    "active"
  );
}

function isDegradedRecord(record: JsonRecord): boolean {
  if (record.degraded === true || record.guarded === true) {
    return true;
  }
  const status = getRecordStatus(record).toLowerCase();
  return status.includes("degraded") || status.includes("guarded");
}

function getCreatedLabel(record: JsonRecord): string {
  const raw = asString(record.createdAt) || asString(record.updatedAt) || asString(record.created);
  if (!raw) {
    return "—";
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleString();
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
    return value.map((item) => formatDisplayValue(item)).join(", ");
  }
  if (isRecord(value)) {
    return Object.entries(value)
      .map(([k, v]) => `${k}: ${formatDisplayValue(v)}`)
      .join(" | ");
  }
  return "—";
}

function buildSearchHaystack(record: JsonRecord): string {
  return [
    getRecordId(record),
    getPrimaryKey(record),
    getRecordStatus(record),
    asString(record.title),
    asString(record.name),
    asString(record.clientBrandName),
  ]
    .join(" ")
    .toLowerCase();
}

function buildHeaders(workspaceId: string, includeJson: boolean, idempotencyKey?: string): HeadersInit {
  const headers: Record<string, string> = {
    "x-workspace-org-id": workspaceId,
  };
  if (includeJson) {
    headers["Content-Type"] = "application/json";
  }
  if (idempotencyKey) {
    headers["Idempotency-Key"] = idempotencyKey;
  }
  return headers;
}

async function readJsonSafely(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500";
const LABEL_CLASS = "block text-xs font-medium text-slate-700";

function F66FormFields(props: {
  readonly value: F66FormState;
  readonly onChange: (next: F66FormState) => void;
}): ReactElement {
  const { value, onChange } = props;
  const setText =
    (field: "formulaKey" | "expression" | "pipedTemplate" | "name") =>
    (event: ChangeEvent<HTMLInputElement>): void => {
      onChange({ ...value, [field]: event.target.value });
    };
  const setNumber =
    (field: "seats" | "unitPrice" | "months") =>
    (event: ChangeEvent<HTMLInputElement>): void => {
      onChange({
        ...value,
        [field]: parseNumberInput(event.target.value, 0),
      });
    };

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <div>
        <label className={LABEL_CLASS} htmlFor="f66-formulaKey">
          Formula Key
        </label>
        <input
          id="f66-formulaKey"
          type="text"
          className={INPUT_CLASS}
          value={value.formulaKey}
          onChange={setText("formulaKey")}
          required
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f66-name">
          Name
        </label>
        <input
          id="f66-name"
          type="text"
          className={INPUT_CLASS}
          value={value.name}
          onChange={setText("name")}
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f66-expression">
          Expression
        </label>
        <input
          id="f66-expression"
          type="text"
          className={INPUT_CLASS}
          value={value.expression}
          onChange={setText("expression")}
          required
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f66-pipedTemplate">
          Piped Template
        </label>
        <input
          id="f66-pipedTemplate"
          type="text"
          className={INPUT_CLASS}
          value={value.pipedTemplate}
          onChange={setText("pipedTemplate")}
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f66-seats">
          Seats
        </label>
        <input
          id="f66-seats"
          type="number"
          className={INPUT_CLASS}
          value={value.seats}
          onChange={setNumber("seats")}
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f66-unitPrice">
          Unit Price
        </label>
        <input
          id="f66-unitPrice"
          type="number"
          className={INPUT_CLASS}
          value={value.unitPrice}
          onChange={setNumber("unitPrice")}
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f66-months">
          Months
        </label>
        <input
          id="f66-months"
          type="number"
          className={INPUT_CLASS}
          value={value.months}
          onChange={setNumber("months")}
        />
      </div>
    </div>
  );
}

function F67FormFields(props: {
  readonly value: F67FormState;
  readonly onChange: (next: F67FormState) => void;
}): ReactElement {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <div>
        <label className={LABEL_CLASS} htmlFor="f67-clipKey">
          Clip Key
        </label>
        <input
          id="f67-clipKey"
          type="text"
          className={INPUT_CLASS}
          value={value.clipKey}
          onChange={(e) => {
            onChange({ ...value, clipKey: e.target.value });
          }}
          required
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f67-mediaType">
          Media Type
        </label>
        <select
          id="f67-mediaType"
          className={INPUT_CLASS}
          value={value.mediaType}
          onChange={(e) => {
            const next: MediaType = e.target.value === "audio" ? "audio" : "video";
            onChange({ ...value, mediaType: next });
          }}>
          <option value="audio">audio</option>
          <option value="video">video</option>
        </select>
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f67-fileSizeBytes">
          File Size (Bytes)
        </label>
        <input
          id="f67-fileSizeBytes"
          type="number"
          className={INPUT_CLASS}
          value={value.fileSizeBytes}
          onChange={(e) => {
            onChange({
              ...value,
              fileSizeBytes: parseNumberInput(e.target.value, 0),
            });
          }}
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f67-resolutionHeight">
          Resolution Height (px)
        </label>
        <input
          id="f67-resolutionHeight"
          type="number"
          className={INPUT_CLASS}
          value={value.resolutionHeight}
          onChange={(e) => {
            onChange({
              ...value,
              resolutionHeight: parseNumberInput(e.target.value, 0),
            });
          }}
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f67-consentText">
          Consent Text
        </label>
        <input
          id="f67-consentText"
          type="text"
          className={INPUT_CLASS}
          value={value.consentText}
          onChange={(e) => {
            onChange({ ...value, consentText: e.target.value });
          }}
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f67-transcriptPreview">
          Transcript Preview
        </label>
        <input
          id="f67-transcriptPreview"
          type="text"
          className={INPUT_CLASS}
          value={value.transcriptPreview}
          onChange={(e) => {
            onChange({
              ...value,
              transcriptPreview: e.target.value,
            });
          }}
        />
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700 md:col-span-2">
        <input
          type="checkbox"
          checked={value.consentGranted}
          onChange={(e) => {
            onChange({ ...value, consentGranted: e.target.checked });
          }}
        />
        Consent granted
      </label>
    </div>
  );
}

function F68FormFields(props: {
  readonly value: F68FormState;
  readonly onChange: (next: F68FormState) => void;
}): ReactElement {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <div>
        <label className={LABEL_CLASS} htmlFor="f68-formKey">
          Form Key
        </label>
        <input
          id="f68-formKey"
          type="text"
          className={INPUT_CLASS}
          value={value.formKey}
          onChange={(e) => {
            onChange({ ...value, formKey: e.target.value });
          }}
          required
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f68-targetState">
          Target State
        </label>
        <select
          id="f68-targetState"
          className={INPUT_CLASS}
          value={value.targetState}
          onChange={(e) => {
            const raw = e.target.value;
            const next: ApprovalState = raw === "locked" || raw === "in_review" ? raw : "draft";
            onChange({ ...value, targetState: next });
          }}>
          <option value="draft">draft</option>
          <option value="in_review">in_review</option>
          <option value="locked">locked</option>
        </select>
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f68-title">
          Schema Title
        </label>
        <input
          id="f68-title"
          type="text"
          className={INPUT_CLASS}
          value={value.title}
          onChange={(e) => {
            onChange({ ...value, title: e.target.value });
          }}
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f68-fields">
          Schema Fields (comma-separated)
        </label>
        <input
          id="f68-fields"
          type="text"
          className={INPUT_CLASS}
          value={value.fields}
          onChange={(e) => {
            onChange({ ...value, fields: e.target.value });
          }}
        />
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700 md:col-span-2">
        <input
          type="checkbox"
          checked={value.hotfixFastTrack}
          onChange={(e) => {
            onChange({
              ...value,
              hotfixFastTrack: e.target.checked,
            });
          }}
        />
        Hotfix fast-track override
      </label>
    </div>
  );
}

function F69FormFields(props: {
  readonly value: F69FormState;
  readonly onChange: (next: F69FormState) => void;
}): ReactElement {
  const { value, onChange } = props;
  const setText =
    (field: "subOrgSlug" | "clientBrandName" | "delegatedAdminEmail" | "whiteLabelDomain") =>
    (event: ChangeEvent<HTMLInputElement>): void => {
      onChange({ ...value, [field]: event.target.value });
    };

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <div>
        <label className={LABEL_CLASS} htmlFor="f69-subOrgSlug">
          Sub-Org Slug
        </label>
        <input
          id="f69-subOrgSlug"
          type="text"
          className={INPUT_CLASS}
          value={value.subOrgSlug}
          onChange={setText("subOrgSlug")}
          required
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f69-clientBrandName">
          Client Brand Name
        </label>
        <input
          id="f69-clientBrandName"
          type="text"
          className={INPUT_CLASS}
          value={value.clientBrandName}
          onChange={setText("clientBrandName")}
          required
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f69-delegatedAdminEmail">
          Delegated Admin Email
        </label>
        <input
          id="f69-delegatedAdminEmail"
          type="email"
          className={INPUT_CLASS}
          value={value.delegatedAdminEmail}
          onChange={setText("delegatedAdminEmail")}
          required
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f69-whiteLabelDomain">
          White-Label Domain
        </label>
        <input
          id="f69-whiteLabelDomain"
          type="text"
          className={INPUT_CLASS}
          value={value.whiteLabelDomain}
          onChange={setText("whiteLabelDomain")}
        />
      </div>
    </div>
  );
}

function F70FormFields(props: {
  readonly value: F70FormState;
  readonly onChange: (next: F70FormState) => void;
}): ReactElement {
  const { value, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <div>
        <label className={LABEL_CLASS} htmlFor="f70-quotaKey">
          Quota Key
        </label>
        <input
          id="f70-quotaKey"
          type="text"
          className={INPUT_CLASS}
          value={value.quotaKey}
          onChange={(e) => {
            onChange({ ...value, quotaKey: e.target.value });
          }}
          required
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f70-maxQuota">
          Max Quota
        </label>
        <input
          id="f70-maxQuota"
          type="number"
          className={INPUT_CLASS}
          value={value.maxQuota}
          onChange={(e) => {
            onChange({
              ...value,
              maxQuota: parseNumberInput(e.target.value, 0),
            });
          }}
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f70-redirectUrl">
          Redirect URL
        </label>
        <input
          id="f70-redirectUrl"
          type="url"
          className={INPUT_CLASS}
          value={value.redirectUrl}
          onChange={(e) => {
            onChange({ ...value, redirectUrl: e.target.value });
          }}
        />
      </div>
      <div>
        <label className={LABEL_CLASS} htmlFor="f70-incrementBy">
          Increment By
        </label>
        <input
          id="f70-incrementBy"
          type="number"
          className={INPUT_CLASS}
          value={value.incrementBy}
          onChange={(e) => {
            onChange({
              ...value,
              incrementBy: parseNumberInput(e.target.value, 1),
            });
          }}
        />
      </div>
    </div>
  );
}

function InspectionCard(props: { readonly record: JsonRecord; readonly onClose: () => void }): ReactElement {
  const entries = Object.entries(props.record);
  return (
    <section
      aria-label="Record Inspection"
      className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-indigo-950">
          Inspected Record: {getPrimaryKey(props.record)}
        </h3>
        <button
          type="button"
          onClick={props.onClose}
          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
          Close
        </button>
      </div>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {entries.map(([key, val]) => (
          <div key={key} className="rounded border border-slate-200 bg-white px-3 py-2">
            <dt className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{key}</dt>
            <dd className="mt-0.5 text-sm break-words text-slate-900">{formatDisplayValue(val)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function KpiSummaryRow(props: {
  readonly featureCode: string;
  readonly loadedCount: number;
  readonly degradedCount: number;
  readonly workspaceId: string;
}): ReactElement {
  const items = [
    { label: "Active Feature Code", value: props.featureCode },
    { label: "Loaded Records", value: String(props.loadedCount) },
    {
      label: "Degraded / Guarded",
      value: String(props.degradedCount),
    },
    { label: "Workspace ID", value: props.workspaceId || "—" },
  ];

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="text-[11px] font-medium tracking-wide text-slate-500 uppercase">{item.label}</div>
          <div className="mt-1 truncate text-base font-semibold text-slate-900">{item.value}</div>
        </div>
      ))}
    </div>
  );
}

export function Batch14OperationsPanel(props: { readonly workspaceId: string }): ReactElement {
  const { workspaceId } = props;
  const [activeTab, setActiveTab] = useState<FeatureId>("f66");
  const [records, setRecords] = useState<JsonRecord[]>([]);
  const [inspectedRecord, setInspectedRecord] = useState<JsonRecord | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  const [f66, setF66] = useState<F66FormState>(INITIAL_F66);
  const [f67, setF67] = useState<F67FormState>(INITIAL_F67);
  const [f68, setF68] = useState<F68FormState>(INITIAL_F68);
  const [f69, setF69] = useState<F69FormState>(INITIAL_F69);
  const [f70, setF70] = useState<F70FormState>(INITIAL_F70);

  const activeFeature = FEATURES.find((feature) => feature.id === activeTab) ?? FEATURES[0];

  const loadRecords = useCallback(async (): Promise<void> => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(activeFeature.endpoint, {
        method: "GET",
        credentials: "include",
        headers: buildHeaders(workspaceId, false),
      });
      const payload = await readJsonSafely(response);
      if (!response.ok) {
        setErrorMessage(parseErrorMessage(payload, response.status));
        setRecords([]);
        return;
      }
      setRecords(extractRecords(payload));
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : "Failed to load records";
      setErrorMessage(msg);
      setRecords([]);
    } finally {
      setLoading(false);
    }
  }, [activeFeature.endpoint, workspaceId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(activeFeature.endpoint, {
          method: "GET",
          credentials: "include",
          headers: buildHeaders(workspaceId, false),
        });
        const payload = await readJsonSafely(response);
        if (cancelled) return;
        if (!response.ok) {
          setErrorMessage(parseErrorMessage(payload, response.status));
          setRecords([]);
          return;
        }
        setErrorMessage(null);
        setRecords(extractRecords(payload));
      } catch (error: unknown) {
        if (cancelled) return;
        const msg = error instanceof Error ? error.message : "Failed to load records";
        setErrorMessage(msg);
        setRecords([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeFeature.endpoint, workspaceId]);

  const buildPayload = (): JsonRecord => {
    const map: Record<FeatureId, JsonRecord> = {
      f66: {
        formulaKey: f66.formulaKey,
        expression: f66.expression,
        pipedTemplate: f66.pipedTemplate,
        numericVars: {
          seats: f66.seats,
          unitPrice: f66.unitPrice,
          months: f66.months,
        },
        textVars: {
          name: f66.name,
        },
      },
      f67: {
        clipKey: f67.clipKey,
        mediaType: f67.mediaType,
        fileSizeBytes: f67.fileSizeBytes,
        resolutionHeight: f67.resolutionHeight,
        consentGranted: f67.consentGranted,
        consentText: f67.consentText,
        transcriptPreview: f67.transcriptPreview,
      },
      f68: {
        formKey: f68.formKey,
        targetState: f68.targetState,
        hotfixFastTrack: f68.hotfixFastTrack,
        schemaPayload: {
          title: f68.title,
          fields: f68.fields
            .split(",")
            .map((entry) => entry.trim())
            .filter(Boolean),
        },
      },
      f69: {
        subOrgSlug: f69.subOrgSlug,
        clientBrandName: f69.clientBrandName,
        delegatedAdminEmail: f69.delegatedAdminEmail,
        whiteLabelDomain: f69.whiteLabelDomain,
      },
      f70: {
        quotaKey: f70.quotaKey,
        maxQuota: f70.maxQuota,
        redirectUrl: f70.redirectUrl,
        incrementBy: f70.incrementBy,
      },
    };
    return map[activeTab];
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const response = await fetch(activeFeature.endpoint, {
        method: "POST",
        credentials: "include",
        headers: buildHeaders(workspaceId, true, crypto.randomUUID()),
        body: JSON.stringify(buildPayload()),
      });
      const payload = await readJsonSafely(response);
      if (!response.ok) {
        setErrorMessage(parseErrorMessage(payload, response.status));
        return;
      }
      setNoticeMessage(`${activeFeature.code} saved successfully.`);
      const created = extractSingleRecord(payload);
      if (created) {
        setInspectedRecord(created);
      }
      await loadRecords();
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : "Failed to submit record";
      setErrorMessage(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleInspect = async (id: string): Promise<void> => {
    setErrorMessage(null);
    try {
      const url = `${activeFeature.endpoint}?id=${encodeURIComponent(id)}`;
      const response = await fetch(url, {
        method: "GET",
        credentials: "include",
        headers: buildHeaders(workspaceId, false),
      });
      const payload = await readJsonSafely(response);
      if (!response.ok) {
        setErrorMessage(parseErrorMessage(payload, response.status));
        return;
      }
      setInspectedRecord(extractSingleRecord(payload));
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : "Failed to inspect record";
      setErrorMessage(msg);
    }
  };

  const handleDelete = async (id: string): Promise<void> => {
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const response = await fetch(activeFeature.endpoint, {
        method: "DELETE",
        credentials: "include",
        headers: buildHeaders(workspaceId, true),
        body: JSON.stringify({ id }),
      });
      const payload = await readJsonSafely(response);
      if (!response.ok) {
        setErrorMessage(parseErrorMessage(payload, response.status));
        return;
      }
      if (inspectedRecord && getRecordId(inspectedRecord) === id) {
        setInspectedRecord(null);
      }
      setNoticeMessage(`Deleted record ${id}.`);
      await loadRecords();
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : "Failed to delete record";
      setErrorMessage(msg);
    }
  };

  const filteredRecords = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) {
      return records;
    }
    return records.filter((record) => buildSearchHaystack(record).includes(needle));
  }, [records, searchQuery]);

  const degradedCount = useMemo(() => records.filter(isDegradedRecord).length, [records]);

  const renderActiveForm = (): ReactElement => {
    const forms: Record<FeatureId, ReactElement> = {
      f66: <F66FormFields value={f66} onChange={setF66} />,
      f67: <F67FormFields value={f67} onChange={setF67} />,
      f68: <F68FormFields value={f68} onChange={setF68} />,
      f69: <F69FormFields value={f69} onChange={setF69} />,
      f70: <F70FormFields value={f70} onChange={setF70} />,
    };
    return forms[activeTab];
  };

  return (
    <div className="space-y-5">
      <div
        role="tablist"
        aria-label="Batch 14 Operations Features"
        className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {FEATURES.map((feature) => {
          const isActive = feature.id === activeTab;
          const buttonClass = isActive
            ? "bg-indigo-600 text-white border-indigo-600"
            : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50";
          return (
            <button
              key={feature.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => {
                setActiveTab(feature.id);
              }}
              className={`rounded-md border px-3 py-1.5 text-xs font-medium transition ${buttonClass}`}>
              {feature.code}: {feature.title}
            </button>
          );
        })}
      </div>

      <KpiSummaryRow
        featureCode={activeFeature.code}
        loadedCount={records.length}
        degradedCount={degradedCount}
        workspaceId={workspaceId}
      />

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">
          {errorMessage}
        </div>
      ) : null}

      {noticeMessage ? (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {noticeMessage}
        </div>
      ) : null}

      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="space-y-4 rounded-lg border border-slate-200 bg-slate-50/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              {activeFeature.code} — {activeFeature.title}
            </h2>
            <p className="text-xs text-slate-500">Endpoint: {activeFeature.endpoint}</p>
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
            {submitting ? "Submitting..." : activeFeature.submitLabel}
          </button>
        </div>

        {renderActiveForm()}
      </form>

      {inspectedRecord ? (
        <InspectionCard
          record={inspectedRecord}
          onClose={() => {
            setInspectedRecord(null);
          }}
        />
      ) : null}

      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Persisted Records ({filteredRecords.length})
          </h3>
          <div className="flex items-center gap-2">
            <input
              type="search"
              placeholder="Filter by key, title, or status..."
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
              }}
              className="w-64 rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                void loadRecords();
              }}
              disabled={loading}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60">
              {loading ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>

        {filteredRecords.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500">
            {loading ? "Loading records..." : "No persisted records match the current view."}
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {filteredRecords.map((record, index) => {
              const id = getRecordId(record) || `row-${String(index)}`;
              const degraded = isDegradedRecord(record);
              const badgeClass = degraded ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800";

              return (
                <li key={id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-slate-900">
                        {getPrimaryKey(record)}
                      </span>
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${badgeClass}`}>
                        {getRecordStatus(record)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500">Created: {getCreatedLabel(record)}</div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void handleInspect(id);
                      }}
                      className="rounded border border-indigo-300 bg-white px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50">
                      Inspect
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void handleDelete(id);
                      }}
                      className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50">
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
