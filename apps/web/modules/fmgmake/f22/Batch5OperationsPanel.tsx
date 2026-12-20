"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";

export type Batch5Tab = "edge-perf" | "crdt-collab" | "bi-dashboards" | "pdf-export" | "feature-flags";

export interface Batch5ModuleStatus {
  readonly featureId: string;
  readonly tab: Batch5Tab;
  readonly title: string;
  readonly endpoint: string;
  readonly summary: string;
  readonly healthy: boolean;
}

export interface Batch5OperationsPanelProps {
  readonly tenantId: string;
  readonly modules: readonly Batch5ModuleStatus[];
  readonly workspaceId?: string;
}

interface PerfBenchmarkDto {
  readonly id: string;
  readonly cacheKey: string;
  readonly baselineP95Ms: number;
  readonly optimizedP95Ms: number;
  readonly reductionPct: number;
  readonly coalescedRequests: number;
  readonly cacheHit: boolean;
  readonly degradedBypass: boolean;
  readonly cloudEventId: string;
  readonly createdAt: string;
}

interface CrdtSnapshotDto {
  readonly id: string;
  readonly documentId: string;
  readonly version: number;
  readonly stateVectorHash: string;
  readonly deltaPayloadJson: string;
  readonly activeEditors: number;
  readonly cloudEventId: string;
  readonly updatedAt: string;
}

interface ReportScheduleDto {
  readonly id: string;
  readonly dashboardId: string;
  readonly scheduleName: string;
  readonly cronExpr: string;
  readonly embedJwtId: string | null;
  readonly embedExpiresAt: string | null;
  readonly status: string;
  readonly cloudEventId: string;
  readonly updatedAt: string;
}

interface PdfExportJobDto {
  readonly id: string;
  readonly templateId: string;
  readonly format: string;
  readonly payloadJson: string;
  readonly renderedDigest: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: string;
}

interface FeatureFlagAssignmentDto {
  readonly id: string;
  readonly flagKey: string;
  readonly subjectId: string;
  readonly bucket: number;
  readonly rolloutPct: number;
  readonly variant: string;
  readonly overrideRule: boolean;
  readonly cloudEventId: string;
  readonly updatedAt: string;
}

interface ListEnvelope<TRecord> {
  readonly ok?: boolean;
  readonly error?: string;
  readonly message?: string;
  readonly data?: {
    readonly degraded?: boolean;
    readonly records?: readonly TRecord[];
  };
}

interface ActionFeedback {
  readonly kind: "error" | "success";
  readonly message: string;
}

const DEFAULT_ENDPOINTS: Record<Batch5Tab, string> = {
  "edge-perf": "/api/v2/fmgmake/edge-caching-streaming-latency-optimization",
  "crdt-collab": "/api/v2/fmgmake/r11-crdt-multiplayer-co-editing-presence",
  "bi-dashboards": "/api/v2/fmgmake/r37-embedded-analytics-executive-dashboards",
  "pdf-export": "/api/v2/fmgmake/r01-deterministic-pdf-branded-report-export",
  "feature-flags": "/api/v2/fmgmake/r16-feature-flags-controlled-rollout-sdk",
};

function buildHeaders(
  workspaceId: string | undefined,
  method: "GET" | "POST" | "PATCH" | "DELETE"
): HeadersInit {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (workspaceId && workspaceId.trim().length > 0) {
    headers["x-workspace-org-id"] = workspaceId.trim();
  }
  if (method === "POST" || method === "PATCH") {
    headers["Content-Type"] = "application/json";
  }
  if (method === "POST") {
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  return headers;
}

function buildTenantUrl(endpoint: string, tenantId: string, extraParams?: Record<string, string>): string {
  const params = new URLSearchParams({ tenantId });
  if (extraParams) {
    for (const [key, value] of Object.entries(extraParams)) {
      if (value.length > 0) {
        params.set(key, value);
      }
    }
  }
  return `${endpoint}?${params.toString()}`;
}

function formatTimestamp(raw: string | null | undefined): string {
  if (!raw) {
    return "—";
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return raw;
  }
  return date.toLocaleString();
}

function shortHash(value: string, length = 12): string {
  if (value.length <= length) {
    return value;
  }
  return `${value.slice(0, length)}…`;
}

function extractApiError(json: unknown, fallbackStatus: number): string {
  if (json && typeof json === "object") {
    const obj = json as { message?: unknown; error?: unknown };
    if (typeof obj.message === "string" && obj.message.length > 0) {
      return obj.message;
    }
    if (typeof obj.error === "string" && obj.error.length > 0) {
      return obj.error;
    }
  }
  return `Request failed with HTTP ${fallbackStatus}`;
}

function matchesQuery(values: readonly string[], query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) {
    return true;
  }
  return values.some((item) => item.toLowerCase().includes(normalized));
}

function extractDeltaSummary(rawJson: string): string {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return "—";
    }
    const entries = Object.entries(parsed as Record<string, unknown>);
    if (entries.length === 0) {
      return "Empty delta";
    }
    return entries
      .slice(0, 3)
      .map(([key, value]) => `${key}: ${String(value)}`)
      .join(", ");
  } catch {
    return "Structured payload";
  }
}

function KpiCard({
  label,
  value,
  tone = "default",
}: {
  readonly label: string;
  readonly value: string;
  readonly tone?: "default" | "good" | "warn";
}): React.ReactElement {
  let valueClass = "text-slate-900";
  if (tone === "good") {
    valueClass = "text-emerald-700";
  } else if (tone === "warn") {
    valueClass = "text-amber-700";
  }
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
      <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">{label}</p>
      <p className={`mt-1 text-xl font-semibold ${valueClass}`}>{value}</p>
    </div>
  );
}

function StatusBadge({
  label,
  tone,
}: {
  readonly label: string;
  readonly tone: "green" | "amber" | "red" | "slate";
}): React.ReactElement {
  const classes: Record<"green" | "amber" | "red" | "slate", string> = {
    green: "bg-emerald-50 text-emerald-700 border-emerald-200",
    amber: "bg-amber-50 text-amber-700 border-amber-200",
    red: "bg-red-50 text-red-700 border-red-200",
    slate: "bg-slate-100 text-slate-700 border-slate-200",
  };
  return (
    <span className={`inline-flex rounded border px-2 py-0.5 text-xs font-medium ${classes[tone]}`}>
      {label}
    </span>
  );
}

function SearchAndToolbar({
  searchQuery,
  onSearchChange,
  degraded,
  loading,
  onRefresh,
  onToggleDegraded,
  placeholder,
}: {
  readonly searchQuery: string;
  readonly onSearchChange: (value: string) => void;
  readonly degraded: boolean;
  readonly loading: boolean;
  readonly onRefresh: () => void;
  readonly onToggleDegraded: (nextDegraded: boolean) => void;
  readonly placeholder: string;
}): React.ReactElement {
  const modeLabel = degraded ? "Degraded Mode Active" : "Normal Mode";
  const toggleText = degraded ? "Restore Normal Mode" : "Enable Degraded Mode";
  const toggleStyle = degraded
    ? "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
    : "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100";

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex-1">
        <label htmlFor="batch5-search" className="sr-only">
          Search records
        </label>
        <input
          id="batch5-search"
          type="search"
          value={searchQuery}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={placeholder}
          className="w-full max-w-md rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge label={modeLabel} tone={degraded ? "amber" : "green"} />
        <button
          type="button"
          disabled={loading}
          onClick={() => onToggleDegraded(!degraded)}
          className={`rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${toggleStyle}`}>
          {toggleText}
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={onRefresh}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>
    </div>
  );
}

interface EdgePerfSectionProps {
  readonly records: readonly PerfBenchmarkDto[];
  readonly loading: boolean;
  readonly searchQuery: string;
  readonly onCreate: (payload: {
    cacheKey: string;
    baselineP95Ms: number;
    optimizedP95Ms: number;
    coalescedRequests: number;
    cacheHit: boolean;
  }) => Promise<void>;
  readonly onDelete: (id: string) => Promise<void>;
}

function EdgePerfSection({
  records,
  loading,
  searchQuery,
  onCreate,
  onDelete,
}: EdgePerfSectionProps): React.ReactElement {
  const [cacheKey, setCacheKey] = useState("workspace:dashboard:summary");
  const [baselineP95Ms, setBaselineP95Ms] = useState("480");
  const [optimizedP95Ms, setOptimizedP95Ms] = useState("190");
  const [coalescedRequests, setCoalescedRequests] = useState("4");
  const [cacheHit, setCacheHit] = useState(true);

  const filtered = useMemo(
    () => records.filter((rec) => matchesQuery([rec.cacheKey, rec.cloudEventId, rec.id], searchQuery)),
    [records, searchQuery]
  );

  const avgReduction = useMemo(() => {
    if (records.length === 0) {
      return 0;
    }
    const total = records.reduce((sum, item) => sum + item.reductionPct, 0);
    return Number((total / records.length).toFixed(1));
  }, [records]);

  const slaPassCount = records.filter((r) => !r.degradedBypass && r.reductionPct >= 40).length;
  const cacheHitCount = records.filter((r) => r.cacheHit).length;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await onCreate({
      cacheKey: cacheKey.trim(),
      baselineP95Ms: Number(baselineP95Ms),
      optimizedP95Ms: Number(optimizedP95Ms),
      coalescedRequests: Number(coalescedRequests),
      cacheHit,
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard label="Benchmarks" value={String(records.length)} />
        <KpiCard
          label="Avg P95 Reduction"
          value={`${avgReduction}%`}
          tone={avgReduction >= 40 ? "good" : "warn"}
        />
        <KpiCard
          label="40%+ SLA Passed"
          value={`${slaPassCount}/${records.length}`}
          tone={slaPassCount > 0 ? "good" : "default"}
        />
        <KpiCard label="Cache Hits" value={`${cacheHitCount}/${records.length}`} />
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <label htmlFor="f21-cache-key" className="block text-xs font-medium text-slate-700">
            Cache Key
          </label>
          <input
            id="f21-cache-key"
            type="text"
            required
            maxLength={160}
            value={cacheKey}
            onChange={(e) => setCacheKey(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f21-baseline" className="block text-xs font-medium text-slate-700">
            Baseline P95 (ms)
          </label>
          <input
            id="f21-baseline"
            type="number"
            required
            min={1}
            max={300000}
            value={baselineP95Ms}
            onChange={(e) => setBaselineP95Ms(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f21-optimized" className="block text-xs font-medium text-slate-700">
            Optimized P95 (ms)
          </label>
          <input
            id="f21-optimized"
            type="number"
            required
            min={1}
            max={300000}
            value={optimizedP95Ms}
            onChange={(e) => setOptimizedP95Ms(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f21-coalesced" className="block text-xs font-medium text-slate-700">
            Coalesced Requests
          </label>
          <input
            id="f21-coalesced"
            type="number"
            required
            min={0}
            max={100000}
            value={coalescedRequests}
            onChange={(e) => setCoalescedRequests(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-3">
          <input
            id="f21-cache-hit"
            type="checkbox"
            checked={cacheHit}
            onChange={(e) => setCacheHit(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300"
          />
          <label htmlFor="f21-cache-hit" className="text-sm text-slate-700">
            Served from edge cache hit
          </label>
        </div>
        <div className="flex justify-end lg:col-span-2">
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            Record Benchmark
          </button>
        </div>
      </form>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600 uppercase">
            <tr>
              <th className="px-3 py-2">Cache Key</th>
              <th className="px-3 py-2">Baseline</th>
              <th className="px-3 py-2">Optimized</th>
              <th className="px-3 py-2">Reduction</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Recorded</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  No edge latency benchmarks match the current filter.
                </td>
              </tr>
            ) : null}
            {filtered.map((rec) => {
              const meetsSla = !rec.degradedBypass && rec.reductionPct >= 40;
              return (
                <tr key={rec.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">{rec.cacheKey}</td>
                  <td className="px-3 py-2 text-slate-700">{rec.baselineP95Ms} ms</td>
                  <td className="px-3 py-2 text-slate-700">{rec.optimizedP95Ms} ms</td>
                  <td className="px-3 py-2 text-slate-700">{rec.reductionPct}%</td>
                  <td className="px-3 py-2">
                    <StatusBadge
                      label={meetsSla ? "SLA Pass" : "Review"}
                      tone={meetsSla ? "green" : "amber"}
                    />
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-500">{formatTimestamp(rec.createdAt)}</td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void onDelete(rec.id)}
                      className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface CrdtSectionProps {
  readonly records: readonly CrdtSnapshotDto[];
  readonly loading: boolean;
  readonly searchQuery: string;
  readonly onSync: (payload: {
    documentId: string;
    expectedVersion?: number;
    delta: Record<string, unknown>;
    activeEditors: number;
  }) => Promise<void>;
  readonly onDelete: (documentId: string) => Promise<void>;
}

function CrdtSection({
  records,
  loading,
  searchQuery,
  onSync,
  onDelete,
}: CrdtSectionProps): React.ReactElement {
  const [documentId, setDocumentId] = useState("doc-release-brief");
  const [expectedVersion, setExpectedVersion] = useState("");
  const [activeEditors, setActiveEditors] = useState("2");
  const [deltaKey, setDeltaKey] = useState("section");
  const [deltaValue, setDeltaValue] = useState("Updated rollout notes");

  const filtered = useMemo(
    () =>
      records.filter((rec) =>
        matchesQuery([rec.documentId, rec.stateVectorHash, rec.deltaPayloadJson], searchQuery)
      ),
    [records, searchQuery]
  );

  const totalEditors = records.reduce((sum, item) => sum + item.activeEditors, 0);
  const highestVersion = records.reduce((max, item) => Math.max(max, item.version), 0);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const versionNum = expectedVersion.trim().length > 0 ? Number(expectedVersion) : undefined;
    await onSync({
      documentId: documentId.trim(),
      expectedVersion: versionNum,
      delta: { [deltaKey.trim()]: deltaValue.trim() },
      activeEditors: Number(activeEditors),
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard label="Synced Documents" value={String(records.length)} />
        <KpiCard label="Active Editors" value={String(totalEditors)} tone="good" />
        <KpiCard label="Highest Version" value={`v${highestVersion}`} />
        <KpiCard label="Conflict Lock" value="Optimistic CAS" />
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <label htmlFor="f22-doc-id" className="block text-xs font-medium text-slate-700">
            Document ID
          </label>
          <input
            id="f22-doc-id"
            type="text"
            required
            maxLength={128}
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f22-version" className="block text-xs font-medium text-slate-700">
            Expected Version (Optional)
          </label>
          <input
            id="f22-version"
            type="number"
            min={0}
            max={1000000}
            value={expectedVersion}
            onChange={(e) => setExpectedVersion(e.target.value)}
            placeholder="Auto"
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f22-editors" className="block text-xs font-medium text-slate-700">
            Active Editors
          </label>
          <input
            id="f22-editors"
            type="number"
            required
            min={1}
            max={500}
            value={activeEditors}
            onChange={(e) => setActiveEditors(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f22-delta-key" className="block text-xs font-medium text-slate-700">
            Delta Field Name
          </label>
          <input
            id="f22-delta-key"
            type="text"
            required
            value={deltaKey}
            onChange={(e) => setDeltaKey(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f22-delta-val" className="block text-xs font-medium text-slate-700">
            Delta Field Value
          </label>
          <input
            id="f22-delta-val"
            type="text"
            required
            value={deltaValue}
            onChange={(e) => setDeltaValue(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div className="flex justify-end sm:col-span-2 lg:col-span-5">
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            Sync CRDT Delta
          </button>
        </div>
      </form>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600 uppercase">
            <tr>
              <th className="px-3 py-2">Document</th>
              <th className="px-3 py-2">Version</th>
              <th className="px-3 py-2">Editors</th>
              <th className="px-3 py-2">State Hash</th>
              <th className="px-3 py-2">Delta Summary</th>
              <th className="px-3 py-2">Updated</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  No CRDT snapshots match the current filter.
                </td>
              </tr>
            ) : null}
            {filtered.map((rec) => (
              <tr key={rec.id} className="hover:bg-slate-50">
                <td className="px-3 py-2 font-medium text-slate-900">{rec.documentId}</td>
                <td className="px-3 py-2">
                  <StatusBadge label={`v${rec.version}`} tone="slate" />
                </td>
                <td className="px-3 py-2 text-slate-700">{rec.activeEditors}</td>
                <td className="px-3 py-2 font-mono text-xs text-slate-600">
                  {shortHash(rec.stateVectorHash)}
                </td>
                <td className="max-w-xs truncate px-3 py-2 text-xs text-slate-700">
                  {extractDeltaSummary(rec.deltaPayloadJson)}
                </td>
                <td className="px-3 py-2 text-xs text-slate-500">{formatTimestamp(rec.updatedAt)}</td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void onDelete(rec.documentId)}
                    className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface BiDashboardsSectionProps {
  readonly records: readonly ReportScheduleDto[];
  readonly loading: boolean;
  readonly searchQuery: string;
  readonly onCreate: (payload: {
    dashboardId: string;
    scheduleName: string;
    cronExpr: string;
    embedTtlSeconds: number;
  }) => Promise<void>;
  readonly onToggleStatus: (scheduleId: string, nextStatus: "active" | "paused") => Promise<void>;
  readonly onDelete: (id: string) => Promise<void>;
}

function BiDashboardsSection({
  records,
  loading,
  searchQuery,
  onCreate,
  onToggleStatus,
  onDelete,
}: BiDashboardsSectionProps): React.ReactElement {
  const [dashboardId, setDashboardId] = useState("exec-revenue-overview");
  const [scheduleName, setScheduleName] = useState("Monday Executive Digest");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1");
  const [embedTtlSeconds, setEmbedTtlSeconds] = useState("900");

  const filtered = useMemo(
    () =>
      records.filter((rec) =>
        matchesQuery([rec.dashboardId, rec.scheduleName, rec.status, rec.cronExpr], searchQuery)
      ),
    [records, searchQuery]
  );

  const activeCount = records.filter((item) => item.status === "active").length;
  const pausedCount = records.length - activeCount;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await onCreate({
      dashboardId: dashboardId.trim(),
      scheduleName: scheduleName.trim(),
      cronExpr: cronExpr.trim(),
      embedTtlSeconds: Number(embedTtlSeconds),
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard label="Schedules" value={String(records.length)} />
        <KpiCard label="Active" value={String(activeCount)} tone="good" />
        <KpiCard label="Paused" value={String(pausedCount)} tone={pausedCount > 0 ? "warn" : "default"} />
        <KpiCard label="Embed Token Signing" value="HMAC-SHA256" />
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor="f23-dashboard-id" className="block text-xs font-medium text-slate-700">
            Dashboard ID
          </label>
          <input
            id="f23-dashboard-id"
            type="text"
            required
            maxLength={128}
            value={dashboardId}
            onChange={(e) => setDashboardId(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f23-schedule-name" className="block text-xs font-medium text-slate-700">
            Schedule Name
          </label>
          <input
            id="f23-schedule-name"
            type="text"
            required
            maxLength={160}
            value={scheduleName}
            onChange={(e) => setScheduleName(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f23-cron" className="block text-xs font-medium text-slate-700">
            Cron Expression
          </label>
          <input
            id="f23-cron"
            type="text"
            required
            minLength={5}
            maxLength={64}
            value={cronExpr}
            onChange={(e) => setCronExpr(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f23-ttl" className="block text-xs font-medium text-slate-700">
            Embed TTL (seconds)
          </label>
          <input
            id="f23-ttl"
            type="number"
            required
            min={60}
            max={3600}
            value={embedTtlSeconds}
            onChange={(e) => setEmbedTtlSeconds(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div className="flex justify-end sm:col-span-2 lg:col-span-4">
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            Create Schedule &amp; Embed Token
          </button>
        </div>
      </form>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600 uppercase">
            <tr>
              <th className="px-3 py-2">Schedule</th>
              <th className="px-3 py-2">Dashboard</th>
              <th className="px-3 py-2">Cron</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Token Expires</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                  No BI report schedules match the current filter.
                </td>
              </tr>
            ) : null}
            {filtered.map((rec) => {
              const isActive = rec.status === "active";
              const nextStatus: "active" | "paused" = isActive ? "paused" : "active";
              return (
                <tr key={rec.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">{rec.scheduleName}</td>
                  <td className="px-3 py-2 text-slate-700">{rec.dashboardId}</td>
                  <td className="px-3 py-2 font-mono text-xs text-slate-600">{rec.cronExpr}</td>
                  <td className="px-3 py-2">
                    <StatusBadge label={isActive ? "Active" : "Paused"} tone={isActive ? "green" : "amber"} />
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-500">{formatTimestamp(rec.embedExpiresAt)}</td>
                  <td className="px-3 py-2 text-right">
                    <div className="inline-flex gap-2">
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => void onToggleStatus(rec.id, nextStatus)}
                        className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50">
                        {isActive ? "Pause" : "Activate"}
                      </button>
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => void onDelete(rec.id)}
                        className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface PdfExportSectionProps {
  readonly records: readonly PdfExportJobDto[];
  readonly loading: boolean;
  readonly searchQuery: string;
  readonly onCreate: (payload: {
    templateId: string;
    format: "pdf/a" | "pdf";
    title: string;
    brandColor: string;
    data: Record<string, unknown>;
  }) => Promise<void>;
  readonly onDelete: (id: string) => Promise<void>;
}

function PdfExportSection({
  records,
  loading,
  searchQuery,
  onCreate,
  onDelete,
}: PdfExportSectionProps): React.ReactElement {
  const [templateId, setTemplateId] = useState("exec-board-pack");
  const [format, setFormat] = useState<"pdf/a" | "pdf">("pdf/a");
  const [title, setTitle] = useState("Q4 Operational Summary");
  const [brandColor, setBrandColor] = useState("#0f172a");
  const [reportPeriod, setReportPeriod] = useState("2026-Q4");
  const [metricLabel, setMetricLabel] = useState("Uptime");
  const [metricValue, setMetricValue] = useState("99.98%");

  const filtered = useMemo(
    () =>
      records.filter((rec) =>
        matchesQuery([rec.templateId, rec.format, rec.status, rec.renderedDigest], searchQuery)
      ),
    [records, searchQuery]
  );

  const completedCount = records.filter((item) => item.status === "completed").length;
  const fallbackCount = records.filter((item) => item.status === "queued_fallback").length;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await onCreate({
      templateId: templateId.trim(),
      format,
      title: title.trim(),
      brandColor: brandColor.trim(),
      data: {
        period: reportPeriod.trim(),
        metricLabel: metricLabel.trim(),
        metricValue: metricValue.trim(),
      },
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard label="Export Jobs" value={String(records.length)} />
        <KpiCard label="Completed" value={String(completedCount)} tone="good" />
        <KpiCard
          label="Fallback Queue"
          value={String(fallbackCount)}
          tone={fallbackCount > 0 ? "warn" : "default"}
        />
        <KpiCard label="Digest Integrity" value="SHA-256" />
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor="f24-template-id" className="block text-xs font-medium text-slate-700">
            Template ID
          </label>
          <input
            id="f24-template-id"
            type="text"
            required
            maxLength={128}
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f24-format" className="block text-xs font-medium text-slate-700">
            Export Format
          </label>
          <select
            id="f24-format"
            value={format}
            onChange={(e) => setFormat(e.target.value === "pdf" ? "pdf" : "pdf/a")}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm">
            <option value="pdf/a">PDF/A (Archival)</option>
            <option value="pdf">PDF (Standard)</option>
          </select>
        </div>
        <div>
          <label htmlFor="f24-title" className="block text-xs font-medium text-slate-700">
            Report Title
          </label>
          <input
            id="f24-title"
            type="text"
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f24-brand-color" className="block text-xs font-medium text-slate-700">
            Brand Hex Color
          </label>
          <input
            id="f24-brand-color"
            type="text"
            required
            pattern="^#[0-9a-fA-F]{6}$"
            value={brandColor}
            onChange={(e) => setBrandColor(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm"
          />
        </div>
        <div>
          <label htmlFor="f24-period" className="block text-xs font-medium text-slate-700">
            Report Period
          </label>
          <input
            id="f24-period"
            type="text"
            required
            value={reportPeriod}
            onChange={(e) => setReportPeriod(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f24-metric-label" className="block text-xs font-medium text-slate-700">
            Key Metric Label
          </label>
          <input
            id="f24-metric-label"
            type="text"
            required
            value={metricLabel}
            onChange={(e) => setMetricLabel(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f24-metric-value" className="block text-xs font-medium text-slate-700">
            Key Metric Value
          </label>
          <input
            id="f24-metric-value"
            type="text"
            required
            value={metricValue}
            onChange={(e) => setMetricValue(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div className="flex items-end justify-end">
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            Queue PDF Export
          </button>
        </div>
      </form>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600 uppercase">
            <tr>
              <th className="px-3 py-2">Template</th>
              <th className="px-3 py-2">Format</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">SHA-256 Digest</th>
              <th className="px-3 py-2">Summary</th>
              <th className="px-3 py-2">Created</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  No PDF export jobs match the current filter.
                </td>
              </tr>
            ) : null}
            {filtered.map((rec) => {
              const isCompleted = rec.status === "completed";
              return (
                <tr key={rec.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">{rec.templateId}</td>
                  <td className="px-3 py-2 text-slate-700 uppercase">{rec.format}</td>
                  <td className="px-3 py-2">
                    <StatusBadge
                      label={isCompleted ? "Completed" : "Queued Fallback"}
                      tone={isCompleted ? "green" : "amber"}
                    />
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-slate-600">
                    {shortHash(rec.renderedDigest)}
                  </td>
                  <td className="max-w-xs truncate px-3 py-2 text-xs text-slate-700">
                    {extractDeltaSummary(rec.payloadJson)}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-500">{formatTimestamp(rec.createdAt)}</td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void onDelete(rec.id)}
                      className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface FeatureFlagsSectionProps {
  readonly records: readonly FeatureFlagAssignmentDto[];
  readonly loading: boolean;
  readonly searchQuery: string;
  readonly onEvaluate: (payload: {
    flagKey: string;
    subjectId: string;
    rolloutPct: number;
    overrideVariant?: "on" | "off";
  }) => Promise<void>;
  readonly onDelete: (flagKey: string, subjectId: string) => Promise<void>;
}

function FeatureFlagsSection({
  records,
  loading,
  searchQuery,
  onEvaluate,
  onDelete,
}: FeatureFlagsSectionProps): React.ReactElement {
  const [flagKey, setFlagKey] = useState("ai-workspace-copilot");
  const [subjectId, setSubjectId] = useState("org-acme-01");
  const [rolloutPct, setRolloutPct] = useState("50");
  const [overrideVariant, setOverrideVariant] = useState<"" | "on" | "off">("");

  const filtered = useMemo(
    () =>
      records.filter((rec) =>
        matchesQuery([rec.flagKey, rec.subjectId, rec.variant, rec.cloudEventId], searchQuery)
      ),
    [records, searchQuery]
  );

  const onCount = records.filter((item) => item.variant === "on").length;
  const overrideCount = records.filter((item) => item.overrideRule).length;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await onEvaluate({
      flagKey: flagKey.trim(),
      subjectId: subjectId.trim(),
      rolloutPct: Number(rolloutPct),
      overrideVariant: overrideVariant === "" ? undefined : overrideVariant,
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard label="Assignments" value={String(records.length)} />
        <KpiCard label="Variant ON" value={String(onCount)} tone="good" />
        <KpiCard label="Variant OFF" value={String(records.length - onCount)} />
        <KpiCard
          label="Overrides Applied"
          value={String(overrideCount)}
          tone={overrideCount > 0 ? "warn" : "default"}
        />
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor="f25-flag-key" className="block text-xs font-medium text-slate-700">
            Flag Key
          </label>
          <input
            id="f25-flag-key"
            type="text"
            required
            maxLength={120}
            value={flagKey}
            onChange={(e) => setFlagKey(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f25-subject-id" className="block text-xs font-medium text-slate-700">
            Subject ID
          </label>
          <input
            id="f25-subject-id"
            type="text"
            required
            maxLength={128}
            value={subjectId}
            onChange={(e) => setSubjectId(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f25-rollout-pct" className="block text-xs font-medium text-slate-700">
            Rollout Percentage (0–100)
          </label>
          <input
            id="f25-rollout-pct"
            type="number"
            required
            min={0}
            max={100}
            value={rolloutPct}
            onChange={(e) => setRolloutPct(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f25-override" className="block text-xs font-medium text-slate-700">
            Override Variant
          </label>
          <select
            id="f25-override"
            value={overrideVariant}
            onChange={(e) => {
              const val = e.target.value;
              if (val === "on" || val === "off") {
                setOverrideVariant(val);
              } else {
                setOverrideVariant("");
              }
            }}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm">
            <option value="">None (Sticky Bucket)</option>
            <option value="on">Force ON</option>
            <option value="off">Force OFF</option>
          </select>
        </div>
        <div className="flex justify-end sm:col-span-2 lg:col-span-4">
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            Evaluate Flag
          </button>
        </div>
      </form>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600 uppercase">
            <tr>
              <th className="px-3 py-2">Flag Key</th>
              <th className="px-3 py-2">Subject ID</th>
              <th className="px-3 py-2">Bucket</th>
              <th className="px-3 py-2">Rollout</th>
              <th className="px-3 py-2">Variant</th>
              <th className="px-3 py-2">Override</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  No feature flag assignments match the current filter.
                </td>
              </tr>
            ) : null}
            {filtered.map((rec) => {
              const isOn = rec.variant === "on";
              return (
                <tr key={rec.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">{rec.flagKey}</td>
                  <td className="px-3 py-2 text-slate-700">{rec.subjectId}</td>
                  <td className="px-3 py-2 font-mono text-xs text-slate-600">{rec.bucket}</td>
                  <td className="px-3 py-2 text-slate-700">{rec.rolloutPct}%</td>
                  <td className="px-3 py-2">
                    <StatusBadge label={rec.variant.toUpperCase()} tone={isOn ? "green" : "slate"} />
                  </td>
                  <td className="px-3 py-2">
                    <StatusBadge
                      label={rec.overrideRule ? "Override" : "Auto"}
                      tone={rec.overrideRule ? "amber" : "slate"}
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void onDelete(rec.flagKey, rec.subjectId)}
                      className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function Batch5OperationsPanel({
  tenantId,
  modules,
  workspaceId,
}: Batch5OperationsPanelProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<Batch5Tab>(modules[0]?.tab ?? "edge-perf");
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);

  const [edgePerfRecords, setEdgePerfRecords] = useState<readonly PerfBenchmarkDto[]>([]);
  const [crdtRecords, setCrdtRecords] = useState<readonly CrdtSnapshotDto[]>([]);
  const [biRecords, setBiRecords] = useState<readonly ReportScheduleDto[]>([]);
  const [pdfRecords, setPdfRecords] = useState<readonly PdfExportJobDto[]>([]);
  const [flagRecords, setFlagRecords] = useState<readonly FeatureFlagAssignmentDto[]>([]);
  const [degradedByTab, setDegradedByTab] = useState<Record<Batch5Tab, boolean>>({
    "edge-perf": false,
    "crdt-collab": false,
    "bi-dashboards": false,
    "pdf-export": false,
    "feature-flags": false,
  });

  const activeModule = useMemo(
    () => modules.find((mod) => mod.tab === activeTab) ?? modules[0],
    [modules, activeTab]
  );

  const activeEndpoint = activeModule?.endpoint ?? DEFAULT_ENDPOINTS[activeTab];

  const applyTabRecords = useCallback(
    (tab: Batch5Tab, records: readonly unknown[], degraded: boolean): void => {
      setDegradedByTab((prev) => ({ ...prev, [tab]: degraded }));
      if (tab === "edge-perf") {
        setEdgePerfRecords(records as readonly PerfBenchmarkDto[]);
      } else if (tab === "crdt-collab") {
        setCrdtRecords(records as readonly CrdtSnapshotDto[]);
      } else if (tab === "bi-dashboards") {
        setBiRecords(records as readonly ReportScheduleDto[]);
      } else if (tab === "pdf-export") {
        setPdfRecords(records as readonly PdfExportJobDto[]);
      } else {
        setFlagRecords(records as readonly FeatureFlagAssignmentDto[]);
      }
    },
    []
  );

  const loadTab = useCallback(
    async (tab: Batch5Tab, endpoint: string): Promise<void> => {
      setLoading(true);
      try {
        const res = await fetch(buildTenantUrl(endpoint, tenantId), {
          method: "GET",
          credentials: "include",
          headers: buildHeaders(workspaceId, "GET"),
        });
        const json = (await res.json()) as ListEnvelope<unknown>;
        if (!res.ok) {
          setFeedback({ kind: "error", message: extractApiError(json, res.status) });
          return;
        }
        const records = Array.isArray(json.data?.records) ? json.data.records : [];
        applyTabRecords(tab, records, Boolean(json.data?.degraded));
      } catch (err) {
        setFeedback({
          kind: "error",
          message: err instanceof Error ? err.message : "Failed to load module data",
        });
      } finally {
        setLoading(false);
      }
    },
    [tenantId, workspaceId, applyTabRecords]
  );

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadTab(activeTab, activeEndpoint);
    }, 0);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [activeTab, activeEndpoint, loadTab]);

  const executeMutation = useCallback(
    async (
      method: "POST" | "PATCH" | "DELETE",
      body: unknown,
      successMessage: string,
      extraParams?: Record<string, string>
    ): Promise<void> => {
      setLoading(true);
      setFeedback(null);
      try {
        const res = await fetch(buildTenantUrl(activeEndpoint, tenantId, extraParams), {
          method,
          credentials: "include",
          headers: buildHeaders(workspaceId, method),
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const json: unknown = await res.json();
        if (!res.ok) {
          setFeedback({ kind: "error", message: extractApiError(json, res.status) });
          return;
        }
        setFeedback({ kind: "success", message: successMessage });
        await loadTab(activeTab, activeEndpoint);
      } catch (err) {
        setFeedback({
          kind: "error",
          message: err instanceof Error ? err.message : "Request failed",
        });
      } finally {
        setLoading(false);
      }
    },
    [activeEndpoint, activeTab, loadTab, tenantId, workspaceId]
  );

  const renderTabContent = (): React.ReactElement => {
    if (activeTab === "edge-perf") {
      return (
        <EdgePerfSection
          records={edgePerfRecords}
          loading={loading}
          searchQuery={searchQuery}
          onCreate={(payload) => executeMutation("POST", payload, "Latency benchmark recorded.")}
          onDelete={(id) => executeMutation("DELETE", undefined, "Benchmark deleted.", { id })}
        />
      );
    }
    if (activeTab === "crdt-collab") {
      return (
        <CrdtSection
          records={crdtRecords}
          loading={loading}
          searchQuery={searchQuery}
          onSync={(payload) => executeMutation("POST", payload, "CRDT delta synced.")}
          onDelete={(documentId) =>
            executeMutation("DELETE", undefined, "CRDT snapshot deleted.", { documentId })
          }
        />
      );
    }
    if (activeTab === "bi-dashboards") {
      return (
        <BiDashboardsSection
          records={biRecords}
          loading={loading}
          searchQuery={searchQuery}
          onCreate={(payload) =>
            executeMutation("POST", payload, "BI report schedule created with signed embed token.")
          }
          onToggleStatus={(scheduleId, status) =>
            executeMutation("PATCH", { scheduleId, status }, `Schedule marked ${status}.`)
          }
          onDelete={(id) => executeMutation("DELETE", undefined, "Schedule deleted.", { id })}
        />
      );
    }
    if (activeTab === "pdf-export") {
      return (
        <PdfExportSection
          records={pdfRecords}
          loading={loading}
          searchQuery={searchQuery}
          onCreate={(payload) => executeMutation("POST", payload, "PDF export job created.")}
          onDelete={(id) => executeMutation("DELETE", undefined, "Export job deleted.", { id })}
        />
      );
    }
    return (
      <FeatureFlagsSection
        records={flagRecords}
        loading={loading}
        searchQuery={searchQuery}
        onEvaluate={(payload) => executeMutation("POST", payload, "Feature flag evaluated.")}
        onDelete={(flagKey, subjectId) =>
          executeMutation("DELETE", undefined, "Flag assignment deleted.", { flagKey, subjectId })
        }
      />
    );
  };

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6" aria-label="FmgMake Batch 5 Operations">
      <header className="space-y-1 border-b border-slate-200 pb-4">
        <h1 className="text-2xl font-semibold text-slate-900">
          FmgMake Batch 5 Operations Console (R22-F21 – R22-F25)
        </h1>
        <p className="text-sm text-slate-600">
          Tenant: <span className="font-medium text-slate-900">{tenantId}</span>
          {workspaceId ? (
            <span>
              {" "}
              · Workspace Org: <span className="font-medium text-slate-900">{workspaceId}</span>
            </span>
          ) : null}
        </p>
      </header>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Batch 5 feature tabs">
        {modules.map((mod) => {
          const isSelected = mod.tab === activeTab;
          const tabClasses = isSelected
            ? "border-slate-900 bg-slate-900 text-white"
            : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50";
          return (
            <button
              key={mod.featureId}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => {
                setActiveTab(mod.tab);
                setFeedback(null);
                setSearchQuery("");
              }}
              className={`rounded-md border px-3 py-1.5 text-sm font-medium transition-colors ${tabClasses}`}>
              {mod.featureId}: {mod.title}
            </button>
          );
        })}
      </div>

      {activeModule ? (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-2 border-b border-slate-100 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                {activeModule.featureId} — {activeModule.title}
              </h2>
              <p className="text-sm text-slate-600">{activeModule.summary}</p>
            </div>
            <StatusBadge
              label={activeModule.healthy ? "Healthy" : "Attention"}
              tone={activeModule.healthy ? "green" : "red"}
            />
          </div>

          <SearchAndToolbar
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            degraded={degradedByTab[activeTab]}
            loading={loading}
            onRefresh={() => void loadTab(activeTab, activeEndpoint)}
            onToggleDegraded={(nextDegraded) =>
              void executeMutation(
                "PATCH",
                { degraded: nextDegraded },
                nextDegraded ? "Degraded mode enabled." : "Degraded mode cleared."
              )
            }
            placeholder={`Filter ${activeModule.featureId} records...`}
          />

          {feedback?.kind === "error" ? (
            <p
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {feedback.message}
            </p>
          ) : null}
          {feedback?.kind === "success" ? (
            <output className="block rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              {feedback.message}
            </output>
          ) : null}

          {renderTabContent()}
        </div>
      ) : null}
    </section>
  );
}
