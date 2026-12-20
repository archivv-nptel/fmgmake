"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

type FeatureKey = "f51" | "f52" | "f53" | "f54" | "f55";

type PmfAnswer = "very_disappointed" | "somewhat_disappointed" | "not_disappointed" | "no_longer_use";

type ChurnCancelReason =
  | "too_expensive"
  | "missing_feature"
  | "temporary_pause"
  | "switched_competitor"
  | "low_usage";

interface FeatureConfig {
  readonly key: FeatureKey;
  readonly code: string;
  readonly slug: string;
  readonly title: string;
  readonly subtitle: string;
  readonly endpoint: string;
}

interface VanWestendorpFormState {
  studyKey: string;
  currency: string;
  respondentId: string;
  tooCheap: string;
  bargain: string;
  expensive: string;
  tooExpensive: string;
}

interface PmfFormState {
  cohortKey: string;
  productArea: string;
  samplingSeed: string;
  respondentId: string;
  answer: PmfAnswer;
  segment: string;
}

interface ProfilingFormState {
  userId: string;
  sessionId: string;
  consentGranted: boolean;
  consentVersion: string;
  consentPurpose: string;
  traitKey: string;
  traitValue: string;
}

interface ChurnFormState {
  subscriptionId: string;
  cancelReason: ChurnCancelReason;
  acceptOffer: boolean;
}

interface PiiScrubFormState {
  responseKey: string;
  rawText: string;
  reversibleEnabled: boolean;
  detokenize: boolean;
}

interface ApiEnvelope {
  ok?: boolean;
  items?: Record<string, unknown>[];
  item?: Record<string, unknown>;
  record?: Record<string, unknown>;
  data?: Record<string, unknown>;
  error?: string | { code?: string; message?: string };
  message?: string;
}

const FEATURES: readonly FeatureConfig[] = [
  {
    key: "f51",
    code: "R22-F51",
    slug: "van-westendorp-price-sensitivity-lab",
    title: "Van Westendorp Price-Sensitivity Lab",
    subtitle: "Capture willingness-to-pay thresholds and compute pricing range metrics.",
    endpoint: "/api/v2/fmgmake/van-westendorp-price-sensitivity-lab",
  },
  {
    key: "f52",
    code: "R22-F52",
    slug: "continuous-pmf-sean-ellis-tracker",
    title: "Continuous PMF (Sean Ellis) Tracker",
    subtitle: "Track product-market fit cohort responses across segments.",
    endpoint: "/api/v2/fmgmake/continuous-pmf-sean-ellis-tracker",
  },
  {
    key: "f53",
    code: "R22-F53",
    slug: "zero-party-data-progressive-profiling",
    title: "Zero-Party Data Progressive Profiling",
    subtitle: "Upsert consented user traits with versioned purpose tracking.",
    endpoint: "/api/v2/fmgmake/zero-party-data-progressive-profiling",
  },
  {
    key: "f54",
    code: "R22-F54",
    slug: "churn-cancel-flow-save-offer-router",
    title: "Churn-Cancel Flow & Save-Offer Router",
    subtitle: "Route cancellation reasons to targeted retention offers.",
    endpoint: "/api/v2/fmgmake/churn-cancel-flow-save-offer-router",
  },
  {
    key: "f55",
    code: "R22-F55",
    slug: "verbatim-pii-auto-scrub-before-ai-bi",
    title: "Verbatim PII Auto-Scrub Before AI/BI",
    subtitle: "Redact or detokenize PII inside verbatim text before analytics.",
    endpoint: "/api/v2/fmgmake/verbatim-pii-auto-scrub-before-ai-bi",
  },
];

const INITIAL_F51: VanWestendorpFormState = {
  studyKey: "pro-plan-q2",
  currency: "USD",
  respondentId: "u-1",
  tooCheap: "15",
  bargain: "29",
  expensive: "59",
  tooExpensive: "99",
};

const INITIAL_F52: PmfFormState = {
  cohortKey: "q2-active-cohort",
  productArea: "core-surveys",
  samplingSeed: "2026-q2-seed",
  respondentId: "r-1",
  answer: "very_disappointed",
  segment: "enterprise",
};

const INITIAL_F53: ProfilingFormState = {
  userId: "user-1042",
  sessionId: "sess-abc-1",
  consentGranted: true,
  consentVersion: "v1.0",
  consentPurpose: "personalization_and_onboarding",
  traitKey: "role",
  traitValue: "Product Manager",
};

const INITIAL_F54: ChurnFormState = {
  subscriptionId: "sub_987654",
  cancelReason: "too_expensive",
  acceptOffer: false,
};

const INITIAL_F55: PiiScrubFormState = {
  responseKey: "resp-voc-55",
  rawText: "Reach me at alice@example.com or 415-555-0199 from 192.168.1.42.",
  reversibleEnabled: true,
  detokenize: false,
};

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-slate-900 focus:outline-none";

const LABEL_CLASS = "block text-xs font-medium text-slate-700";

function getFeatureByKey(key: FeatureKey): FeatureConfig {
  return FEATURES.find((feat) => feat.key === key) ?? FEATURES[0];
}

function formatDisplayValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "—";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `${value.length} item(s)`;
  }
  if (typeof value === "object") {
    return "Structured object";
  }
  return "Unknown";
}

function getRecordId(item: Record<string, unknown>): string {
  if (typeof item.id === "string" && item.id.length > 0) {
    return item.id;
  }
  if (typeof item.studyKey === "string" && item.studyKey.length > 0) {
    return item.studyKey;
  }
  if (typeof item.cohortKey === "string" && item.cohortKey.length > 0) {
    return item.cohortKey;
  }
  if (typeof item.subscriptionId === "string" && item.subscriptionId.length > 0) {
    return item.subscriptionId;
  }
  if (typeof item.responseKey === "string" && item.responseKey.length > 0) {
    return item.responseKey;
  }
  return "";
}

function getRecordTitle(item: Record<string, unknown>): string {
  const candidates = [
    item.studyKey,
    item.cohortKey,
    item.userId,
    item.subscriptionId,
    item.responseKey,
    item.id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate;
    }
  }
  return "Untitled record";
}

function getRecordStatus(item: Record<string, unknown>): string {
  if (typeof item.status === "string" && item.status.length > 0) {
    return item.status;
  }
  if (item.consentGranted === true) {
    return "consented";
  }
  if (item.consentGranted === false) {
    return "no_consent";
  }
  if (item.acceptOffer === true) {
    return "saved";
  }
  return "active";
}

function getStatusBadgeClass(status: string): string {
  const normalized = status.toLowerCase();
  if (
    normalized === "active" ||
    normalized === "consented" ||
    normalized === "saved" ||
    normalized === "completed"
  ) {
    return "inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200";
  }
  if (normalized === "no_consent" || normalized === "failed" || normalized === "cancelled") {
    return "inline-flex items-center rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-medium text-rose-700 ring-1 ring-rose-200";
  }
  return "inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200";
}

function parseApiError(status: number, data: ApiEnvelope): string {
  if (typeof data.error === "object" && data.error !== null) {
    const code = data.error.code ?? `HTTP_${status}`;
    const message = data.error.message ?? data.message ?? "Request failed";
    return `${code}: ${message}`;
  }
  if (typeof data.error === "string" && data.error.length > 0) {
    const suffix = data.message ? ` — ${data.message}` : "";
    return `${data.error}${suffix}`;
  }
  if (typeof data.message === "string" && data.message.length > 0) {
    return `HTTP ${status}: ${data.message}`;
  }
  return `HTTP ${status}: Request failed`;
}

function extractDetailRecord(data: ApiEnvelope): Record<string, unknown> | null {
  if (data.item && typeof data.item === "object") {
    return data.item;
  }
  if (data.record && typeof data.record === "object") {
    return data.record;
  }
  if (data.data && typeof data.data === "object") {
    return data.data;
  }
  if (Array.isArray(data.items) && data.items.length > 0) {
    return data.items[0];
  }
  return null;
}

function matchesFilter(item: Record<string, unknown>, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) {
    return true;
  }
  return Object.values(item).some((value) => formatDisplayValue(value).toLowerCase().includes(normalized));
}

function buildF51Payload(form: VanWestendorpFormState): Record<string, unknown> {
  return {
    studyKey: form.studyKey.trim(),
    currency: form.currency.trim() || "USD",
    responses: [
      {
        respondentId: form.respondentId.trim(),
        tooCheap: Number(form.tooCheap),
        bargain: Number(form.bargain),
        expensive: Number(form.expensive),
        tooExpensive: Number(form.tooExpensive),
      },
    ],
  };
}

function buildF52Payload(form: PmfFormState): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    cohortKey: form.cohortKey.trim(),
    productArea: form.productArea.trim(),
    responses: [
      {
        respondentId: form.respondentId.trim(),
        answer: form.answer,
        segment: form.segment.trim() || "general",
      },
    ],
  };
  if (form.samplingSeed.trim().length > 0) {
    payload.samplingSeed = form.samplingSeed.trim();
  }
  return payload;
}

function buildF53Payload(form: ProfilingFormState): Record<string, unknown> {
  const traitKey = form.traitKey.trim();
  const questionId = `q-${traitKey.toLowerCase()}`;
  const payload: Record<string, unknown> = {
    userId: form.userId.trim(),
    sessionId: form.sessionId.trim(),
    consentGranted: form.consentGranted,
    consentVersion: form.consentVersion.trim() || "v1.0",
    consentPurpose: form.consentPurpose.trim() || "personalization_and_onboarding",
    questionBank: [
      {
        questionId,
        traitKey,
        prompt: `Provide ${traitKey}`,
      },
    ],
  };
  if (form.traitValue.trim().length > 0) {
    payload.submittedAnswer = {
      questionId,
      traitKey,
      value: form.traitValue.trim(),
    };
  }
  return payload;
}

function buildF54Payload(form: ChurnFormState): Record<string, unknown> {
  return {
    subscriptionId: form.subscriptionId.trim(),
    cancelReason: form.cancelReason,
    acceptOffer: form.acceptOffer,
  };
}

function buildF55Payload(form: PiiScrubFormState): Record<string, unknown> {
  return {
    responseKey: form.responseKey.trim(),
    rawText: form.rawText,
    reversibleEnabled: form.reversibleEnabled,
    detokenize: form.detokenize,
  };
}

function VanWestendorpFields(props: {
  readonly value: VanWestendorpFormState;
  readonly onChange: (next: VanWestendorpFormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f51-study-key">
          Study Key
        </label>
        <input
          id="f51-study-key"
          className={INPUT_CLASS}
          required
          minLength={2}
          value={value.studyKey}
          onChange={(e) => onChange({ ...value, studyKey: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f51-currency">
          Currency
        </label>
        <input
          id="f51-currency"
          className={INPUT_CLASS}
          required
          minLength={3}
          maxLength={8}
          value={value.currency}
          onChange={(e) => onChange({ ...value, currency: e.target.value })}
        />
      </div>
      <div className="space-y-1 sm:col-span-2">
        <label className={LABEL_CLASS} htmlFor="f51-respondent-id">
          Respondent ID
        </label>
        <input
          id="f51-respondent-id"
          className={INPUT_CLASS}
          required
          value={value.respondentId}
          onChange={(e) => onChange({ ...value, respondentId: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f51-too-cheap">
          Too Cheap
        </label>
        <input
          id="f51-too-cheap"
          type="number"
          min={0}
          step="any"
          required
          className={INPUT_CLASS}
          value={value.tooCheap}
          onChange={(e) => onChange({ ...value, tooCheap: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f51-bargain">
          Bargain
        </label>
        <input
          id="f51-bargain"
          type="number"
          min={0}
          step="any"
          required
          className={INPUT_CLASS}
          value={value.bargain}
          onChange={(e) => onChange({ ...value, bargain: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f51-expensive">
          Expensive
        </label>
        <input
          id="f51-expensive"
          type="number"
          min={0}
          step="any"
          required
          className={INPUT_CLASS}
          value={value.expensive}
          onChange={(e) => onChange({ ...value, expensive: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f51-too-expensive">
          Too Expensive
        </label>
        <input
          id="f51-too-expensive"
          type="number"
          min={0}
          step="any"
          required
          className={INPUT_CLASS}
          value={value.tooExpensive}
          onChange={(e) => onChange({ ...value, tooExpensive: e.target.value })}
        />
      </div>
    </div>
  );
}

function PmfTrackerFields(props: {
  readonly value: PmfFormState;
  readonly onChange: (next: PmfFormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f52-cohort-key">
          Cohort Key
        </label>
        <input
          id="f52-cohort-key"
          className={INPUT_CLASS}
          required
          minLength={2}
          value={value.cohortKey}
          onChange={(e) => onChange({ ...value, cohortKey: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f52-product-area">
          Product Area
        </label>
        <input
          id="f52-product-area"
          className={INPUT_CLASS}
          required
          minLength={2}
          value={value.productArea}
          onChange={(e) => onChange({ ...value, productArea: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f52-sampling-seed">
          Sampling Seed
        </label>
        <input
          id="f52-sampling-seed"
          className={INPUT_CLASS}
          value={value.samplingSeed}
          onChange={(e) => onChange({ ...value, samplingSeed: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f52-respondent-id">
          Respondent ID
        </label>
        <input
          id="f52-respondent-id"
          className={INPUT_CLASS}
          required
          value={value.respondentId}
          onChange={(e) => onChange({ ...value, respondentId: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f52-answer">
          Answer
        </label>
        <select
          id="f52-answer"
          className={INPUT_CLASS}
          value={value.answer}
          onChange={(e) => onChange({ ...value, answer: e.target.value as PmfAnswer })}>
          <option value="very_disappointed">Very Disappointed</option>
          <option value="somewhat_disappointed">Somewhat Disappointed</option>
          <option value="not_disappointed">Not Disappointed</option>
          <option value="no_longer_use">No Longer Use</option>
        </select>
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f52-segment">
          Segment
        </label>
        <input
          id="f52-segment"
          className={INPUT_CLASS}
          required
          value={value.segment}
          onChange={(e) => onChange({ ...value, segment: e.target.value })}
        />
      </div>
    </div>
  );
}

function ProgressiveProfilingFields(props: {
  readonly value: ProfilingFormState;
  readonly onChange: (next: ProfilingFormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f53-user-id">
          User ID
        </label>
        <input
          id="f53-user-id"
          className={INPUT_CLASS}
          required
          minLength={2}
          value={value.userId}
          onChange={(e) => onChange({ ...value, userId: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f53-session-id">
          Session ID
        </label>
        <input
          id="f53-session-id"
          className={INPUT_CLASS}
          required
          minLength={2}
          value={value.sessionId}
          onChange={(e) => onChange({ ...value, sessionId: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f53-consent-version">
          Consent Version
        </label>
        <input
          id="f53-consent-version"
          className={INPUT_CLASS}
          required
          value={value.consentVersion}
          onChange={(e) => onChange({ ...value, consentVersion: e.target.value })}
        />
      </div>
      <div className="space-y-1 sm:col-span-2">
        <label className={LABEL_CLASS} htmlFor="f53-consent-purpose">
          Consent Purpose
        </label>
        <input
          id="f53-consent-purpose"
          className={INPUT_CLASS}
          required
          minLength={2}
          value={value.consentPurpose}
          onChange={(e) => onChange({ ...value, consentPurpose: e.target.value })}
        />
      </div>
      <div className="flex items-end pb-2">
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={value.consentGranted}
            onChange={(e) => onChange({ ...value, consentGranted: e.target.checked })}
          />
          Consent Granted
        </label>
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f53-trait-key">
          Trait Key
        </label>
        <input
          id="f53-trait-key"
          className={INPUT_CLASS}
          required
          value={value.traitKey}
          onChange={(e) => onChange({ ...value, traitKey: e.target.value })}
        />
      </div>
      <div className="space-y-1 sm:col-span-2">
        <label className={LABEL_CLASS} htmlFor="f53-trait-value">
          Trait Value
        </label>
        <input
          id="f53-trait-value"
          className={INPUT_CLASS}
          value={value.traitValue}
          onChange={(e) => onChange({ ...value, traitValue: e.target.value })}
        />
      </div>
    </div>
  );
}

function ChurnCancelFields(props: {
  readonly value: ChurnFormState;
  readonly onChange: (next: ChurnFormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f54-subscription-id">
          Subscription ID
        </label>
        <input
          id="f54-subscription-id"
          className={INPUT_CLASS}
          required
          minLength={2}
          value={value.subscriptionId}
          onChange={(e) => onChange({ ...value, subscriptionId: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f54-cancel-reason">
          Cancel Reason
        </label>
        <select
          id="f54-cancel-reason"
          className={INPUT_CLASS}
          value={value.cancelReason}
          onChange={(e) => onChange({ ...value, cancelReason: e.target.value as ChurnCancelReason })}>
          <option value="too_expensive">Too Expensive</option>
          <option value="missing_feature">Missing Feature</option>
          <option value="temporary_pause">Temporary Pause</option>
          <option value="switched_competitor">Switched Competitor</option>
          <option value="low_usage">Low Usage</option>
        </select>
      </div>
      <div className="flex items-end pb-2">
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={value.acceptOffer}
            onChange={(e) => onChange({ ...value, acceptOffer: e.target.checked })}
          />
          Accept Offer
        </label>
      </div>
    </div>
  );
}

function PiiScrubFields(props: {
  readonly value: PiiScrubFormState;
  readonly onChange: (next: PiiScrubFormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor="f55-response-key">
          Response Key
        </label>
        <input
          id="f55-response-key"
          className={INPUT_CLASS}
          required
          minLength={2}
          value={value.responseKey}
          onChange={(e) => onChange({ ...value, responseKey: e.target.value })}
        />
      </div>
      <div className="flex flex-wrap items-end gap-5 pb-2">
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={value.reversibleEnabled}
            onChange={(e) => onChange({ ...value, reversibleEnabled: e.target.checked })}
          />
          Reversible Enabled
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={value.detokenize}
            onChange={(e) => onChange({ ...value, detokenize: e.target.checked })}
          />
          Detokenize
        </label>
      </div>
      <div className="space-y-1 sm:col-span-2">
        <label className={LABEL_CLASS} htmlFor="f55-raw-text">
          Raw Verbatim Text
        </label>
        <input
          id="f55-raw-text"
          type="text"
          className={INPUT_CLASS}
          required
          value={value.rawText}
          onChange={(e) => onChange({ ...value, rawText: e.target.value })}
        />
      </div>
    </div>
  );
}

function KpiSummaryRow(props: {
  readonly loadedCount: number;
  readonly activeCode: string;
  readonly workspaceId: string;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Loaded Records</p>
        <p className="mt-1 text-2xl font-semibold text-slate-900">{props.loadedCount}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Active Feature</p>
        <p className="mt-1 text-lg font-semibold text-slate-900">{props.activeCode}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Workspace Org ID</p>
        <p className="mt-1 truncate text-sm font-semibold text-slate-900">{props.workspaceId}</p>
      </div>
    </div>
  );
}

function RecordDetailCard(props: { readonly record: Record<string, unknown>; readonly onClose: () => void }) {
  const entries = Object.entries(props.record);
  return (
    <div className="space-y-3 rounded-lg border border-slate-300 bg-slate-50 p-4">
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-sm font-semibold text-slate-900">Record Details</h4>
        <button
          type="button"
          onClick={props.onClose}
          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100">
          Close
        </button>
      </div>
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {entries.map(([key, value]) => (
          <div key={key} className="border-b border-slate-200 pb-1.5">
            <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">{key}</dt>
            <dd className="mt-0.5 text-sm break-words text-slate-900">{formatDisplayValue(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function RecordListSection(props: {
  readonly items: readonly Record<string, unknown>[];
  readonly filterQuery: string;
  readonly busy: boolean;
  readonly onFilterChange: (next: string) => void;
  readonly onRefresh: () => void;
  readonly onInspect: (id: string) => void;
  readonly onDelete: (id: string) => void;
  readonly inspectedRecord: Record<string, unknown> | null;
  readonly onCloseInspect: () => void;
}) {
  return (
    <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-semibold text-slate-900">
          Persisted Tenant Records ({props.items.length})
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            aria-label="Filter records"
            placeholder="Search records..."
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            value={props.filterQuery}
            onChange={(e) => props.onFilterChange(e.target.value)}
          />
          <button
            type="button"
            disabled={props.busy}
            onClick={props.onRefresh}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            Refresh
          </button>
        </div>
      </div>

      {props.inspectedRecord ? (
        <RecordDetailCard record={props.inspectedRecord} onClose={props.onCloseInspect} />
      ) : null}

      {props.items.length === 0 ? (
        <p className="rounded-md border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
          No matching records stored for this feature.
        </p>
      ) : (
        <ul className="divide-y divide-slate-200 rounded-md border border-slate-200">
          {props.items.map((item, index) => {
            const id = getRecordId(item);
            const key = id.length > 0 ? id : `row-${index}`;
            const status = getRecordStatus(item);
            const updatedAt = formatDisplayValue(item.updatedAt ?? item.createdAt);
            return (
              <li key={key} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-slate-900">
                      {getRecordTitle(item)}
                    </span>
                    <span className={getStatusBadgeClass(status)}>{status}</span>
                  </div>
                  <p className="text-xs text-slate-500">
                    ID: {id || "—"} · Updated: {updatedAt}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={props.busy || id.length === 0}
                    onClick={() => props.onInspect(id)}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                    Inspect
                  </button>
                  <button
                    type="button"
                    disabled={props.busy || id.length === 0}
                    onClick={() => props.onDelete(id)}
                    className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50">
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function Batch11OperationsPanel(props: { readonly workspaceId: string }) {
  const [activeTab, setActiveTab] = useState<FeatureKey>("f51");
  const [items, setItems] = useState<Record<string, unknown>[]>([]);
  const [filterQuery, setFilterQuery] = useState<string>("");
  const [inspectedRecord, setInspectedRecord] = useState<Record<string, unknown> | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>("Ready");
  const [busy, setBusy] = useState<boolean>(false);

  const [f51Form, setF51Form] = useState<VanWestendorpFormState>(INITIAL_F51);
  const [f52Form, setF52Form] = useState<PmfFormState>(INITIAL_F52);
  const [f53Form, setF53Form] = useState<ProfilingFormState>(INITIAL_F53);
  const [f54Form, setF54Form] = useState<ChurnFormState>(INITIAL_F54);
  const [f55Form, setF55Form] = useState<PiiScrubFormState>(INITIAL_F55);

  const activeFeature = getFeatureByKey(activeTab);

  const filteredItems = useMemo(
    () => items.filter((item) => matchesFilter(item, filterQuery)),
    [items, filterQuery]
  );

  const baseHeaders = useCallback((): Record<string, string> => {
    return { "x-workspace-org-id": props.workspaceId };
  }, [props.workspaceId]);

  const loadRecords = useCallback(
    async (tab: FeatureKey) => {
      const feature = getFeatureByKey(tab);
      setBusy(true);
      setErrorMessage(null);
      try {
        const res = await fetch(feature.endpoint, {
          method: "GET",
          credentials: "include",
          headers: baseHeaders(),
        });
        const data = (await res.json()) as ApiEnvelope;
        if (!res.ok || data.ok === false) {
          setItems([]);
          setErrorMessage(parseApiError(res.status, data));
          setStatusMessage("Load failed");
        } else {
          const nextItems = Array.isArray(data.items) ? data.items : [];
          setItems(nextItems);
          setStatusMessage(`Loaded ${nextItems.length} record(s)`);
        }
      } catch {
        setItems([]);
        setErrorMessage("Network error while loading records");
        setStatusMessage("Load failed");
      } finally {
        setBusy(false);
      }
    },
    [baseHeaders]
  );

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadRecords(activeTab);
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [activeTab, loadRecords]);

  function buildActivePayload(): Record<string, unknown> {
    if (activeTab === "f51") return buildF51Payload(f51Form);
    if (activeTab === "f52") return buildF52Payload(f52Form);
    if (activeTab === "f53") return buildF53Payload(f53Form);
    if (activeTab === "f54") return buildF54Payload(f54Form);
    return buildF55Payload(f55Form);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await fetch(activeFeature.endpoint, {
        method: "POST",
        credentials: "include",
        headers: {
          ...baseHeaders(),
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify(buildActivePayload()),
      });
      const data = (await res.json()) as ApiEnvelope;
      if (!res.ok || data.ok === false) {
        setErrorMessage(parseApiError(res.status, data));
        setStatusMessage("Save failed");
      } else {
        setStatusMessage(`Saved ${activeFeature.code} record`);
        await loadRecords(activeTab);
      }
    } catch {
      setErrorMessage("Network error while submitting record");
      setStatusMessage("Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleInspect(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const url = `${activeFeature.endpoint}?id=${encodeURIComponent(id)}`;
      const res = await fetch(url, {
        method: "GET",
        credentials: "include",
        headers: baseHeaders(),
      });
      const data = (await res.json()) as ApiEnvelope;
      if (!res.ok || data.ok === false) {
        setErrorMessage(parseApiError(res.status, data));
      } else {
        setInspectedRecord(extractDetailRecord(data));
        setStatusMessage(`Inspected record ${id}`);
      }
    } catch {
      setErrorMessage("Network error while inspecting record");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await fetch(activeFeature.endpoint, {
        method: "DELETE",
        credentials: "include",
        headers: {
          ...baseHeaders(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id }),
      });
      const data = (await res.json()) as ApiEnvelope;
      if (!res.ok || data.ok === false) {
        setErrorMessage(parseApiError(res.status, data));
      } else {
        setInspectedRecord(null);
        setStatusMessage(`Deleted record ${id}`);
        await loadRecords(activeTab);
      }
    } catch {
      setErrorMessage("Network error while deleting record");
    } finally {
      setBusy(false);
    }
  }

  function handleTabSelect(key: FeatureKey) {
    setActiveTab(key);
    setInspectedRecord(null);
    setErrorMessage(null);
    setFilterQuery("");
  }

  function renderActiveFields() {
    if (activeTab === "f51") return <VanWestendorpFields value={f51Form} onChange={setF51Form} />;
    if (activeTab === "f52") return <PmfTrackerFields value={f52Form} onChange={setF52Form} />;
    if (activeTab === "f53") return <ProgressiveProfilingFields value={f53Form} onChange={setF53Form} />;
    if (activeTab === "f54") return <ChurnCancelFields value={f54Form} onChange={setF54Form} />;
    return <PiiScrubFields value={f55Form} onChange={setF55Form} />;
  }

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold text-slate-900">FmgMake Batch 11 Operations</h1>
        <p className="text-sm text-slate-600">{activeFeature.subtitle}</p>
      </header>

      <KpiSummaryRow
        loadedCount={items.length}
        activeCode={activeFeature.code}
        workspaceId={props.workspaceId}
      />

      <nav className="flex flex-wrap gap-2" aria-label="Batch 11 Features">
        {FEATURES.map((feat) => {
          const isActive = feat.key === activeTab;
          const buttonClass = isActive
            ? "rounded-md border border-slate-900 bg-slate-900 px-3 py-1.5 text-sm font-medium text-white"
            : "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50";
          return (
            <button
              key={feat.key}
              type="button"
              onClick={() => handleTabSelect(feat.key)}
              className={buttonClass}>
              {feat.code}: {feat.title}
            </button>
          );
        })}
      </nav>

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {errorMessage}
        </div>
      ) : null}

      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">
            {activeFeature.code} — {activeFeature.title}
          </h2>
          <span className="text-xs text-slate-500">{activeFeature.endpoint}</span>
        </div>

        {renderActiveFields()}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            {busy ? "Working..." : `Submit ${activeFeature.code}`}
          </button>
          <span className="text-sm text-slate-600">{statusMessage}</span>
        </div>
      </form>

      <RecordListSection
        items={filteredItems}
        filterQuery={filterQuery}
        busy={busy}
        onFilterChange={setFilterQuery}
        onRefresh={() => {
          void loadRecords(activeTab);
        }}
        onInspect={(id) => {
          void handleInspect(id);
        }}
        onDelete={(id) => {
          void handleDelete(id);
        }}
        inspectedRecord={inspectedRecord}
        onCloseInspect={() => setInspectedRecord(null)}
      />
    </section>
  );
}
