"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type FeatureTab = "f56" | "f57" | "f58" | "f59" | "f60";

type VocSourceChannel =
  | "app_store"
  | "google_play"
  | "g2"
  | "trustpilot"
  | "capterra"
  | "zendesk"
  | "intercom"
  | "slack"
  | "hubspot"
  | "salesforce"
  | "r21_ticket"
  | "email";

type BlockType = "matrix" | "drag_rank";

type PaymentStatus = "pending_handoff" | "paid" | "abandoned";

type BadgeTone = "emerald" | "amber" | "rose" | "slate";

type Batch12Record = Record<string, unknown>;

interface FeatureMeta {
  readonly tab: FeatureTab;
  readonly code: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
}

interface BadgeInfo {
  readonly label: string;
  readonly tone: BadgeTone;
}

interface F56FormState {
  hostname: string;
  brandName: string;
  hidePlatformBranding: boolean;
  dnsCnameVerified: boolean;
}

interface F57FormState {
  metricKey: string;
  sampleCount: string;
  baselineMean: string;
  baselineStdDev: string;
  currentScore: string;
  zThreshold: string;
  deployVersion: string;
}

interface F58FormState {
  sourceChannel: VocSourceChannel;
  externalId: string;
  reviewText: string;
  reviewer: string;
  stars: string;
}

interface F59FormState {
  blockKey: string;
  blockType: BlockType;
  viewportWidth: string;
  items: string;
  respondentId: string;
  orderedItemIds: string;
}

interface F60FormState {
  submissionKey: string;
  currency: string;
  amountCents: string;
  depositPercent: string;
  conditionMet: boolean;
  paymentStatus: PaymentStatus;
  returnBaseUrl: string;
}

interface AllFormStates {
  readonly f56: F56FormState;
  readonly f57: F57FormState;
  readonly f58: F58FormState;
  readonly f59: F59FormState;
  readonly f60: F60FormState;
}

const FEATURES: readonly FeatureMeta[] = [
  {
    tab: "f56",
    code: "R22-F56",
    slug: "multi-brand-custom-domain-form-hub",
    title: "Multi-Brand Custom-Domain Form Hub",
    description: "Manage white-labeled custom domains and DNS verification status.",
  },
  {
    tab: "f57",
    code: "R22-F57",
    slug: "real-time-anomaly-sentiment-spike",
    title: "Real-Time Anomaly & Sentiment Spike",
    description: "Evaluate metric scores against baseline z-score thresholds.",
  },
  {
    tab: "f58",
    code: "R22-F58",
    slug: "omnichannel-unify-feedback-ingest",
    title: "Omnichannel Unify-Feedback Ingest",
    description: "Ingest structured customer reviews across support and review channels.",
  },
  {
    tab: "f59",
    code: "R22-F59",
    slug: "interactive-matrix-drag-rank-blocks",
    title: "Interactive Matrix & Drag-Rank Blocks",
    description: "Configure ranking or matrix blocks with initial respondent ordering.",
  },
  {
    tab: "f60",
    code: "R22-F60",
    slug: "conditional-payment-deposit-block",
    title: "Conditional Payment & Deposit Block",
    description: "Track deposit conditions, payment status, and handoff return URLs.",
  },
];

const VOC_CHANNELS: readonly VocSourceChannel[] = [
  "app_store",
  "google_play",
  "g2",
  "trustpilot",
  "capterra",
  "zendesk",
  "intercom",
  "slack",
  "hubspot",
  "salesforce",
  "r21_ticket",
  "email",
];

const INITIAL_FORMS: AllFormStates = {
  f56: {
    hostname: "forms.acme-agency.com",
    brandName: "Acme Agency",
    hidePlatformBranding: true,
    dnsCnameVerified: false,
  },
  f57: {
    metricKey: "checkout_csat",
    sampleCount: "45",
    baselineMean: "82",
    baselineStdDev: "4",
    currentScore: "68",
    zThreshold: "2.5",
    deployVersion: "v2026.12.19",
  },
  f58: {
    sourceChannel: "g2",
    externalId: "g2-rev-9941",
    reviewText: "Fast onboarding and rock-solid survey analytics.",
    reviewer: "ops_lead_22",
    stars: "4.5",
  },
  f59: {
    blockKey: "q2-priority-rank",
    blockType: "drag_rank",
    viewportWidth: "390",
    items: "speed, security, pricing",
    respondentId: "u-1",
    orderedItemIds: "security, speed, pricing",
  },
  f60: {
    submissionKey: "event-reg-401",
    currency: "USD",
    amountCents: "20000",
    depositPercent: "25",
    conditionMet: true,
    paymentStatus: "abandoned",
    returnBaseUrl: "https://forms.fmgmake.app/resume",
  },
};

function getFeatureMeta(tab: FeatureTab): FeatureMeta {
  return FEATURES.find((item) => item.tab === tab) ?? FEATURES[0];
}

function endpointForSlug(slug: string): string {
  return `/api/v2/fmgmake/${slug}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatNestedError(errField: Record<string, unknown>, status: number, fallback: string): string {
  const code = typeof errField.code === "string" ? errField.code : "";
  const msg = typeof errField.message === "string" ? errField.message : "";
  if (code && msg) return `[${code}] ${msg}`;
  if (msg) return msg;
  if (code) return `[${code}] ${fallback} (${status})`;
  return `${fallback} (${status})`;
}

function parseErrorMessage(payload: unknown, status: number, fallback: string): string {
  if (!isRecord(payload)) return `${fallback} (${status})`;
  if (isRecord(payload.error)) return formatNestedError(payload.error, status, fallback);
  if (typeof payload.message === "string" && payload.message.length > 0) return payload.message;
  if (typeof payload.error === "string" && payload.error.length > 0) return payload.error;
  return `${fallback} (${status})`;
}

function extractRecords(payload: unknown): Batch12Record[] {
  if (!isRecord(payload)) return [];
  if (Array.isArray(payload.items)) {
    return payload.items.filter((entry): entry is Batch12Record => isRecord(entry));
  }
  if (isRecord(payload.data) && Array.isArray(payload.data.items)) {
    return payload.data.items.filter((entry): entry is Batch12Record => isRecord(entry));
  }
  return [];
}

function extractSingleRecord(payload: unknown): Batch12Record | null {
  if (!isRecord(payload)) return null;
  if (isRecord(payload.record)) return payload.record;
  if (isRecord(payload.item)) return payload.item;
  if (isRecord(payload.data)) return payload.data;
  if (typeof payload.id === "string") return payload;
  return null;
}

function readString(record: Batch12Record, key: string): string {
  const value = record[key];
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}

function getRecordId(record: Batch12Record): string {
  return readString(record, "id");
}

function getRecordTitle(record: Batch12Record, tab: FeatureTab): string {
  if (tab === "f56")
    return readString(record, "hostname") || readString(record, "brandName") || getRecordId(record);
  if (tab === "f57") return readString(record, "metricKey") || getRecordId(record);
  if (tab === "f58")
    return readString(record, "externalId") || readString(record, "sourceChannel") || getRecordId(record);
  if (tab === "f59") return readString(record, "blockKey") || getRecordId(record);
  return readString(record, "submissionKey") || getRecordId(record);
}

function getRecordSubtitle(record: Batch12Record, tab: FeatureTab): string {
  if (tab === "f56") return `Brand: ${readString(record, "brandName") || "—"}`;
  if (tab === "f57")
    return `Score: ${readString(record, "currentScore") || "—"} · Deploy: ${readString(record, "deployVersion") || "—"}`;
  if (tab === "f58") return `Channel: ${readString(record, "sourceChannel") || "—"}`;
  if (tab === "f59")
    return `Type: ${readString(record, "blockType") || "—"} · Viewport: ${readString(record, "viewportWidth") || "—"}px`;
  const currency = readString(record, "currency") || "USD";
  const amount = readString(record, "amountCents") || "0";
  const deposit = readString(record, "depositPercent") || "0";
  return `${currency} ${amount} cents · Deposit ${deposit}%`;
}

function getF60Badge(record: Batch12Record): BadgeInfo {
  const status = readString(record, "paymentStatus");
  if (status === "paid") return { label: "Paid", tone: "emerald" };
  if (status === "abandoned") return { label: "Abandoned", tone: "rose" };
  if (status === "pending_handoff") return { label: "Pending", tone: "amber" };
  return { label: "Unknown", tone: "slate" };
}

function getRecordBadge(record: Batch12Record, tab: FeatureTab): BadgeInfo {
  if (tab === "f56") {
    return record.dnsCnameVerified === true
      ? { label: "DNS Verified", tone: "emerald" }
      : { label: "Pending DNS", tone: "amber" };
  }
  if (tab === "f57") {
    if (record.anomalyDetected === true || record.isAnomaly === true) {
      return { label: "Spike Detected", tone: "rose" };
    }
    return { label: "Monitored", tone: "emerald" };
  }
  if (tab === "f58") {
    const channel = readString(record, "sourceChannel");
    return { label: channel || "Ingested", tone: "slate" };
  }
  if (tab === "f59") {
    const blockType = readString(record, "blockType");
    return { label: blockType === "matrix" ? "Matrix" : "Drag Rank", tone: "slate" };
  }
  return getF60Badge(record);
}

function badgeClasses(tone: BadgeTone): string {
  if (tone === "emerald") return "bg-emerald-50 text-emerald-700 ring-emerald-200";
  if (tone === "amber") return "bg-amber-50 text-amber-700 ring-amber-200";
  if (tone === "rose") return "bg-rose-50 text-rose-700 ring-rose-200";
  return "bg-slate-100 text-slate-700 ring-slate-200";
}

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value.length > 0 ? value : "—";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "[structured]";
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value.length > 0 ? value : "—";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "None";
    return value.map((item) => formatScalar(item)).join(", ");
  }
  if (isRecord(value)) {
    const parts = Object.entries(value).map(([k, v]) => `${k}: ${formatScalar(v)}`);
    return parts.length > 0 ? parts.join(" · ") : "Empty";
  }
  return "—";
}

function formatEntryLabel(key: string): string {
  return key.replaceAll("_", " ").replace(/([a-z])([A-Z])/g, "$1 $2");
}

function splitCommaList(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function matchesSearch(record: Batch12Record, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return true;
  return Object.values(record).some((value) => formatValue(value).toLowerCase().includes(trimmed));
}

function buildPayload(tab: FeatureTab, forms: AllFormStates): Record<string, unknown> {
  if (tab === "f56") {
    return {
      hostname: forms.f56.hostname.trim().toLowerCase(),
      brandName: forms.f56.brandName.trim(),
      hidePlatformBranding: forms.f56.hidePlatformBranding,
      dnsCnameVerified: forms.f56.dnsCnameVerified,
    };
  }
  if (tab === "f57") {
    return {
      metricKey: forms.f57.metricKey.trim(),
      sampleCount: Number(forms.f57.sampleCount),
      baselineMean: Number(forms.f57.baselineMean),
      baselineStdDev: Number(forms.f57.baselineStdDev),
      currentScore: Number(forms.f57.currentScore),
      zThreshold: Number(forms.f57.zThreshold),
      deployVersion: forms.f57.deployVersion.trim(),
    };
  }
  if (tab === "f58") {
    return {
      sourceChannel: forms.f58.sourceChannel,
      externalId: forms.f58.externalId.trim(),
      rawPayload: {
        reviewText: forms.f58.reviewText.trim(),
        reviewer: forms.f58.reviewer.trim(),
        stars: Number(forms.f58.stars),
      },
    };
  }
  if (tab === "f59") {
    return {
      blockKey: forms.f59.blockKey.trim(),
      blockType: forms.f59.blockType,
      viewportWidth: Number(forms.f59.viewportWidth),
      items: splitCommaList(forms.f59.items),
      submissions: [
        {
          respondentId: forms.f59.respondentId.trim(),
          orderedItemIds: splitCommaList(forms.f59.orderedItemIds),
        },
      ],
    };
  }
  return {
    submissionKey: forms.f60.submissionKey.trim(),
    currency: forms.f60.currency.trim().toUpperCase(),
    amountCents: Number(forms.f60.amountCents),
    depositPercent: Number(forms.f60.depositPercent),
    conditionMet: forms.f60.conditionMet,
    paymentStatus: forms.f60.paymentStatus,
    returnBaseUrl: forms.f60.returnBaseUrl.trim(),
  };
}

function F56FormFields(props: {
  readonly value: F56FormState;
  readonly onChange: (next: F56FormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Hostname</span>
        <input
          type="text"
          value={value.hostname}
          onChange={(e) => onChange({ ...value, hostname: e.target.value })}
          placeholder="forms.acme-agency.com"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Brand Name</span>
        <input
          type="text"
          value={value.brandName}
          onChange={(e) => onChange({ ...value, brandName: e.target.value })}
          placeholder="Acme Agency"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={value.hidePlatformBranding}
          onChange={(e) => onChange({ ...value, hidePlatformBranding: e.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        <span>Hide platform branding</span>
      </label>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={value.dnsCnameVerified}
          onChange={(e) => onChange({ ...value, dnsCnameVerified: e.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        <span>DNS CNAME verified</span>
      </label>
    </div>
  );
}

function F57FormFields(props: {
  readonly value: F57FormState;
  readonly onChange: (next: F57FormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Metric Key</span>
        <input
          type="text"
          value={value.metricKey}
          onChange={(e) => onChange({ ...value, metricKey: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Sample Count</span>
        <input
          type="number"
          min={0}
          value={value.sampleCount}
          onChange={(e) => onChange({ ...value, sampleCount: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Baseline Mean</span>
        <input
          type="number"
          step="any"
          value={value.baselineMean}
          onChange={(e) => onChange({ ...value, baselineMean: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Baseline Std Dev</span>
        <input
          type="number"
          step="any"
          min={0.0001}
          value={value.baselineStdDev}
          onChange={(e) => onChange({ ...value, baselineStdDev: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Current Score</span>
        <input
          type="number"
          step="any"
          value={value.currentScore}
          onChange={(e) => onChange({ ...value, currentScore: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Z Threshold</span>
        <input
          type="number"
          step="0.1"
          min={1}
          max={6}
          value={value.zThreshold}
          onChange={(e) => onChange({ ...value, zThreshold: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm sm:col-span-2 lg:col-span-3">
        <span className="font-medium text-slate-700">Deploy Version</span>
        <input
          type="text"
          value={value.deployVersion}
          onChange={(e) => onChange({ ...value, deployVersion: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
    </div>
  );
}

function F58FormFields(props: {
  readonly value: F58FormState;
  readonly onChange: (next: F58FormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Source Channel</span>
        <select
          value={value.sourceChannel}
          onChange={(e) => onChange({ ...value, sourceChannel: e.target.value as VocSourceChannel })}
          className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
          {VOC_CHANNELS.map((channel) => (
            <option key={channel} value={channel}>
              {channel}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">External ID</span>
        <input
          type="text"
          value={value.externalId}
          onChange={(e) => onChange({ ...value, externalId: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm sm:col-span-2">
        <span className="font-medium text-slate-700">Review Text</span>
        <input
          type="text"
          value={value.reviewText}
          onChange={(e) => onChange({ ...value, reviewText: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Reviewer</span>
        <input
          type="text"
          value={value.reviewer}
          onChange={(e) => onChange({ ...value, reviewer: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Stars</span>
        <input
          type="number"
          step="0.5"
          min={0}
          max={5}
          value={value.stars}
          onChange={(e) => onChange({ ...value, stars: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
    </div>
  );
}

function F59FormFields(props: {
  readonly value: F59FormState;
  readonly onChange: (next: F59FormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Block Key</span>
        <input
          type="text"
          value={value.blockKey}
          onChange={(e) => onChange({ ...value, blockKey: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Block Type</span>
        <select
          value={value.blockType}
          onChange={(e) => onChange({ ...value, blockType: e.target.value as BlockType })}
          className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
          <option value="matrix">matrix</option>
          <option value="drag_rank">drag_rank</option>
        </select>
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Viewport Width (px)</span>
        <input
          type="number"
          min={280}
          max={4096}
          value={value.viewportWidth}
          onChange={(e) => onChange({ ...value, viewportWidth: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm sm:col-span-2 lg:col-span-3">
        <span className="font-medium text-slate-700">Items (comma-separated)</span>
        <input
          type="text"
          value={value.items}
          onChange={(e) => onChange({ ...value, items: e.target.value })}
          placeholder="speed, security, pricing"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Respondent ID</span>
        <input
          type="text"
          value={value.respondentId}
          onChange={(e) => onChange({ ...value, respondentId: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm sm:col-span-2">
        <span className="font-medium text-slate-700">Ordered Item IDs (comma-separated)</span>
        <input
          type="text"
          value={value.orderedItemIds}
          onChange={(e) => onChange({ ...value, orderedItemIds: e.target.value })}
          placeholder="security, speed, pricing"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
    </div>
  );
}

function F60FormFields(props: {
  readonly value: F60FormState;
  readonly onChange: (next: F60FormState) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Submission Key</span>
        <input
          type="text"
          value={value.submissionKey}
          onChange={(e) => onChange({ ...value, submissionKey: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Currency</span>
        <input
          type="text"
          value={value.currency}
          onChange={(e) => onChange({ ...value, currency: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Amount (cents)</span>
        <input
          type="number"
          min={100}
          value={value.amountCents}
          onChange={(e) => onChange({ ...value, amountCents: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Deposit Percent</span>
        <input
          type="number"
          min={10}
          max={100}
          value={value.depositPercent}
          onChange={(e) => onChange({ ...value, depositPercent: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">Payment Status</span>
        <select
          value={value.paymentStatus}
          onChange={(e) => onChange({ ...value, paymentStatus: e.target.value as PaymentStatus })}
          className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
          <option value="pending_handoff">pending_handoff</option>
          <option value="paid">paid</option>
          <option value="abandoned">abandoned</option>
        </select>
      </label>
      <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={value.conditionMet}
          onChange={(e) => onChange({ ...value, conditionMet: e.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        <span>Condition met</span>
      </label>
      <label className="space-y-1 text-sm sm:col-span-2 lg:col-span-3">
        <span className="font-medium text-slate-700">Return Base URL</span>
        <input
          type="url"
          value={value.returnBaseUrl}
          onChange={(e) => onChange({ ...value, returnBaseUrl: e.target.value })}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
    </div>
  );
}

function ActiveFormSection(props: {
  readonly tab: FeatureTab;
  readonly forms: AllFormStates;
  readonly onUpdateF56: (next: F56FormState) => void;
  readonly onUpdateF57: (next: F57FormState) => void;
  readonly onUpdateF58: (next: F58FormState) => void;
  readonly onUpdateF59: (next: F59FormState) => void;
  readonly onUpdateF60: (next: F60FormState) => void;
}) {
  if (props.tab === "f56") return <F56FormFields value={props.forms.f56} onChange={props.onUpdateF56} />;
  if (props.tab === "f57") return <F57FormFields value={props.forms.f57} onChange={props.onUpdateF57} />;
  if (props.tab === "f58") return <F58FormFields value={props.forms.f58} onChange={props.onUpdateF58} />;
  if (props.tab === "f59") return <F59FormFields value={props.forms.f59} onChange={props.onUpdateF59} />;
  return <F60FormFields value={props.forms.f60} onChange={props.onUpdateF60} />;
}

function KpiRow(props: {
  readonly loadedCount: number;
  readonly activeCode: string;
  readonly workspaceId: string;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Loaded Records</p>
        <p className="mt-1 text-2xl font-semibold text-slate-900">{props.loadedCount}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Active Feature</p>
        <p className="mt-1 text-2xl font-semibold text-slate-900">{props.activeCode}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Workspace Org ID</p>
        <p className="mt-1 truncate text-sm font-semibold text-slate-900">{props.workspaceId}</p>
      </div>
    </div>
  );
}

function RecordDetailCard(props: { readonly record: Batch12Record; readonly onClose: () => void }) {
  const entries = Object.entries(props.record);
  return (
    <div className="space-y-3 rounded-lg border border-slate-300 bg-slate-50 p-4">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-slate-900">Record Details</h4>
        <button
          type="button"
          onClick={props.onClose}
          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700">
          Close
        </button>
      </div>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {entries.map(([key, value]) => (
          <div key={key} className="rounded border border-slate-200 bg-white p-2.5">
            <dt className="text-xs font-medium text-slate-500 capitalize">{formatEntryLabel(key)}</dt>
            <dd className="mt-0.5 text-sm break-words text-slate-900">{formatValue(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function RecordList(props: {
  readonly records: readonly Batch12Record[];
  readonly tab: FeatureTab;
  readonly busy: boolean;
  readonly onInspect: (id: string) => void;
  readonly onDelete: (id: string) => void;
}) {
  if (props.records.length === 0) {
    return (
      <p className="rounded-md border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
        No matching records stored for this feature.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
      {props.records.map((record) => {
        const id = getRecordId(record);
        const badge = getRecordBadge(record, props.tab);
        return (
          <li key={id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm font-semibold text-slate-900">
                  {getRecordTitle(record, props.tab)}
                </span>
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${badgeClasses(badge.tone)}`}>
                  {badge.label}
                </span>
              </div>
              <p className="text-xs text-slate-600">{getRecordSubtitle(record, props.tab)}</p>
              <p className="text-[11px] text-slate-400">ID: {id || "—"}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={props.busy || id.length === 0}
                onClick={() => props.onInspect(id)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-50">
                Inspect
              </button>
              <button
                type="button"
                disabled={props.busy || id.length === 0}
                onClick={() => props.onDelete(id)}
                className="rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 disabled:opacity-50">
                Delete
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function Batch12OperationsPanel(props: { readonly workspaceId: string }) {
  const [activeTab, setActiveTab] = useState<FeatureTab>("f56");
  const [forms, setForms] = useState<AllFormStates>(INITIAL_FORMS);
  const [records, setRecords] = useState<Batch12Record[]>([]);
  const [inspectedRecord, setInspectedRecord] = useState<Batch12Record | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusMessage, setStatusMessage] = useState<string>("Ready");
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  const activeFeature = getFeatureMeta(activeTab);

  const requestHeaders = useCallback(
    (extra?: Record<string, string>): Record<string, string> => ({
      "x-workspace-org-id": props.workspaceId,
      ...extra,
    }),
    [props.workspaceId]
  );

  const loadRecords = useCallback(
    async (tab: FeatureTab) => {
      const feature = getFeatureMeta(tab);
      setBusy(true);
      setErrorBanner(null);
      try {
        const res = await fetch(endpointForSlug(feature.slug), {
          method: "GET",
          credentials: "include",
          headers: requestHeaders(),
        });
        const payload: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          setRecords([]);
          setErrorBanner(parseErrorMessage(payload, res.status, "Failed to load records"));
          setStatusMessage(`Load failed (${res.status})`);
          return;
        }
        const loaded = extractRecords(payload);
        setRecords(loaded);
        setStatusMessage(`Loaded ${loaded.length} records`);
      } catch {
        setErrorBanner("Network error while loading records.");
        setStatusMessage("Network error");
      } finally {
        setBusy(false);
      }
    },
    [requestHeaders]
  );

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadRecords(activeTab);
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [activeTab, loadRecords]);

  const filteredRecords = useMemo(
    () => records.filter((record) => matchesSearch(record, searchQuery)),
    [records, searchQuery]
  );

  async function handleSubmit() {
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(endpointForSlug(activeFeature.slug), {
        method: "POST",
        credentials: "include",
        headers: requestHeaders({
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        }),
        body: JSON.stringify(buildPayload(activeTab, forms)),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorBanner(parseErrorMessage(payload, res.status, "Failed to save record"));
        setStatusMessage(`Save failed (${res.status})`);
        return;
      }
      setStatusMessage(`Saved ${activeFeature.code} record`);
      await loadRecords(activeTab);
    } catch {
      setErrorBanner("Network error while submitting record.");
      setStatusMessage("Network error");
    } finally {
      setBusy(false);
    }
  }

  async function handleInspect(id: string) {
    setBusy(true);
    setErrorBanner(null);
    try {
      const url = `${endpointForSlug(activeFeature.slug)}?id=${encodeURIComponent(id)}`;
      const res = await fetch(url, {
        method: "GET",
        credentials: "include",
        headers: requestHeaders(),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorBanner(parseErrorMessage(payload, res.status, "Failed to inspect record"));
        return;
      }
      const detail = extractSingleRecord(payload);
      if (!detail) {
        setErrorBanner("Record details were unavailable in the response.");
        return;
      }
      setInspectedRecord(detail);
      setStatusMessage(`Inspecting ${id}`);
    } catch {
      setErrorBanner("Network error while inspecting record.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(endpointForSlug(activeFeature.slug), {
        method: "DELETE",
        credentials: "include",
        headers: requestHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ id }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorBanner(parseErrorMessage(payload, res.status, "Failed to delete record"));
        return;
      }
      if (inspectedRecord && getRecordId(inspectedRecord) === id) {
        setInspectedRecord(null);
      }
      setStatusMessage(`Deleted record ${id}`);
      await loadRecords(activeTab);
    } catch {
      setErrorBanner("Network error while deleting record.");
    } finally {
      setBusy(false);
    }
  }

  function selectTab(nextTab: FeatureTab) {
    setActiveTab(nextTab);
    setInspectedRecord(null);
    setSearchQuery("");
    setErrorBanner(null);
  }

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold text-slate-900">FmgMake Batch 12 Operations</h1>
        <p className="text-sm text-slate-600">
          Structured management for custom-domain hubs, anomaly spikes, omnichannel feedback, matrix/drag-rank
          blocks, and conditional payment deposits.
        </p>
      </header>

      <KpiRow loadedCount={records.length} activeCode={activeFeature.code} workspaceId={props.workspaceId} />

      {errorBanner ? (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {errorBanner}
        </div>
      ) : null}

      <nav className="flex flex-wrap gap-2" aria-label="Batch 12 Features">
        {FEATURES.map((feat) => {
          const isActive = feat.tab === activeTab;
          return (
            <button
              key={feat.tab}
              type="button"
              onClick={() => selectTab(feat.tab)}
              className={`rounded-md border px-3 py-1.5 text-sm font-medium ${
                isActive
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}>
              {feat.code}: {feat.title}
            </button>
          );
        })}
      </nav>

      <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-900">
              {activeFeature.code} — {activeFeature.title}
            </h2>
            <span className="text-xs text-slate-500">{endpointForSlug(activeFeature.slug)}</span>
          </div>
          <p className="text-sm text-slate-600">{activeFeature.description}</p>
        </div>

        <ActiveFormSection
          tab={activeTab}
          forms={forms}
          onUpdateF56={(next) => setForms((prev) => ({ ...prev, f56: next }))}
          onUpdateF57={(next) => setForms((prev) => ({ ...prev, f57: next }))}
          onUpdateF58={(next) => setForms((prev) => ({ ...prev, f58: next }))}
          onUpdateF59={(next) => setForms((prev) => ({ ...prev, f59: next }))}
          onUpdateF60={(next) => setForms((prev) => ({ ...prev, f60: next }))}
        />

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSubmit()}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
            {busy ? "Working..." : `Submit ${activeFeature.code}`}
          </button>
          <span className="text-sm text-slate-600">{statusMessage}</span>
        </div>
      </div>

      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-base font-semibold text-slate-900">
            Persisted Records ({filteredRecords.length})
          </h3>
          <div className="flex items-center gap-2">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter records..."
              aria-label="Filter records"
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm sm:w-64"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void loadRecords(activeTab)}
              className="shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 disabled:opacity-50">
              Refresh
            </button>
          </div>
        </div>

        {inspectedRecord ? (
          <RecordDetailCard record={inspectedRecord} onClose={() => setInspectedRecord(null)} />
        ) : null}

        <RecordList
          records={filteredRecords}
          tab={activeTab}
          busy={busy}
          onInspect={(id) => void handleInspect(id)}
          onDelete={(id) => void handleDelete(id)}
        />
      </div>
    </section>
  );
}
