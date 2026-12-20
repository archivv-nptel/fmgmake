"use client";

import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { BATCH7_CONTRACTS } from "./schemas";

type FeatureTabKey = "f31" | "f32" | "f33" | "f34" | "f35";

type F32HookPoint = "before_submit" | "after_submit" | "on_render" | "on_export";
type F33ComplianceRegime = "gdpr" | "dpdp" | "ccpa" | "lgpd" | "default";
type F34MutationEntity = "response" | "draft" | "preference";
type F34MutationOp = "upsert" | "delete";

interface KeyValuePair {
  readonly id: string;
  readonly key: string;
  readonly value: string;
}

interface ImageDigestRow {
  readonly id: string;
  readonly image: string;
  readonly sha256: string;
}

interface PwaMutationRow {
  readonly id: string;
  readonly mutationId: string;
  readonly entity: F34MutationEntity;
  readonly op: F34MutationOp;
}

interface ActionRow {
  readonly id: string;
  readonly value: string;
}

interface F31RecordDto {
  readonly id: string;
  readonly releaseVersion: string;
  readonly helmChartName: string;
  readonly targetCluster: string;
  readonly airGappedRegistry: string;
  readonly imageDigestsJson: readonly { readonly image: string; readonly sha256: string }[];
  readonly bundleSignatureHex: string;
  readonly reconciliationState: string;
  readonly bootEstimateSec: number;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: string;
}

interface F32RecordDto {
  readonly id: string;
  readonly pluginId: string;
  readonly pluginVersion: string;
  readonly hookPoint: string;
  readonly grantedCapabilities: readonly string[];
  readonly sandboxColdStartMs: number;
  readonly executionReceiptHash: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: string;
}

interface F33RecordDto {
  readonly id: string;
  readonly localeCode: string;
  readonly textDirection: string;
  readonly complianceRegime: string;
  readonly extractedKeyCount: number;
  readonly estimatedGzipBytes: number;
  readonly bundleHashHex: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: string;
}

interface F34RecordDto {
  readonly id: string;
  readonly deviceId: string;
  readonly syncCursorSeq: number;
  readonly appliedMutationsCount: number;
  readonly encryptedPushSubB64: string | null;
  readonly serviceWorkerVersion: string;
  readonly offlineQueueDepth: number;
  readonly cursorDigestHex: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: string;
}

interface F35RecordDto {
  readonly id: string;
  readonly domainGoal: string;
  readonly maxSteps: number;
  readonly executedSteps: number;
  readonly terminationReason: string;
  readonly spinUpLatencyMs: number;
  readonly traceHashHex: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: string;
}

type AnyBatch7Record = F31RecordDto | F32RecordDto | F33RecordDto | F34RecordDto | F35RecordDto;

interface FeatureTabMeta {
  readonly key: FeatureTabKey;
  readonly featureId: string;
  readonly label: string;
  readonly slug: string;
  readonly slaDesc: string;
  readonly submitLabel: string;
}

interface KpiMetric {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
}

interface NoticeState {
  readonly tone: "neutral" | "success" | "error";
  readonly text: string;
}

interface ListResponseShape<T> {
  readonly count?: number;
  readonly items?: readonly T[];
  readonly error?: string;
}

interface F31FormState {
  readonly releaseVersion: string;
  readonly helmChartName: string;
  readonly targetCluster: string;
  readonly airGappedRegistry: string;
  readonly imageDigests: readonly ImageDigestRow[];
  readonly simulateRegistryDegraded: boolean;
}

interface F32FormState {
  readonly pluginId: string;
  readonly pluginVersion: string;
  readonly hookPoint: F32HookPoint;
  readonly capabilitiesText: string;
  readonly payloadPairs: readonly KeyValuePair[];
  readonly simulateSandboxDegraded: boolean;
}

interface F33FormState {
  readonly localeCode: string;
  readonly complianceRegime: F33ComplianceRegime;
  readonly messages: readonly KeyValuePair[];
}

interface F34FormState {
  readonly deviceId: string;
  readonly lastCursorSeq: number;
  readonly serviceWorkerVersion: string;
  readonly pushSubscription: string;
  readonly mutations: readonly PwaMutationRow[];
  readonly simulateOfflineQueueDegraded: boolean;
}

interface F35FormState {
  readonly domainGoal: string;
  readonly maxSteps: number;
  readonly plannedActions: readonly ActionRow[];
  readonly simulateModelDegraded: boolean;
}

const FEATURE_TABS: readonly FeatureTabMeta[] = [
  {
    key: "f31",
    featureId: BATCH7_CONTRACTS.f31.featureId,
    label: "Sovereign Docker/Helm Bundle",
    slug: BATCH7_CONTRACTS.f31.routeSlug,
    slaDesc: BATCH7_CONTRACTS.f31.slaDesc,
    submitLabel: "Reconcile Sovereign Bundle",
  },
  {
    key: "f32",
    featureId: BATCH7_CONTRACTS.f32.featureId,
    label: "Sandboxed Plugin Runtime",
    slug: BATCH7_CONTRACTS.f32.routeSlug,
    slaDesc: BATCH7_CONTRACTS.f32.slaDesc,
    submitLabel: "Execute Plugin Hook",
  },
  {
    key: "f33",
    featureId: BATCH7_CONTRACTS.f33.featureId,
    label: "Full i18n RTL Compliance Pack",
    slug: BATCH7_CONTRACTS.f33.routeSlug,
    slaDesc: BATCH7_CONTRACTS.f33.slaDesc,
    submitLabel: "Publish Locale Pack",
  },
  {
    key: "f34",
    featureId: BATCH7_CONTRACTS.f34.featureId,
    label: "Offline-First PWA & Push Sync",
    slug: BATCH7_CONTRACTS.f34.routeSlug,
    slaDesc: BATCH7_CONTRACTS.f34.slaDesc,
    submitLabel: "Sync Offline Mutations",
  },
  {
    key: "f35",
    featureId: BATCH7_CONTRACTS.f35.featureId,
    label: "Autonomous Domain Agent v2",
    slug: BATCH7_CONTRACTS.f35.routeSlug,
    slaDesc: BATCH7_CONTRACTS.f35.slaDesc,
    submitLabel: "Run Autonomous Agent",
  },
];

const DEFAULT_SHA = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const INITIAL_F31: F31FormState = {
  releaseVersion: "v1.4.0",
  helmChartName: "fmgmake-sovereign",
  targetCluster: "eu-sovereign-01",
  airGappedRegistry: "registry.internal.local:5000/fmgmake",
  imageDigests: [{ id: "img-1", image: "fmgmake-web", sha256: DEFAULT_SHA }],
  simulateRegistryDegraded: false,
};

const INITIAL_F32: F32FormState = {
  pluginId: "acme.response-enricher",
  pluginVersion: "1.2.0",
  hookPoint: "after_submit",
  capabilitiesText: "response:read, response:transform",
  payloadPairs: [{ id: "kv-1", key: "surveyId", value: "srv_01" }],
  simulateSandboxDegraded: false,
};

const INITIAL_F33: F33FormState = {
  localeCode: "ar-SA",
  complianceRegime: "gdpr",
  messages: [
    { id: "msg-1", key: "form.welcome", value: "مرحبا {name}" },
    { id: "msg-2", key: "form.submit", value: "إرسال" },
  ],
};

const INITIAL_F34: F34FormState = {
  deviceId: "dev_mobile_01",
  lastCursorSeq: 0,
  serviceWorkerVersion: "fmgmake-sw-v1",
  pushSubscription: "",
  mutations: [{ id: "mut-1", mutationId: "mut_001", entity: "response", op: "upsert" }],
  simulateOfflineQueueDegraded: false,
};

const INITIAL_F35: F35FormState = {
  domainGoal: "Optimize survey completion drop-off on step 3",
  maxSteps: 4,
  plannedActions: [
    { id: "act-1", value: "inspect_funnel" },
    { id: "act-2", value: "propose_copy" },
    { id: "act-3", value: "validate_schema" },
    { id: "act-4", value: "emit_summary" },
  ],
  simulateModelDegraded: false,
};

const STATUS_BADGE_MAP: Readonly<Record<string, string>> = {
  reconciled: "bg-emerald-50 text-emerald-700 border-emerald-200",
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  published: "bg-emerald-50 text-emerald-700 border-emerald-200",
  synced: "bg-emerald-50 text-emerald-700 border-emerald-200",
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  degraded: "bg-amber-50 text-amber-800 border-amber-200",
  degraded_fallback: "bg-amber-50 text-amber-800 border-amber-200",
  queued: "bg-blue-50 text-blue-700 border-blue-200",
  failed: "bg-rose-50 text-rose-700 border-rose-200",
  denied: "bg-rose-50 text-rose-700 border-rose-200",
};

const NOTICE_STYLE_MAP: Readonly<Record<NoticeState["tone"], string>> = {
  neutral: "border-slate-200 bg-slate-50 text-slate-700",
  success: "border-emerald-200 bg-emerald-50 text-emerald-800",
  error: "border-rose-200 bg-rose-50 text-rose-800",
};

function makeRowId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function getTabMeta(key: FeatureTabKey): FeatureTabMeta {
  return FEATURE_TABS.find((tab) => tab.key === key) ?? FEATURE_TABS[0];
}

function buildRequestHeaders(workspaceId: string, isPost: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (isPost) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  const trimmedWorkspace = workspaceId.trim();
  if (trimmedWorkspace.length > 0) {
    headers["x-workspace-org-id"] = trimmedWorkspace;
  }
  return headers;
}

function getBadgeClass(status: string): string {
  const normalized = status.toLowerCase();
  return STATUS_BADGE_MAP[normalized] ?? "bg-slate-100 text-slate-700 border-slate-200";
}

function shortHash(value: string): string {
  if (value.length <= 14) {
    return value;
  }
  return `${value.slice(0, 12)}…`;
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString();
}

function getRecordStatus(tab: FeatureTabKey, record: AnyBatch7Record): string {
  if (tab === "f31") {
    return (record as F31RecordDto).reconciliationState;
  }
  return (record as F32RecordDto | F33RecordDto | F34RecordDto | F35RecordDto).status;
}

function buildRecordSearchText(tab: FeatureTabKey, record: AnyBatch7Record): string {
  switch (tab) {
    case "f31": {
      const r = record as F31RecordDto;
      return `${r.id} ${r.releaseVersion} ${r.helmChartName} ${r.targetCluster} ${r.airGappedRegistry} ${r.reconciliationState}`.toLowerCase();
    }
    case "f32": {
      const r = record as F32RecordDto;
      return `${r.id} ${r.pluginId} ${r.pluginVersion} ${r.hookPoint} ${r.grantedCapabilities.join(" ")} ${r.status}`.toLowerCase();
    }
    case "f33": {
      const r = record as F33RecordDto;
      return `${r.id} ${r.localeCode} ${r.textDirection} ${r.complianceRegime} ${r.status}`.toLowerCase();
    }
    case "f34": {
      const r = record as F34RecordDto;
      return `${r.id} ${r.deviceId} ${r.serviceWorkerVersion} ${r.status}`.toLowerCase();
    }
    case "f35": {
      const r = record as F35RecordDto;
      return `${r.id} ${r.domainGoal} ${r.terminationReason} ${r.status}`.toLowerCase();
    }
  }
}

function computeF31Kpis(items: readonly F31RecordDto[]): readonly KpiMetric[] {
  const degraded = items.filter((item) => item.degradedFallback).length;
  const avgBoot =
    items.length === 0
      ? 0
      : Math.round(items.reduce((sum, item) => sum + item.bootEstimateSec, 0) / items.length);
  const totalImages = items.reduce((sum, item) => sum + item.imageDigestsJson.length, 0);
  return [
    { label: "Total Releases", value: String(items.length), hint: "Loaded bundle records" },
    { label: "Avg Boot Estimate", value: `${String(avgBoot)}s`, hint: BATCH7_CONTRACTS.f31.slaDesc },
    { label: "Image Digests", value: String(totalImages), hint: "Pinned SHA-256 digests" },
    { label: "Degraded Fallbacks", value: String(degraded), hint: "Registry fallback events" },
  ];
}

function computeF32Kpis(items: readonly F32RecordDto[]): readonly KpiMetric[] {
  const degraded = items.filter((item) => item.degradedFallback).length;
  const avgStart =
    items.length === 0
      ? 0
      : Math.round(items.reduce((sum, item) => sum + item.sandboxColdStartMs, 0) / items.length);
  const totalCaps = items.reduce((sum, item) => sum + item.grantedCapabilities.length, 0);
  return [
    { label: "Plugin Runs", value: String(items.length), hint: "Loaded hook executions" },
    { label: "Avg Cold Start", value: `${String(avgStart)}ms`, hint: BATCH7_CONTRACTS.f32.slaDesc },
    { label: "Granted Capabilities", value: String(totalCaps), hint: "Across loaded runs" },
    { label: "Degraded Fallbacks", value: String(degraded), hint: "Sandbox fallback events" },
  ];
}

function computeF33Kpis(items: readonly F33RecordDto[]): readonly KpiMetric[] {
  const rtlCount = items.filter((item) => item.textDirection.toLowerCase() === "rtl").length;
  const totalKeys = items.reduce((sum, item) => sum + item.extractedKeyCount, 0);
  const avgBytes =
    items.length === 0
      ? 0
      : Math.round(items.reduce((sum, item) => sum + item.estimatedGzipBytes, 0) / items.length);
  return [
    { label: "Locale Packs", value: String(items.length), hint: "Published override bundles" },
    { label: "RTL Locales", value: String(rtlCount), hint: "Right-to-left enabled" },
    { label: "Total Keys", value: String(totalKeys), hint: "Extracted ICU message keys" },
    { label: "Avg Bundle Size", value: `${String(avgBytes)} B`, hint: BATCH7_CONTRACTS.f33.slaDesc },
  ];
}

function computeF34Kpis(items: readonly F34RecordDto[]): readonly KpiMetric[] {
  const totalMutations = items.reduce((sum, item) => sum + item.appliedMutationsCount, 0);
  const maxQueue = items.reduce((max, item) => Math.max(max, item.offlineQueueDepth), 0);
  const degraded = items.filter((item) => item.degradedFallback).length;
  return [
    { label: "Sync Cursors", value: String(items.length), hint: "Device sync checkpoints" },
    { label: "Applied Mutations", value: String(totalMutations), hint: "Committed offline ops" },
    { label: "Peak Queue Depth", value: String(maxQueue), hint: "Pending offline mutations" },
    { label: "Degraded Fallbacks", value: String(degraded), hint: BATCH7_CONTRACTS.f34.slaDesc },
  ];
}

function computeF35Kpis(items: readonly F35RecordDto[]): readonly KpiMetric[] {
  const degraded = items.filter((item) => item.degradedFallback).length;
  const totalSteps = items.reduce((sum, item) => sum + item.executedSteps, 0);
  const avgSpin =
    items.length === 0
      ? 0
      : Math.round(items.reduce((sum, item) => sum + item.spinUpLatencyMs, 0) / items.length);
  return [
    { label: "Agent Runs", value: String(items.length), hint: "Autonomous executions" },
    { label: "Avg Spin-Up", value: `${String(avgSpin)}ms`, hint: BATCH7_CONTRACTS.f35.slaDesc },
    { label: "Executed Steps", value: String(totalSteps), hint: "Completed graph steps" },
    { label: "Degraded Fallbacks", value: String(degraded), hint: "Model fallback runs" },
  ];
}

function computeKpis(tab: FeatureTabKey, records: readonly AnyBatch7Record[]): readonly KpiMetric[] {
  switch (tab) {
    case "f31":
      return computeF31Kpis(records as readonly F31RecordDto[]);
    case "f32":
      return computeF32Kpis(records as readonly F32RecordDto[]);
    case "f33":
      return computeF33Kpis(records as readonly F33RecordDto[]);
    case "f34":
      return computeF34Kpis(records as readonly F34RecordDto[]);
    case "f35":
      return computeF35Kpis(records as readonly F35RecordDto[]);
  }
}

function buildF31Payload(state: F31FormState): Record<string, unknown> {
  return {
    releaseVersion: state.releaseVersion.trim(),
    helmChartName: state.helmChartName.trim(),
    targetCluster: state.targetCluster.trim(),
    airGappedRegistry: state.airGappedRegistry.trim(),
    imageDigests: state.imageDigests
      .filter((row) => row.image.trim().length > 0 && row.sha256.trim().length > 0)
      .map((row) => ({ image: row.image.trim(), sha256: row.sha256.trim() })),
    simulateRegistryDegraded: state.simulateRegistryDegraded,
  };
}

function buildF32Payload(state: F32FormState): Record<string, unknown> {
  const hookPayloadJson: Record<string, string> = {};
  for (const pair of state.payloadPairs) {
    const key = pair.key.trim();
    if (key.length > 0) {
      hookPayloadJson[key] = pair.value;
    }
  }
  const requestedCapabilities = state.capabilitiesText
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return {
    pluginId: state.pluginId.trim(),
    pluginVersion: state.pluginVersion.trim(),
    hookPoint: state.hookPoint,
    requestedCapabilities,
    hookPayloadJson,
    simulateSandboxDegraded: state.simulateSandboxDegraded,
  };
}

function buildF33Payload(state: F33FormState): Record<string, unknown> {
  const messages: Record<string, string> = {};
  for (const pair of state.messages) {
    const key = pair.key.trim();
    if (key.length > 0 && pair.value.trim().length > 0) {
      messages[key] = pair.value;
    }
  }
  return {
    localeCode: state.localeCode.trim(),
    complianceRegime: state.complianceRegime,
    messages,
  };
}

function buildF34Payload(state: F34FormState): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    deviceId: state.deviceId.trim(),
    lastCursorSeq: state.lastCursorSeq,
    serviceWorkerVersion: state.serviceWorkerVersion.trim(),
    mutations: state.mutations
      .filter((row) => row.mutationId.trim().length > 0)
      .map((row) => ({
        mutationId: row.mutationId.trim(),
        entity: row.entity,
        op: row.op,
      })),
    simulateOfflineQueueDegraded: state.simulateOfflineQueueDegraded,
  };
  const subscription = state.pushSubscription.trim();
  if (subscription.length >= 8) {
    payload.pushSubscriptionJson = subscription;
  }
  return payload;
}

function buildF35Payload(state: F35FormState): Record<string, unknown> {
  return {
    domainGoal: state.domainGoal.trim(),
    maxSteps: state.maxSteps,
    plannedActions: state.plannedActions.map((row) => row.value.trim()).filter((v) => v.length > 0),
    simulateModelDegraded: state.simulateModelDegraded,
  };
}

function StatusBadge(props: { readonly status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${getBadgeClass(
        props.status
      )}`}>
      {props.status}
    </span>
  );
}

function KpiGrid(props: { readonly metrics: readonly KpiMetric[] }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {props.metrics.map((metric) => (
        <div key={metric.label} className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">{metric.label}</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">{metric.value}</p>
          <p className="mt-1 text-xs text-slate-500">{metric.hint}</p>
        </div>
      ))}
    </div>
  );
}

function F31BundleForm(props: {
  readonly state: F31FormState;
  readonly onChange: (next: F31FormState) => void;
}) {
  const { state, onChange } = props;

  const updateDigest = (id: string, field: "image" | "sha256", value: string) => {
    onChange({
      ...state,
      imageDigests: state.imageDigests.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    });
  };

  const addDigest = () => {
    onChange({
      ...state,
      imageDigests: [...state.imageDigests, { id: makeRowId("img"), image: "", sha256: "" }],
    });
  };

  const removeDigest = (id: string) => {
    if (state.imageDigests.length <= 1) {
      return;
    }
    onChange({
      ...state,
      imageDigests: state.imageDigests.filter((row) => row.id !== id),
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Release Version</span>
          <input
            type="text"
            required
            value={state.releaseVersion}
            onChange={(event) => onChange({ ...state, releaseVersion: event.target.value })}
            placeholder="v1.4.0"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Helm Chart Name</span>
          <input
            type="text"
            required
            value={state.helmChartName}
            onChange={(event) => onChange({ ...state, helmChartName: event.target.value })}
            placeholder="fmgmake-sovereign"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Target Cluster</span>
          <input
            type="text"
            required
            value={state.targetCluster}
            onChange={(event) => onChange({ ...state, targetCluster: event.target.value })}
            placeholder="eu-sovereign-01"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Air-Gapped Registry</span>
          <input
            type="text"
            required
            value={state.airGappedRegistry}
            onChange={(event) => onChange({ ...state, airGappedRegistry: event.target.value })}
            placeholder="registry.internal.local:5000/fmgmake"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-slate-700">Container Image Digests</span>
          <button
            type="button"
            onClick={addDigest}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
            Add Digest
          </button>
        </div>
        {state.imageDigests.map((row) => (
          <div key={row.id} className="grid grid-cols-1 gap-2 md:grid-cols-12">
            <input
              type="text"
              aria-label="Image name"
              required
              value={row.image}
              onChange={(event) => updateDigest(row.id, "image", event.target.value)}
              placeholder="fmgmake-web"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm md:col-span-4"
            />
            <input
              type="text"
              aria-label="Image SHA-256 digest"
              required
              value={row.sha256}
              onChange={(event) => updateDigest(row.id, "sha256", event.target.value)}
              placeholder="sha256:..."
              className="rounded-md border border-slate-300 px-3 py-1.5 font-mono text-xs md:col-span-7"
            />
            <button
              type="button"
              onClick={() => removeDigest(row.id)}
              disabled={state.imageDigests.length <= 1}
              className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-600 disabled:opacity-40 md:col-span-1">
              Remove
            </button>
          </div>
        ))}
      </div>

      <label className="inline-flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={state.simulateRegistryDegraded}
          onChange={(event) => onChange({ ...state, simulateRegistryDegraded: event.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Simulate degraded registry fallback
      </label>
    </div>
  );
}

function F32PluginForm(props: {
  readonly state: F32FormState;
  readonly onChange: (next: F32FormState) => void;
}) {
  const { state, onChange } = props;

  const updatePair = (id: string, field: "key" | "value", value: string) => {
    onChange({
      ...state,
      payloadPairs: state.payloadPairs.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    });
  };

  const addPair = () => {
    onChange({
      ...state,
      payloadPairs: [...state.payloadPairs, { id: makeRowId("kv"), key: "", value: "" }],
    });
  };

  const removePair = (id: string) => {
    onChange({
      ...state,
      payloadPairs: state.payloadPairs.filter((row) => row.id !== id),
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Plugin ID</span>
          <input
            type="text"
            required
            value={state.pluginId}
            onChange={(event) => onChange({ ...state, pluginId: event.target.value })}
            placeholder="acme.response-enricher"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Plugin Version</span>
          <input
            type="text"
            required
            value={state.pluginVersion}
            onChange={(event) => onChange({ ...state, pluginVersion: event.target.value })}
            placeholder="1.2.0"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Hook Point</span>
          <select
            value={state.hookPoint}
            onChange={(event) => onChange({ ...state, hookPoint: event.target.value as F32HookPoint })}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="before_submit">before_submit</option>
            <option value="after_submit">after_submit</option>
            <option value="on_render">on_render</option>
            <option value="on_export">on_export</option>
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Requested Capabilities (comma-separated)</span>
          <input
            type="text"
            required
            value={state.capabilitiesText}
            onChange={(event) => onChange({ ...state, capabilitiesText: event.target.value })}
            placeholder="response:read, response:transform"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-slate-700">Hook Payload Attributes</span>
          <button
            type="button"
            onClick={addPair}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
            Add Field
          </button>
        </div>
        {state.payloadPairs.map((pair) => (
          <div key={pair.id} className="grid grid-cols-1 gap-2 md:grid-cols-12">
            <input
              type="text"
              aria-label="Payload attribute key"
              value={pair.key}
              onChange={(event) => updatePair(pair.id, "key", event.target.value)}
              placeholder="surveyId"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm md:col-span-5"
            />
            <input
              type="text"
              aria-label="Payload attribute value"
              value={pair.value}
              onChange={(event) => updatePair(pair.id, "value", event.target.value)}
              placeholder="srv_01"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm md:col-span-6"
            />
            <button
              type="button"
              onClick={() => removePair(pair.id)}
              className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-600 md:col-span-1">
              Remove
            </button>
          </div>
        ))}
      </div>

      <label className="inline-flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={state.simulateSandboxDegraded}
          onChange={(event) => onChange({ ...state, simulateSandboxDegraded: event.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Simulate degraded sandbox fallback
      </label>
    </div>
  );
}

function F33I18nForm(props: {
  readonly state: F33FormState;
  readonly onChange: (next: F33FormState) => void;
}) {
  const { state, onChange } = props;

  const updateMessage = (id: string, field: "key" | "value", value: string) => {
    onChange({
      ...state,
      messages: state.messages.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    });
  };

  const addMessage = () => {
    onChange({
      ...state,
      messages: [...state.messages, { id: makeRowId("msg"), key: "", value: "" }],
    });
  };

  const removeMessage = (id: string) => {
    if (state.messages.length <= 1) {
      return;
    }
    onChange({
      ...state,
      messages: state.messages.filter((row) => row.id !== id),
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Locale Code</span>
          <input
            type="text"
            required
            value={state.localeCode}
            onChange={(event) => onChange({ ...state, localeCode: event.target.value })}
            placeholder="ar-SA"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Compliance Regime</span>
          <select
            value={state.complianceRegime}
            onChange={(event) =>
              onChange({ ...state, complianceRegime: event.target.value as F33ComplianceRegime })
            }
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="gdpr">GDPR</option>
            <option value="dpdp">DPDP</option>
            <option value="ccpa">CCPA</option>
            <option value="lgpd">LGPD</option>
            <option value="default">Default</option>
          </select>
        </label>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-slate-700">ICU Translation Messages</span>
          <button
            type="button"
            onClick={addMessage}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
            Add Message
          </button>
        </div>
        {state.messages.map((row) => (
          <div key={row.id} className="grid grid-cols-1 gap-2 md:grid-cols-12">
            <input
              type="text"
              aria-label="Message key"
              required
              value={row.key}
              onChange={(event) => updateMessage(row.id, "key", event.target.value)}
              placeholder="form.welcome"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm md:col-span-4"
            />
            <input
              type="text"
              aria-label="Translated message value"
              required
              value={row.value}
              onChange={(event) => updateMessage(row.id, "value", event.target.value)}
              placeholder="Localized copy"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm md:col-span-7"
            />
            <button
              type="button"
              onClick={() => removeMessage(row.id)}
              disabled={state.messages.length <= 1}
              className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-600 disabled:opacity-40 md:col-span-1">
              Remove
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function F34PwaForm(props: {
  readonly state: F34FormState;
  readonly onChange: (next: F34FormState) => void;
}) {
  const { state, onChange } = props;

  const updateMutation = (
    id: string,
    patch: Partial<Pick<PwaMutationRow, "mutationId" | "entity" | "op">>
  ) => {
    onChange({
      ...state,
      mutations: state.mutations.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    });
  };

  const addMutation = () => {
    const seq = String(state.mutations.length + 1).padStart(3, "0");
    onChange({
      ...state,
      mutations: [
        ...state.mutations,
        { id: makeRowId("mut"), mutationId: `mut_${seq}`, entity: "response", op: "upsert" },
      ],
    });
  };

  const removeMutation = (id: string) => {
    onChange({
      ...state,
      mutations: state.mutations.filter((row) => row.id !== id),
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Device ID</span>
          <input
            type="text"
            required
            value={state.deviceId}
            onChange={(event) => onChange({ ...state, deviceId: event.target.value })}
            placeholder="dev_mobile_01"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Last Cursor Sequence</span>
          <input
            type="number"
            min={0}
            required
            value={state.lastCursorSeq}
            onChange={(event) =>
              onChange({ ...state, lastCursorSeq: Math.max(0, Number(event.target.value) || 0) })
            }
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Service Worker Version</span>
          <input
            type="text"
            required
            value={state.serviceWorkerVersion}
            onChange={(event) => onChange({ ...state, serviceWorkerVersion: event.target.value })}
            placeholder="fmgmake-sw-v1"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium text-slate-700">Push Subscription Endpoint (optional)</span>
          <input
            type="text"
            value={state.pushSubscription}
            onChange={(event) => onChange({ ...state, pushSubscription: event.target.value })}
            placeholder="https://push.example.local/sub/..."
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-slate-700">Offline Mutations</span>
          <button
            type="button"
            onClick={addMutation}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
            Add Mutation
          </button>
        </div>
        {state.mutations.map((row) => (
          <div key={row.id} className="grid grid-cols-1 gap-2 md:grid-cols-12">
            <input
              type="text"
              aria-label="Mutation ID"
              required
              value={row.mutationId}
              onChange={(event) => updateMutation(row.id, { mutationId: event.target.value })}
              placeholder="mut_001"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm md:col-span-5"
            />
            <select
              aria-label="Mutation entity"
              value={row.entity}
              onChange={(event) =>
                updateMutation(row.id, { entity: event.target.value as F34MutationEntity })
              }
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm md:col-span-3">
              <option value="response">response</option>
              <option value="draft">draft</option>
              <option value="preference">preference</option>
            </select>
            <select
              aria-label="Mutation operation"
              value={row.op}
              onChange={(event) => updateMutation(row.id, { op: event.target.value as F34MutationOp })}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm md:col-span-3">
              <option value="upsert">upsert</option>
              <option value="delete">delete</option>
            </select>
            <button
              type="button"
              onClick={() => removeMutation(row.id)}
              className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-600 md:col-span-1">
              Remove
            </button>
          </div>
        ))}
      </div>

      <label className="inline-flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={state.simulateOfflineQueueDegraded}
          onChange={(event) => onChange({ ...state, simulateOfflineQueueDegraded: event.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Simulate degraded offline queue fallback
      </label>
    </div>
  );
}

function F35AgentForm(props: {
  readonly state: F35FormState;
  readonly onChange: (next: F35FormState) => void;
}) {
  const { state, onChange } = props;

  const updateAction = (id: string, value: string) => {
    onChange({
      ...state,
      plannedActions: state.plannedActions.map((row) => (row.id === id ? { ...row, value } : row)),
    });
  };

  const addAction = () => {
    onChange({
      ...state,
      plannedActions: [...state.plannedActions, { id: makeRowId("act"), value: "" }],
    });
  };

  const removeAction = (id: string) => {
    if (state.plannedActions.length <= 1) {
      return;
    }
    onChange({
      ...state,
      plannedActions: state.plannedActions.filter((row) => row.id !== id),
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
        <label className="space-y-1 text-sm md:col-span-9">
          <span className="font-medium text-slate-700">Domain Goal</span>
          <input
            type="text"
            required
            value={state.domainGoal}
            onChange={(event) => onChange({ ...state, domainGoal: event.target.value })}
            placeholder="Optimize survey completion drop-off on step 3"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1 text-sm md:col-span-3">
          <span className="font-medium text-slate-700">Max Steps (1–8)</span>
          <input
            type="number"
            min={1}
            max={8}
            required
            value={state.maxSteps}
            onChange={(event) => {
              const clamped = Math.min(8, Math.max(1, Number(event.target.value) || 1));
              onChange({ ...state, maxSteps: clamped });
            }}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-slate-700">Planned Actions</span>
          <button
            type="button"
            onClick={addAction}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
            Add Action
          </button>
        </div>
        {state.plannedActions.map((row, index) => (
          <div key={row.id} className="grid grid-cols-1 gap-2 md:grid-cols-12">
            <input
              type="text"
              aria-label={`Planned action ${String(index + 1)}`}
              required
              value={row.value}
              onChange={(event) => updateAction(row.id, event.target.value)}
              placeholder="inspect_funnel"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm md:col-span-11"
            />
            <button
              type="button"
              onClick={() => removeAction(row.id)}
              disabled={state.plannedActions.length <= 1}
              className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-600 disabled:opacity-40 md:col-span-1">
              Remove
            </button>
          </div>
        ))}
      </div>

      <label className="inline-flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={state.simulateModelDegraded}
          onChange={(event) => onChange({ ...state, simulateModelDegraded: event.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Simulate degraded model fallback
      </label>
    </div>
  );
}

function F31RecordsTable(props: { readonly items: readonly F31RecordDto[] }) {
  return (
    <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
      <thead className="bg-slate-50 text-xs font-medium text-slate-500 uppercase">
        <tr>
          <th className="px-4 py-2.5">Release</th>
          <th className="px-4 py-2.5">Cluster / Registry</th>
          <th className="px-4 py-2.5">Digests</th>
          <th className="px-4 py-2.5">Boot Est.</th>
          <th className="px-4 py-2.5">State</th>
          <th className="px-4 py-2.5">Created</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100 bg-white">
        {props.items.map((item) => (
          <tr key={item.id}>
            <td className="px-4 py-2.5">
              <div className="font-medium text-slate-900">{item.releaseVersion}</div>
              <div className="text-xs text-slate-500">{item.helmChartName}</div>
            </td>
            <td className="px-4 py-2.5">
              <div className="text-slate-800">{item.targetCluster}</div>
              <div className="text-xs text-slate-500">{item.airGappedRegistry}</div>
            </td>
            <td className="px-4 py-2.5 font-mono text-xs text-slate-600">
              {String(item.imageDigestsJson.length)} ({shortHash(item.bundleSignatureHex)})
            </td>
            <td className="px-4 py-2.5 text-slate-700">{String(item.bootEstimateSec)}s</td>
            <td className="px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-1">
                <StatusBadge status={item.reconciliationState} />
                {item.degradedFallback && <StatusBadge status="degraded" />}
              </div>
            </td>
            <td className="px-4 py-2.5 text-xs text-slate-500">{formatTimestamp(item.createdAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function F32RecordsTable(props: { readonly items: readonly F32RecordDto[] }) {
  return (
    <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
      <thead className="bg-slate-50 text-xs font-medium text-slate-500 uppercase">
        <tr>
          <th className="px-4 py-2.5">Plugin</th>
          <th className="px-4 py-2.5">Hook</th>
          <th className="px-4 py-2.5">Capabilities</th>
          <th className="px-4 py-2.5">Cold Start</th>
          <th className="px-4 py-2.5">Status</th>
          <th className="px-4 py-2.5">Created</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100 bg-white">
        {props.items.map((item) => (
          <tr key={item.id}>
            <td className="px-4 py-2.5">
              <div className="font-medium text-slate-900">{item.pluginId}</div>
              <div className="text-xs text-slate-500">v{item.pluginVersion}</div>
            </td>
            <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{item.hookPoint}</td>
            <td className="px-4 py-2.5 text-xs text-slate-600">{item.grantedCapabilities.join(", ")}</td>
            <td className="px-4 py-2.5 text-slate-700">{String(item.sandboxColdStartMs)}ms</td>
            <td className="px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-1">
                <StatusBadge status={item.status} />
                {item.degradedFallback && <StatusBadge status="degraded" />}
              </div>
            </td>
            <td className="px-4 py-2.5 text-xs text-slate-500">{formatTimestamp(item.createdAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function F33RecordsTable(props: { readonly items: readonly F33RecordDto[] }) {
  return (
    <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
      <thead className="bg-slate-50 text-xs font-medium text-slate-500 uppercase">
        <tr>
          <th className="px-4 py-2.5">Locale</th>
          <th className="px-4 py-2.5">Direction</th>
          <th className="px-4 py-2.5">Regime</th>
          <th className="px-4 py-2.5">Keys / Size</th>
          <th className="px-4 py-2.5">Status</th>
          <th className="px-4 py-2.5">Created</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100 bg-white">
        {props.items.map((item) => (
          <tr key={item.id}>
            <td className="px-4 py-2.5">
              <div className="font-medium text-slate-900">{item.localeCode}</div>
              <div className="font-mono text-xs text-slate-500">{shortHash(item.bundleHashHex)}</div>
            </td>
            <td className="px-4 py-2.5 text-slate-700 uppercase">{item.textDirection}</td>
            <td className="px-4 py-2.5 text-slate-700 uppercase">{item.complianceRegime}</td>
            <td className="px-4 py-2.5 text-slate-700">
              {String(item.extractedKeyCount)} keys / {String(item.estimatedGzipBytes)} B
            </td>
            <td className="px-4 py-2.5">
              <StatusBadge status={item.status} />
            </td>
            <td className="px-4 py-2.5 text-xs text-slate-500">{formatTimestamp(item.createdAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function F34RecordsTable(props: { readonly items: readonly F34RecordDto[] }) {
  return (
    <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
      <thead className="bg-slate-50 text-xs font-medium text-slate-500 uppercase">
        <tr>
          <th className="px-4 py-2.5">Device</th>
          <th className="px-4 py-2.5">Cursor</th>
          <th className="px-4 py-2.5">Mutations / Queue</th>
          <th className="px-4 py-2.5">SW Version</th>
          <th className="px-4 py-2.5">Status</th>
          <th className="px-4 py-2.5">Created</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100 bg-white">
        {props.items.map((item) => (
          <tr key={item.id}>
            <td className="px-4 py-2.5">
              <div className="font-medium text-slate-900">{item.deviceId}</div>
              <div className="font-mono text-xs text-slate-500">{shortHash(item.cursorDigestHex)}</div>
            </td>
            <td className="px-4 py-2.5 text-slate-700">#{String(item.syncCursorSeq)}</td>
            <td className="px-4 py-2.5 text-slate-700">
              {String(item.appliedMutationsCount)} applied / {String(item.offlineQueueDepth)} queued
            </td>
            <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{item.serviceWorkerVersion}</td>
            <td className="px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-1">
                <StatusBadge status={item.status} />
                {item.degradedFallback && <StatusBadge status="degraded" />}
              </div>
            </td>
            <td className="px-4 py-2.5 text-xs text-slate-500">{formatTimestamp(item.createdAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function F35RecordsTable(props: { readonly items: readonly F35RecordDto[] }) {
  return (
    <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
      <thead className="bg-slate-50 text-xs font-medium text-slate-500 uppercase">
        <tr>
          <th className="px-4 py-2.5">Domain Goal</th>
          <th className="px-4 py-2.5">Steps</th>
          <th className="px-4 py-2.5">Spin-Up</th>
          <th className="px-4 py-2.5">Termination</th>
          <th className="px-4 py-2.5">Status</th>
          <th className="px-4 py-2.5">Created</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100 bg-white">
        {props.items.map((item) => (
          <tr key={item.id}>
            <td className="px-4 py-2.5">
              <div className="font-medium text-slate-900">{item.domainGoal}</div>
              <div className="font-mono text-xs text-slate-500">{shortHash(item.traceHashHex)}</div>
            </td>
            <td className="px-4 py-2.5 text-slate-700">
              {String(item.executedSteps)} / {String(item.maxSteps)}
            </td>
            <td className="px-4 py-2.5 text-slate-700">{String(item.spinUpLatencyMs)}ms</td>
            <td className="px-4 py-2.5 text-xs text-slate-600">{item.terminationReason}</td>
            <td className="px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-1">
                <StatusBadge status={item.status} />
                {item.degradedFallback && <StatusBadge status="degraded" />}
              </div>
            </td>
            <td className="px-4 py-2.5 text-xs text-slate-500">{formatTimestamp(item.createdAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ActiveRecordsTable(props: {
  readonly tab: FeatureTabKey;
  readonly items: readonly AnyBatch7Record[];
}) {
  if (props.items.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
        No matching records found for this view.
      </div>
    );
  }
  switch (props.tab) {
    case "f31":
      return <F31RecordsTable items={props.items as readonly F31RecordDto[]} />;
    case "f32":
      return <F32RecordsTable items={props.items as readonly F32RecordDto[]} />;
    case "f33":
      return <F33RecordsTable items={props.items as readonly F33RecordDto[]} />;
    case "f34":
      return <F34RecordsTable items={props.items as readonly F34RecordDto[]} />;
    case "f35":
      return <F35RecordsTable items={props.items as readonly F35RecordDto[]} />;
  }
}

export function Batch7OperationsPanel(props: { readonly workspaceId: string }) {
  const [activeTab, setActiveTab] = useState<FeatureTabKey>("f31");
  const [recordsByTab, setRecordsByTab] = useState<
    Readonly<Record<FeatureTabKey, readonly AnyBatch7Record[]>>
  >({
    f31: [],
    f32: [],
    f33: [],
    f34: [],
    f35: [],
  });
  const [f31Form, setF31Form] = useState<F31FormState>(INITIAL_F31);
  const [f32Form, setF32Form] = useState<F32FormState>(INITIAL_F32);
  const [f33Form, setF33Form] = useState<F33FormState>(INITIAL_F33);
  const [f34Form, setF34Form] = useState<F34FormState>(INITIAL_F34);
  const [f35Form, setF35Form] = useState<F35FormState>(INITIAL_F35);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [notice, setNotice] = useState<NoticeState>({ tone: "neutral", text: "Ready" });

  const currentTab = getTabMeta(activeTab);
  const currentRecords = recordsByTab[activeTab];

  const loadRecords = useCallback(
    async (tabKey: FeatureTabKey) => {
      const meta = getTabMeta(tabKey);
      setLoading(true);
      try {
        const response = await fetch(`/api/v2/fmgmake/${meta.slug}?limit=25`, {
          method: "GET",
          credentials: "include",
          headers: buildRequestHeaders(props.workspaceId, false),
        });
        const body = (await response.json()) as ListResponseShape<AnyBatch7Record>;
        if (!response.ok) {
          setNotice({
            tone: "error",
            text: body.error ?? `Failed to load ${meta.featureId} (HTTP ${String(response.status)})`,
          });
          return;
        }
        const items = Array.isArray(body.items) ? body.items : [];
        setRecordsByTab((prev) => ({ ...prev, [tabKey]: items }));
        setNotice({
          tone: "neutral",
          text: `Loaded ${String(items.length)} ${meta.featureId} record(s)`,
        });
      } catch (error) {
        setNotice({
          tone: "error",
          text: error instanceof Error ? error.message : "Network error while loading records",
        });
      } finally {
        setLoading(false);
      }
    },
    [props.workspaceId]
  );

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadRecords(activeTab);
    }, 0);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [activeTab, loadRecords]);

  const buildActivePayload = (): Record<string, unknown> => {
    switch (activeTab) {
      case "f31":
        return buildF31Payload(f31Form);
      case "f32":
        return buildF32Payload(f32Form);
      case "f33":
        return buildF33Payload(f33Form);
      case "f34":
        return buildF34Payload(f34Form);
      case "f35":
        return buildF35Payload(f35Form);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      const response = await fetch(`/api/v2/fmgmake/${currentTab.slug}`, {
        method: "POST",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, true),
        body: JSON.stringify(buildActivePayload()),
      });
      const body = (await response.json()) as { readonly error?: string };
      if (!response.ok) {
        setNotice({
          tone: "error",
          text: body.error ?? `Request failed (HTTP ${String(response.status)})`,
        });
        return;
      }
      setNotice({
        tone: "success",
        text: `${currentTab.featureId} submitted successfully (HTTP ${String(response.status)})`,
      });
      await loadRecords(activeTab);
    } catch (error) {
      setNotice({
        tone: "error",
        text: error instanceof Error ? error.message : "Request failed",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleTabSelect = (nextKey: FeatureTabKey) => {
    setActiveTab(nextKey);
    setSearchQuery("");
    setStatusFilter("all");
  };

  const statusOptions = useMemo(() => {
    const unique = new Set<string>();
    for (const record of currentRecords) {
      unique.add(getRecordStatus(activeTab, record));
    }
    return Array.from(unique);
  }, [activeTab, currentRecords]);

  const filteredRecords = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    return currentRecords.filter((record) => {
      const recordStatus = getRecordStatus(activeTab, record);
      if (statusFilter !== "all" && recordStatus !== statusFilter) {
        return false;
      }
      if (normalizedQuery.length === 0) {
        return true;
      }
      return buildRecordSearchText(activeTab, record).includes(normalizedQuery);
    });
  }, [activeTab, currentRecords, searchQuery, statusFilter]);

  const kpis = useMemo(() => computeKpis(activeTab, currentRecords), [activeTab, currentRecords]);

  const renderActiveForm = () => {
    switch (activeTab) {
      case "f31":
        return <F31BundleForm state={f31Form} onChange={setF31Form} />;
      case "f32":
        return <F32PluginForm state={f32Form} onChange={setF32Form} />;
      case "f33":
        return <F33I18nForm state={f33Form} onChange={setF33Form} />;
      case "f34":
        return <F34PwaForm state={f34Form} onChange={setF34Form} />;
      case "f35":
        return <F35AgentForm state={f35Form} onChange={setF35Form} />;
    }
  };

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold text-slate-900">
            FMGMake Batch 7 Operations (R22-F31 to R22-F35)
          </h1>
          <p className="text-sm text-slate-600">
            Workspace: <span className="font-mono">{props.workspaceId}</span> · SLA: {currentTab.slaDesc}
          </p>
        </div>
        <button
          type="button"
          disabled={loading || submitting}
          onClick={() => void loadRecords(activeTab)}
          className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </header>

      <div role="tablist" aria-label="Batch 7 Features" className="flex flex-wrap gap-2">
        {FEATURE_TABS.map((tab) => {
          const selected = activeTab === tab.key;
          const buttonStyle = selected
            ? "rounded-md bg-slate-900 px-3.5 py-2 text-sm font-medium text-white"
            : "rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-700 hover:bg-slate-50";
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => handleTabSelect(tab.key)}
              className={buttonStyle}>
              <span className="mr-1.5 font-mono text-xs opacity-75">{tab.featureId}</span>
              {tab.label}
            </button>
          );
        })}
      </div>

      <KpiGrid metrics={kpis} />

      <output
        className={`block rounded-md border px-3 py-2 text-xs font-medium ${NOTICE_STYLE_MAP[notice.tone]}`}>
        {notice.text}
      </output>

      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {currentTab.featureId}: {currentTab.label}
            </h2>
            <p className="text-xs text-slate-500">POST /api/v2/fmgmake/{currentTab.slug}</p>
          </div>
          <StatusBadge status={submitting ? "queued" : "active"} />
        </div>

        {renderActiveForm()}

        <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {submitting ? "Submitting..." : currentTab.submitLabel}
          </button>
        </div>
      </form>

      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Recent {currentTab.featureId} Records ({String(filteredRecords.length)})
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="Search records"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search records..."
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
            />
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm">
              <option value="all">All statuses</option>
              {statusOptions.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <ActiveRecordsTable tab={activeTab} items={filteredRecords} />
        </div>
      </div>
    </section>
  );
}
