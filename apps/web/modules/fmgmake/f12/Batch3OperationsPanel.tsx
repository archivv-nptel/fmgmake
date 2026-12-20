"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";

export type Batch3TabKey = "telemetry" | "mcp" | "cloudevents" | "search" | "ci";

export interface Batch3OperationsPanelProps {
  readonly workspaceId: string;
}

interface TabMeta {
  readonly key: Batch3TabKey;
  readonly label: string;
  readonly featureId: string;
  readonly endpoint: string;
  readonly description: string;
}

const ENDPOINTS: Readonly<Record<Batch3TabKey, string>> = {
  telemetry: "/api/v2/fmgmake/r07-telemetry-error-usage-metering-hook",
  mcp: "/api/v2/fmgmake/typed-mcp-server-tool-schema-contract",
  cloudevents: "/api/v2/fmgmake/r03-cloudevents-durable-workflow-bridge",
  search: "/api/v2/fmgmake/r24-hybrid-lexical-vector-search-adapter",
  ci: "/api/v2/fmgmake/automated-contract-load-regression-ci-suite",
};

const TABS: readonly TabMeta[] = [
  {
    key: "telemetry",
    label: "R22-F11 Telemetry",
    featureId: "R22-F11",
    endpoint: ENDPOINTS.telemetry,
    description: "Tail-sampled traces, latency SLO status, and usage metering.",
  },
  {
    key: "mcp",
    label: "R22-F12 MCP Server",
    featureId: "R22-F12",
    endpoint: ENDPOINTS.mcp,
    description: "Capability-scoped tool invocations with HITL approval decisions.",
  },
  {
    key: "cloudevents",
    label: "R22-F13 CloudEvents",
    featureId: "R22-F13",
    endpoint: ENDPOINTS.cloudevents,
    description: "Durable outbox enqueueing and poll/ack/fail state transitions.",
  },
  {
    key: "search",
    label: "R22-F14 Hybrid Search",
    featureId: "R22-F14",
    endpoint: ENDPOINTS.search,
    description: "Document indexing and BM25 + vector RRF hybrid ranking.",
  },
  {
    key: "ci",
    label: "R22-F15 CI Suite",
    featureId: "R22-F15",
    endpoint: ENDPOINTS.ci,
    description: "Contract drift, IDOR probe, and load SLA regression snapshots.",
  },
];

type McpToolName = "survey.read" | "survey.publish" | "webhook.dispatch" | "analytics.query";

const MCP_TOOLS: readonly McpToolName[] = [
  "survey.read",
  "survey.publish",
  "webhook.dispatch",
  "analytics.query",
];

interface TelemetryRecord {
  readonly id: string;
  readonly serviceName: string;
  readonly traceId: string;
  readonly latencyMs: number;
  readonly costUsdMicros: number;
  readonly isError: boolean;
  readonly samplingReason: string;
}

interface TelemetrySummary {
  readonly sloStatus: string;
  readonly totalTraces: number;
  readonly sampledTraces: number;
  readonly errorTraces: number;
  readonly p95LatencyMs: number;
  readonly records: readonly TelemetryRecord[];
}

interface McpInvocationRecord {
  readonly id: string;
  readonly toolName: string;
  readonly status: string;
  readonly requiresApproval: boolean;
  readonly approvedBy: string | null;
}

interface CloudEventOutboxRow {
  readonly id: string;
  readonly subject: string;
  readonly eventType: string;
  readonly idempotencyKey: string;
  readonly status: string;
  readonly attempts: number;
  readonly maxAttempts: number;
}

interface SearchHit {
  readonly externalDocId: string;
  readonly title: string;
  readonly bm25Score: number;
  readonly vectorScore: number;
  readonly rrfScore: number;
  readonly mode: string;
}

interface SearchCheckpoint {
  readonly id: string;
  readonly indexName: string;
  readonly docsIndexed: number;
  readonly status: string;
}

interface CiSnapshotRow {
  readonly id: string;
  readonly pipelineRef: string;
  readonly passed: boolean;
  readonly breakingDriftCount: number;
  readonly idorProbesPassed: number;
  readonly idorProbesTotal: number;
  readonly loadP95Ms: number;
  readonly slaTargetMs: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string, fallback = ""): string {
  const value = obj[key];
  return typeof value === "string" ? value : fallback;
}

function readNullableString(obj: Record<string, unknown>, key: string): string | null {
  const value = obj[key];
  return typeof value === "string" ? value : null;
}

function readNumber(obj: Record<string, unknown>, key: string, fallback = 0): number {
  const value = obj[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readBoolean(obj: Record<string, unknown>, key: string, fallback = false): boolean {
  const value = obj[key];
  return typeof value === "boolean" ? value : fallback;
}

function readRecordArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isRecord);
}

function parseErrorMessage(json: unknown, fallback: string): string {
  if (!isRecord(json)) {
    return fallback;
  }
  const message = readString(json, "message");
  if (message.length > 0) {
    return message;
  }
  const error = readString(json, "error");
  return error.length > 0 ? error : fallback;
}

function unwrapData(json: unknown): unknown {
  if (isRecord(json) && "data" in json) {
    return json.data;
  }
  return json;
}

function parseTelemetrySummary(json: unknown): TelemetrySummary {
  const data = unwrapData(json);
  if (!isRecord(data)) {
    return {
      sloStatus: "unknown",
      totalTraces: 0,
      sampledTraces: 0,
      errorTraces: 0,
      p95LatencyMs: 0,
      records: [],
    };
  }
  const records = readRecordArray(data.records).map((item) => ({
    id: readString(item, "id", readString(item, "traceId")),
    serviceName: readString(item, "serviceName"),
    traceId: readString(item, "traceId"),
    latencyMs: readNumber(item, "latencyMs"),
    costUsdMicros: readNumber(item, "costUsdMicros"),
    isError: readBoolean(item, "isError"),
    samplingReason: readString(item, "samplingReason", "head_sampled"),
  }));
  return {
    sloStatus: readString(data, "sloStatus", "unknown"),
    totalTraces: readNumber(data, "totalTraces", records.length),
    sampledTraces: readNumber(data, "sampledTraces"),
    errorTraces: readNumber(data, "errorTraces"),
    p95LatencyMs: readNumber(data, "p95LatencyMs"),
    records,
  };
}

function parseMcpInvocations(json: unknown): McpInvocationRecord[] {
  const data = unwrapData(json);
  return readRecordArray(data).map((item) => ({
    id: readString(item, "id"),
    toolName: readString(item, "toolName"),
    status: readString(item, "status", "pending"),
    requiresApproval: readBoolean(item, "requiresApproval"),
    approvedBy: readNullableString(item, "approvedBy"),
  }));
}

function parseCloudEventsOutbox(json: unknown): CloudEventOutboxRow[] {
  const data = unwrapData(json);
  return readRecordArray(data).map((item) => ({
    id: readString(item, "id"),
    subject: readString(item, "subject"),
    eventType: readString(item, "eventType"),
    idempotencyKey: readString(item, "idempotencyKey"),
    status: readString(item, "status", "pending"),
    attempts: readNumber(item, "attempts"),
    maxAttempts: readNumber(item, "maxAttempts", 3),
  }));
}

function parseSearchCheckpoints(json: unknown): SearchCheckpoint[] {
  const data = unwrapData(json);
  const rawList = isRecord(data) ? data.checkpoints : data;
  return readRecordArray(rawList).map((item) => ({
    id: readString(item, "id"),
    indexName: readString(item, "indexName"),
    docsIndexed: readNumber(item, "docsIndexed"),
    status: readString(item, "status", "active"),
  }));
}

function parseSearchHits(json: unknown): SearchHit[] {
  const data = unwrapData(json);
  const rawHits = isRecord(data) ? data.hits : [];
  return readRecordArray(rawHits).map((item) => ({
    externalDocId: readString(item, "externalDocId"),
    title: readString(item, "title"),
    bm25Score: readNumber(item, "bm25Score"),
    vectorScore: readNumber(item, "vectorScore"),
    rrfScore: readNumber(item, "rrfScore"),
    mode: readString(item, "mode", "hybrid_rrf"),
  }));
}

function parseCiSnapshots(json: unknown): CiSnapshotRow[] {
  const data = unwrapData(json);
  return readRecordArray(data).map((item) => ({
    id: readString(item, "id"),
    pipelineRef: readString(item, "pipelineRef"),
    passed: readBoolean(item, "passed"),
    breakingDriftCount: readNumber(item, "breakingDriftCount"),
    idorProbesPassed: readNumber(item, "idorProbesPassed"),
    idorProbesTotal: readNumber(item, "idorProbesTotal"),
    loadP95Ms: readNumber(item, "loadP95Ms"),
    slaTargetMs: readNumber(item, "slaTargetMs"),
  }));
}

function buildMcpToolInput(toolName: McpToolName, resourceId: string): Record<string, string> {
  const safeId = resourceId.trim();
  const inputMap: Readonly<Record<McpToolName, Record<string, string>>> = {
    "survey.read": { surveyId: safeId },
    "survey.publish": { surveyId: safeId, environmentId: "prod" },
    "webhook.dispatch": { endpointId: safeId, event: "survey.updated" },
    "analytics.query": { metric: safeId, window: "24h" },
  };
  return inputMap[toolName];
}

function computeClientEmbedding(text: string, dim = 8): number[] {
  const vec = new Array<number>(dim).fill(0);
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (normalized.length === 0) {
    vec[0] = 1;
    return vec;
  }
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    const bucket = (code + i * 31) % dim;
    vec[bucket] += (code % 2 === 0 ? 1 : -1) * 0.25;
  }
  const norm = Math.sqrt(vec.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) {
    vec[0] = 1;
    return vec;
  }
  return vec.map((value) => Number((value / norm).toFixed(6)));
}

function matchesFilter(filterText: string, values: readonly string[]): boolean {
  const query = filterText.trim().toLowerCase();
  if (query.length === 0) {
    return true;
  }
  return values.some((value) => value.toLowerCase().includes(query));
}

function toNonNegativeInt(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

const SLO_BADGE_STYLES: Readonly<Record<string, string>> = {
  healthy: "bg-emerald-100 text-emerald-800",
  warning: "bg-amber-100 text-amber-800",
  breached: "bg-red-100 text-red-800",
  unknown: "bg-slate-100 text-slate-700",
};

interface FetchResult {
  readonly ok: boolean;
  readonly status: number;
  readonly json: unknown;
}

async function fetchApiJson(
  url: string,
  options: {
    readonly method: "GET" | "POST" | "PATCH" | "DELETE";
    readonly body?: unknown;
  }
): Promise<FetchResult> {
  const headers: Record<string, string> = { Accept: "application/json" };
  let bodyText: string | undefined;
  if (options.method === "POST") {
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    bodyText = JSON.stringify(options.body);
  }
  const res = await fetch(url, {
    method: options.method,
    credentials: "include",
    headers,
    body: bodyText,
  });
  const json: unknown = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, json };
}

function KpiBar(props: {
  readonly workspaceId: string;
  readonly visibleRecords: number;
  readonly lastStatus: string;
}): React.ReactElement {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Batch 3 summary KPIs">
      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Workspace</p>
        <p className="mt-1 truncate text-sm font-semibold text-slate-900">{props.workspaceId}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Visible Records</p>
        <p className="mt-1 text-sm font-semibold text-slate-900">{props.visibleRecords}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Last Operation Status</p>
        <p className="mt-1 truncate text-sm font-semibold text-slate-900">{props.lastStatus}</p>
      </div>
    </div>
  );
}

function TabBar(props: {
  readonly activeTab: Batch3TabKey;
  readonly onSelect: (tab: Batch3TabKey) => void;
}): React.ReactElement {
  return (
    <div className="flex flex-wrap gap-2" role="tablist" aria-label="Batch 3 feature tabs">
      {TABS.map((tab) => {
        const isActive = tab.key === props.activeTab;
        const styleClass = isActive
          ? "border-slate-900 bg-slate-900 text-white"
          : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50";
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => props.onSelect(tab.key)}
            className={`rounded border px-3 py-1.5 text-sm font-medium ${styleClass}`}>
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

interface TelemetryTabProps {
  readonly summary: TelemetrySummary;
  readonly rows: readonly TelemetryRecord[];
  readonly loading: boolean;
  readonly onCreate: (payload: {
    serviceName: string;
    traceId: string;
    latencyMs: number;
    costUsdMicros: number;
    isError: boolean;
  }) => Promise<void>;
  readonly onDelete: (traceId: string) => Promise<void>;
}

function TelemetryTab(props: TelemetryTabProps): React.ReactElement {
  const [serviceName, setServiceName] = useState("survey-api");
  const [traceId, setTraceId] = useState("trace-0001");
  const [latencyMs, setLatencyMs] = useState("120");
  const [costUsdMicros, setCostUsdMicros] = useState("1500");
  const [isError, setIsError] = useState(false);
  const badgeClass = SLO_BADGE_STYLES[props.summary.sloStatus] ?? SLO_BADGE_STYLES.unknown;

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void props.onCreate({
      serviceName: serviceName.trim(),
      traceId: traceId.trim(),
      latencyMs: toNonNegativeInt(latencyMs, 0),
      costUsdMicros: toNonNegativeInt(costUsdMicros, 0),
      isError,
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-4 rounded border border-slate-200 bg-slate-50 p-3 text-sm">
        <span className={`rounded px-2 py-0.5 text-xs font-semibold ${badgeClass}`}>
          SLO: {props.summary.sloStatus}
        </span>
        <span>Total Traces: {props.summary.totalTraces}</span>
        <span>Sampled: {props.summary.sampledTraces}</span>
        <span>Errors: {props.summary.errorTraces}</span>
        <span>P95 Latency: {props.summary.p95LatencyMs} ms</span>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3 rounded border p-3 sm:grid-cols-6">
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          serviceName
          <input
            type="text"
            value={serviceName}
            onChange={(event) => setServiceName(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          traceId
          <input
            type="text"
            value={traceId}
            onChange={(event) => setTraceId(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700">
          latencyMs
          <input
            type="number"
            min={0}
            value={latencyMs}
            onChange={(event) => setLatencyMs(event.target.value)}
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700">
          costUsdMicros
          <input
            type="number"
            min={0}
            value={costUsdMicros}
            onChange={(event) => setCostUsdMicros(event.target.value)}
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex items-center gap-2 text-xs font-medium text-slate-700 sm:col-span-2">
          <input type="checkbox" checked={isError} onChange={(event) => setIsError(event.target.checked)} />
          isError
        </label>
        <div className="sm:col-span-4 sm:flex sm:justify-end">
          <button
            type="submit"
            disabled={props.loading}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
            Ingest Trace
          </button>
        </div>
      </form>

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600 uppercase">
            <tr>
              <th className="px-3 py-2">Service</th>
              <th className="px-3 py-2">Trace ID</th>
              <th className="px-3 py-2">samplingReason</th>
              <th className="px-3 py-2">latencyMs</th>
              <th className="px-3 py-2">sloStatus</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {props.rows.map((row) => (
              <tr key={row.id}>
                <td className="px-3 py-2">{row.serviceName}</td>
                <td className="px-3 py-2 font-mono text-xs">{row.traceId}</td>
                <td className="px-3 py-2">{row.samplingReason}</td>
                <td className="px-3 py-2">{row.latencyMs}</td>
                <td className="px-3 py-2">
                  <span className={`rounded px-2 py-0.5 text-xs font-medium ${badgeClass}`}>
                    {props.summary.sloStatus}
                  </span>
                </td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    disabled={props.loading}
                    onClick={() => void props.onDelete(row.traceId)}
                    className="rounded border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                    DELETE
                  </button>
                </td>
              </tr>
            ))}
            {props.rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-4 text-center text-xs text-slate-500">
                  No telemetry traces match the current filter.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface McpTabProps {
  readonly rows: readonly McpInvocationRecord[];
  readonly loading: boolean;
  readonly onMintToken: (toolName: McpToolName) => Promise<string | null>;
  readonly onInvoke: (payload: {
    toolName: McpToolName;
    resourceId: string;
    capabilityToken: string;
  }) => Promise<void>;
  readonly onDecision: (invocationId: string, decision: "approved" | "rejected") => Promise<void>;
  readonly onDelete: (id: string) => Promise<void>;
}

function McpTab(props: McpTabProps): React.ReactElement {
  const [toolName, setToolName] = useState<McpToolName>("survey.read");
  const [resourceId, setResourceId] = useState("survey-101");
  const [capabilityToken, setCapabilityToken] = useState("");

  const handleMint = async (): Promise<void> => {
    const token = await props.onMintToken(toolName);
    if (token) {
      setCapabilityToken(token);
    }
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void props.onInvoke({
      toolName,
      resourceId: resourceId.trim(),
      capabilityToken: capabilityToken.trim(),
    });
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3 rounded border p-3 sm:grid-cols-6">
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          toolName
          <select
            value={toolName}
            onChange={(event) => {
              const selected = MCP_TOOLS.find((item) => item === event.target.value);
              if (selected) {
                setToolName(selected);
              }
            }}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-sm">
            {MCP_TOOLS.map((tool) => (
              <option key={tool} value={tool}>
                {tool}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          resourceId
          <input
            type="text"
            value={resourceId}
            onChange={(event) => setResourceId(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          capabilityToken
          <input
            type="text"
            value={capabilityToken}
            onChange={(event) => setCapabilityToken(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-sm"
          />
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-6 sm:justify-end">
          <button
            type="button"
            disabled={props.loading}
            onClick={() => void handleMint()}
            className="rounded border border-slate-400 px-3 py-1.5 text-sm font-medium text-slate-800 disabled:opacity-50">
            Mint Token
          </button>
          <button
            type="submit"
            disabled={props.loading}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
            Invoke Tool
          </button>
        </div>
      </form>

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600 uppercase">
            <tr>
              <th className="px-3 py-2">Tool</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">HITL</th>
              <th className="px-3 py-2">Approved By</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {props.rows.map((row) => (
              <tr key={row.id}>
                <td className="px-3 py-2 font-mono text-xs">{row.toolName}</td>
                <td className="px-3 py-2">{row.status}</td>
                <td className="px-3 py-2">{row.requiresApproval ? "Required" : "Auto"}</td>
                <td className="px-3 py-2">{row.approvedBy ?? "—"}</td>
                <td className="space-x-1 px-3 py-2 text-right">
                  <button
                    type="button"
                    disabled={props.loading}
                    onClick={() => void props.onDecision(row.id, "approved")}
                    className="rounded border border-emerald-300 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={props.loading}
                    onClick={() => void props.onDecision(row.id, "rejected")}
                    className="rounded border border-amber-300 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50">
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={props.loading}
                    onClick={() => void props.onDelete(row.id)}
                    className="rounded border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                    DELETE
                  </button>
                </td>
              </tr>
            ))}
            {props.rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-4 text-center text-xs text-slate-500">
                  No MCP invocations match the current filter.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface CloudEventsTabProps {
  readonly rows: readonly CloudEventOutboxRow[];
  readonly loading: boolean;
  readonly onEnqueue: (payload: {
    subject: string;
    eventType: string;
    idempotencyKey: string;
  }) => Promise<void>;
  readonly onTransition: (outboxId: string, action: "poll" | "ack" | "fail") => Promise<void>;
  readonly onDelete: (id: string) => Promise<void>;
}

function CloudEventsTab(props: CloudEventsTabProps): React.ReactElement {
  const [subject, setSubject] = useState("workflow/run-101");
  const [eventType, setEventType] = useState("com.meridian.r22.r03_cloudevents_durable_workflow_bridge.v1");
  const [idempotencyKey, setIdempotencyKey] = useState("ce-key-0001");

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void props.onEnqueue({
      subject: subject.trim(),
      eventType: eventType.trim(),
      idempotencyKey: idempotencyKey.trim(),
    });
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3 rounded border p-3 sm:grid-cols-6">
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          subject
          <input
            type="text"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          eventType
          <input
            type="text"
            value={eventType}
            onChange={(event) => setEventType(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          idempotencyKey
          <input
            type="text"
            value={idempotencyKey}
            onChange={(event) => setIdempotencyKey(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-sm"
          />
        </label>
        <div className="sm:col-span-6 sm:flex sm:justify-end">
          <button
            type="submit"
            disabled={props.loading}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
            Enqueue Event
          </button>
        </div>
      </form>

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600 uppercase">
            <tr>
              <th className="px-3 py-2">Subject</th>
              <th className="px-3 py-2">Event Type</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Attempts</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {props.rows.map((row) => (
              <tr key={row.id}>
                <td className="px-3 py-2">{row.subject}</td>
                <td className="px-3 py-2 font-mono text-xs">{row.eventType}</td>
                <td className="px-3 py-2">{row.status}</td>
                <td className="px-3 py-2">
                  {row.attempts}/{row.maxAttempts}
                </td>
                <td className="space-x-1 px-3 py-2 text-right">
                  <button
                    type="button"
                    disabled={props.loading}
                    onClick={() => void props.onTransition(row.id, "poll")}
                    className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">
                    Poll
                  </button>
                  <button
                    type="button"
                    disabled={props.loading}
                    onClick={() => void props.onTransition(row.id, "ack")}
                    className="rounded border border-emerald-300 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">
                    Ack
                  </button>
                  <button
                    type="button"
                    disabled={props.loading}
                    onClick={() => void props.onTransition(row.id, "fail")}
                    className="rounded border border-amber-300 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50">
                    Fail
                  </button>
                  <button
                    type="button"
                    disabled={props.loading}
                    onClick={() => void props.onDelete(row.id)}
                    className="rounded border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                    DELETE
                  </button>
                </td>
              </tr>
            ))}
            {props.rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-4 text-center text-xs text-slate-500">
                  No outbox events match the current filter.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface SearchTabProps {
  readonly checkpoints: readonly SearchCheckpoint[];
  readonly hits: readonly SearchHit[];
  readonly loading: boolean;
  readonly onIndex: (payload: {
    indexName: string;
    externalDocId: string;
    title: string;
    content: string;
  }) => Promise<void>;
  readonly onSearch: (payload: { indexName: string; queryText: string }) => Promise<void>;
}

function SearchTab(props: SearchTabProps): React.ReactElement {
  const [indexName, setIndexName] = useState("responses-v1");
  const [externalDocId, setExternalDocId] = useState("doc-001");
  const [title, setTitle] = useState("Checkout feedback");
  const [content, setContent] = useState("Fast checkout and clear pricing summary.");
  const [queryText, setQueryText] = useState("checkout pricing");

  const handleIndex = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void props.onIndex({
      indexName: indexName.trim(),
      externalDocId: externalDocId.trim(),
      title: title.trim(),
      content: content.trim(),
    });
  };

  const handleSearch = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void props.onSearch({
      indexName: indexName.trim(),
      queryText: queryText.trim(),
    });
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleIndex} className="grid grid-cols-1 gap-3 rounded border p-3 sm:grid-cols-6">
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          indexName
          <input
            type="text"
            value={indexName}
            onChange={(event) => setIndexName(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          externalDocId
          <input
            type="text"
            value={externalDocId}
            onChange={(event) => setExternalDocId(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          title
          <input
            type="text"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700 sm:col-span-6">
          content
          <input
            type="text"
            value={content}
            onChange={(event) => setContent(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <div className="sm:col-span-6 sm:flex sm:justify-end">
          <button
            type="submit"
            disabled={props.loading}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
            Index Document
          </button>
        </div>
      </form>

      <form onSubmit={handleSearch} className="flex flex-wrap items-end gap-2 rounded border p-3">
        <label className="min-w-60 flex-1 text-xs font-medium text-slate-700">
          Hybrid Search Query
          <input
            type="search"
            value={queryText}
            onChange={(event) => setQueryText(event.target.value)}
            required
            placeholder="Search indexed documents..."
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={props.loading}
          className="rounded border border-slate-400 px-3 py-1.5 text-sm font-medium text-slate-900 disabled:opacity-50">
          Run Hybrid Search
        </button>
      </form>

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600 uppercase">
            <tr>
              <th className="px-3 py-2">Doc ID</th>
              <th className="px-3 py-2">Title</th>
              <th className="px-3 py-2">bm25Score</th>
              <th className="px-3 py-2">vectorScore</th>
              <th className="px-3 py-2">rrfScore</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {props.hits.map((hit) => (
              <tr key={hit.externalDocId}>
                <td className="px-3 py-2 font-mono text-xs">{hit.externalDocId}</td>
                <td className="px-3 py-2">{hit.title}</td>
                <td className="px-3 py-2">{hit.bm25Score.toFixed(4)}</td>
                <td className="px-3 py-2">{hit.vectorScore.toFixed(4)}</td>
                <td className="px-3 py-2 font-semibold">{hit.rrfScore.toFixed(4)}</td>
              </tr>
            ))}
            {props.hits.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-4 text-center text-xs text-slate-500">
                  No search hits yet. Index a document and run a hybrid search.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {props.checkpoints.length > 0 ? (
        <div className="rounded border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
          Sync Checkpoints:{" "}
          {props.checkpoints
            .map((cp) => `${cp.indexName} (${cp.docsIndexed} docs, ${cp.status})`)
            .join(" • ")}
        </div>
      ) : null}
    </div>
  );
}

interface CiSuiteTabProps {
  readonly rows: readonly CiSnapshotRow[];
  readonly loading: boolean;
  readonly onRunSuite: (payload: {
    pipelineRef: string;
    loadP95Ms: number;
    slaTargetMs: number;
    endpointPath: string;
  }) => Promise<void>;
  readonly onDelete: (id: string) => Promise<void>;
}

function CiSuiteTab(props: CiSuiteTabProps): React.ReactElement {
  const [pipelineRef, setPipelineRef] = useState("main@ci-101");
  const [loadP95Ms, setLoadP95Ms] = useState("240");
  const [slaTargetMs, setSlaTargetMs] = useState("500");
  const [endpointPath, setEndpointPath] = useState("/api/v2/surveys");

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void props.onRunSuite({
      pipelineRef: pipelineRef.trim(),
      loadP95Ms: toNonNegativeInt(loadP95Ms, 0),
      slaTargetMs: Math.max(1, toNonNegativeInt(slaTargetMs, 500)),
      endpointPath: endpointPath.trim(),
    });
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3 rounded border p-3 sm:grid-cols-6">
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          pipelineRef
          <input
            type="text"
            value={pipelineRef}
            onChange={(event) => setPipelineRef(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700">
          loadP95Ms
          <input
            type="number"
            min={0}
            value={loadP95Ms}
            onChange={(event) => setLoadP95Ms(event.target.value)}
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700">
          slaTargetMs
          <input
            type="number"
            min={1}
            value={slaTargetMs}
            onChange={(event) => setSlaTargetMs(event.target.value)}
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-700 sm:col-span-2">
          endpointPath
          <input
            type="text"
            value={endpointPath}
            onChange={(event) => setEndpointPath(event.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-sm"
          />
        </label>
        <div className="sm:col-span-6 sm:flex sm:justify-end">
          <button
            type="submit"
            disabled={props.loading}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
            Run CI Snapshot
          </button>
        </div>
      </form>

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600 uppercase">
            <tr>
              <th className="px-3 py-2">Pipeline</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">breakingDriftCount</th>
              <th className="px-3 py-2">IDOR Probes</th>
              <th className="px-3 py-2">P95 / SLA (ms)</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {props.rows.map((row) => {
              const badgeStyle = row.passed ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800";
              return (
                <tr key={row.id}>
                  <td className="px-3 py-2 font-mono text-xs">{row.pipelineRef}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded px-2 py-0.5 text-xs font-semibold ${badgeStyle}`}>
                      {row.passed ? "passed" : "failed"}
                    </span>
                  </td>
                  <td className="px-3 py-2">{row.breakingDriftCount}</td>
                  <td className="px-3 py-2">
                    {row.idorProbesPassed}/{row.idorProbesTotal}
                  </td>
                  <td className="px-3 py-2">
                    {row.loadP95Ms} / {row.slaTargetMs}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      disabled={props.loading}
                      onClick={() => void props.onDelete(row.id)}
                      className="rounded border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                      DELETE
                    </button>
                  </td>
                </tr>
              );
            })}
            {props.rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-4 text-center text-xs text-slate-500">
                  No CI snapshots match the current filter.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function Batch3OperationsPanel({ workspaceId }: Batch3OperationsPanelProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<Batch3TabKey>("telemetry");
  const [filterText, setFilterText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastStatus, setLastStatus] = useState("Idle");

  const [telemetry, setTelemetry] = useState<TelemetrySummary>({
    sloStatus: "unknown",
    totalTraces: 0,
    sampledTraces: 0,
    errorTraces: 0,
    p95LatencyMs: 0,
    records: [],
  });
  const [mcpRows, setMcpRows] = useState<McpInvocationRecord[]>([]);
  const [cloudEventRows, setCloudEventRows] = useState<CloudEventOutboxRow[]>([]);
  const [searchCheckpoints, setSearchCheckpoints] = useState<SearchCheckpoint[]>([]);
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [ciRows, setCiRows] = useState<CiSnapshotRow[]>([]);

  const tenantQuery = `tenantId=${encodeURIComponent(workspaceId)}`;

  const applyTabPayload = useCallback((tab: Batch3TabKey, json: unknown) => {
    const handlers: Readonly<Record<Batch3TabKey, () => void>> = {
      telemetry: () => setTelemetry(parseTelemetrySummary(json)),
      mcp: () => setMcpRows(parseMcpInvocations(json)),
      cloudevents: () => setCloudEventRows(parseCloudEventsOutbox(json)),
      search: () => setSearchCheckpoints(parseSearchCheckpoints(json)),
      ci: () => setCiRows(parseCiSnapshots(json)),
    };
    handlers[tab]();
  }, []);

  const loadTab = useCallback(
    async (tab: Batch3TabKey): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const result = await fetchApiJson(`${ENDPOINTS[tab]}?${tenantQuery}`, { method: "GET" });
        if (!result.ok) {
          setError(parseErrorMessage(result.json, `GET failed (HTTP ${result.status})`));
          setLastStatus(`GET ${tab} failed (${result.status})`);
          return;
        }
        applyTabPayload(tab, result.json);
        setLastStatus(`Loaded ${tab} (HTTP ${result.status})`);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load data");
        setLastStatus(`GET ${tab} error`);
      } finally {
        setLoading(false);
      }
    },
    [applyTabPayload, tenantQuery]
  );

  useEffect(() => {
    let cancelled = false;
    const hydrate = async (): Promise<void> => {
      try {
        const result = await fetchApiJson(`${ENDPOINTS[activeTab]}?${tenantQuery}`, { method: "GET" });
        if (cancelled) {
          return;
        }
        if (!result.ok) {
          setError(parseErrorMessage(result.json, `GET failed (HTTP ${result.status})`));
          setLastStatus(`GET ${activeTab} failed (${result.status})`);
          return;
        }
        applyTabPayload(activeTab, result.json);
        setLastStatus(`Loaded ${activeTab} (HTTP ${result.status})`);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load data");
          setLastStatus(`GET ${activeTab} error`);
        }
      }
    };
    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [activeTab, applyTabPayload, tenantQuery]);

  const runMutation = useCallback(
    async (
      tab: Batch3TabKey,
      label: string,
      url: string,
      method: "POST" | "PATCH" | "DELETE",
      body?: unknown
    ): Promise<FetchResult | null> => {
      setLoading(true);
      setError(null);
      try {
        const result = await fetchApiJson(url, { method, body });
        if (!result.ok) {
          setError(parseErrorMessage(result.json, `${label} failed (HTTP ${result.status})`));
          setLastStatus(`${label} failed (${result.status})`);
          return null;
        }
        setLastStatus(`${label} succeeded (HTTP ${result.status})`);
        await loadTab(tab);
        return result;
      } catch (err) {
        setError(err instanceof Error ? err.message : `${label} failed`);
        setLastStatus(`${label} error`);
        return null;
      } finally {
        setLoading(false);
      }
    },
    [loadTab]
  );

  const handleMintToken = useCallback(
    async (toolName: McpToolName): Promise<string | null> => {
      setLoading(true);
      setError(null);
      try {
        const url = `${ENDPOINTS.mcp}?${tenantQuery}&issueTokenFor=${encodeURIComponent(toolName)}`;
        const result = await fetchApiJson(url, { method: "GET" });
        if (!result.ok || !isRecord(result.json)) {
          setError(parseErrorMessage(result.json, `Mint token failed (HTTP ${result.status})`));
          setLastStatus(`Mint token failed (${result.status})`);
          return null;
        }
        const token = readString(result.json, "capabilityToken");
        setLastStatus(`Minted token for ${toolName}`);
        return token.length > 0 ? token : null;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Mint token failed");
        setLastStatus("Mint token error");
        return null;
      } finally {
        setLoading(false);
      }
    },
    [tenantQuery]
  );

  const handleHybridSearch = useCallback(
    async (payload: { indexName: string; queryText: string }): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const result = await fetchApiJson(`${ENDPOINTS.search}?${tenantQuery}`, {
          method: "POST",
          body: { action: "search", indexName: payload.indexName, queryText: payload.queryText, topK: 10 },
        });
        if (!result.ok) {
          setError(parseErrorMessage(result.json, `Search failed (HTTP ${result.status})`));
          setLastStatus(`Search failed (${result.status})`);
          return;
        }
        setSearchHits(parseSearchHits(result.json));
        setLastStatus(`Search completed (HTTP ${result.status})`);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Search failed");
        setLastStatus("Search error");
      } finally {
        setLoading(false);
      }
    },
    [tenantQuery]
  );

  const filteredTelemetry = useMemo(
    () =>
      telemetry.records.filter((row) =>
        matchesFilter(filterText, [row.serviceName, row.traceId, row.samplingReason])
      ),
    [filterText, telemetry.records]
  );
  const filteredMcp = useMemo(
    () =>
      mcpRows.filter((row) => matchesFilter(filterText, [row.toolName, row.status, row.approvedBy ?? ""])),
    [filterText, mcpRows]
  );
  const filteredCloudEvents = useMemo(
    () =>
      cloudEventRows.filter((row) =>
        matchesFilter(filterText, [row.subject, row.eventType, row.idempotencyKey, row.status])
      ),
    [filterText, cloudEventRows]
  );
  const filteredSearchHits = useMemo(
    () => searchHits.filter((hit) => matchesFilter(filterText, [hit.externalDocId, hit.title, hit.mode])),
    [filterText, searchHits]
  );
  const filteredCiRows = useMemo(
    () =>
      ciRows.filter((row) => matchesFilter(filterText, [row.pipelineRef, row.passed ? "passed" : "failed"])),
    [filterText, ciRows]
  );

  const visibleCounts: Readonly<Record<Batch3TabKey, number>> = {
    telemetry: filteredTelemetry.length,
    mcp: filteredMcp.length,
    cloudevents: filteredCloudEvents.length,
    search: filteredSearchHits.length,
    ci: filteredCiRows.length,
  };

  const tabPanels: Readonly<Record<Batch3TabKey, React.ReactNode>> = {
    telemetry: (
      <TelemetryTab
        summary={telemetry}
        rows={filteredTelemetry}
        loading={loading}
        onCreate={async (payload) => {
          await runMutation(
            "telemetry",
            "Ingest trace",
            `${ENDPOINTS.telemetry}?${tenantQuery}`,
            "POST",
            payload
          );
        }}
        onDelete={async (traceId) => {
          await runMutation(
            "telemetry",
            "Delete trace",
            `${ENDPOINTS.telemetry}?${tenantQuery}&traceId=${encodeURIComponent(traceId)}`,
            "DELETE"
          );
        }}
      />
    ),
    mcp: (
      <McpTab
        rows={filteredMcp}
        loading={loading}
        onMintToken={handleMintToken}
        onInvoke={async (payload) => {
          const mutating = payload.toolName === "survey.publish" || payload.toolName === "webhook.dispatch";
          await runMutation("mcp", "Invoke MCP tool", `${ENDPOINTS.mcp}?${tenantQuery}`, "POST", {
            toolName: payload.toolName,
            input: buildMcpToolInput(payload.toolName, payload.resourceId),
            capabilityToken: payload.capabilityToken,
            requiresApproval: mutating,
          });
        }}
        onDecision={async (invocationId, decision) => {
          await runMutation("mcp", `HITL ${decision}`, `${ENDPOINTS.mcp}?${tenantQuery}`, "PATCH", {
            invocationId,
            decision,
          });
        }}
        onDelete={async (id) => {
          await runMutation(
            "mcp",
            "Delete invocation",
            `${ENDPOINTS.mcp}?${tenantQuery}&id=${encodeURIComponent(id)}`,
            "DELETE"
          );
        }}
      />
    ),
    cloudevents: (
      <CloudEventsTab
        rows={filteredCloudEvents}
        loading={loading}
        onEnqueue={async (payload) => {
          await runMutation(
            "cloudevents",
            "Enqueue CloudEvent",
            `${ENDPOINTS.cloudevents}?${tenantQuery}`,
            "POST",
            {
              subject: payload.subject,
              eventType: payload.eventType,
              idempotencyKey: payload.idempotencyKey,
              source: "urn:fmgmake:r03-bridge",
              payload: { subject: payload.subject, eventType: payload.eventType },
            }
          );
        }}
        onTransition={async (outboxId, action) => {
          const body =
            action === "fail"
              ? { outboxId, action, errorMessage: "Marked failed by operator" }
              : { outboxId, action };
          await runMutation(
            "cloudevents",
            `Outbox ${action}`,
            `${ENDPOINTS.cloudevents}?${tenantQuery}`,
            "PATCH",
            body
          );
        }}
        onDelete={async (id) => {
          await runMutation(
            "cloudevents",
            "Delete outbox row",
            `${ENDPOINTS.cloudevents}?${tenantQuery}&id=${encodeURIComponent(id)}`,
            "DELETE"
          );
        }}
      />
    ),
    search: (
      <SearchTab
        checkpoints={searchCheckpoints}
        hits={filteredSearchHits}
        loading={loading}
        onIndex={async (payload) => {
          await runMutation("search", "Index document", `${ENDPOINTS.search}?${tenantQuery}`, "POST", {
            action: "index",
            indexName: payload.indexName,
            externalDocId: payload.externalDocId,
            title: payload.title,
            content: payload.content,
            embedding: computeClientEmbedding(`${payload.title} ${payload.content}`),
            metadata: {},
          });
        }}
        onSearch={handleHybridSearch}
      />
    ),
    ci: (
      <CiSuiteTab
        rows={filteredCiRows}
        loading={loading}
        onRunSuite={async (payload) => {
          await runMutation("ci", "Run CI snapshot", `${ENDPOINTS.ci}?${tenantQuery}`, "POST", {
            pipelineRef: payload.pipelineRef,
            baselineContracts: [
              { path: payload.endpointPath, method: "GET", requiredFields: [], responseStatus: 200 },
            ],
            candidateContracts: [
              { path: payload.endpointPath, method: "GET", requiredFields: [], responseStatus: 200 },
            ],
            idorProbes: [{ probeId: "cross-tenant-read", expectedStatus: 403, actualStatus: 403 }],
            loadP95Ms: payload.loadP95Ms,
            slaTargetMs: payload.slaTargetMs,
          });
        }}
        onDelete={async (id) => {
          await runMutation(
            "ci",
            "Delete CI snapshot",
            `${ENDPOINTS.ci}?${tenantQuery}&id=${encodeURIComponent(id)}`,
            "DELETE"
          );
        }}
      />
    ),
  };

  const activeMeta = TABS.find((tab) => tab.key === activeTab) ?? TABS[0];

  return (
    <section className="mx-auto max-w-6xl space-y-5 p-6" aria-label="FmgMake Batch 3 Operations">
      <header className="space-y-1 border-b border-slate-200 pb-4">
        <h1 className="text-2xl font-semibold text-slate-900">
          FmgMake Batch 3 Operations Console (R22-F11 – R22-F15)
        </h1>
        <p className="text-sm text-slate-600">{activeMeta.description}</p>
      </header>

      <KpiBar workspaceId={workspaceId} visibleRecords={visibleCounts[activeTab]} lastStatus={lastStatus} />

      <TabBar
        activeTab={activeTab}
        onSelect={(tab) => {
          setActiveTab(tab);
          setError(null);
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3">
        <label className="min-w-64 flex-1 text-xs font-medium text-slate-600">
          Filter records
          <input
            type="search"
            value={filterText}
            onChange={(event) => setFilterText(event.target.value)}
            placeholder={`Filter ${activeMeta.label}...`}
            className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
          />
        </label>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadTab(activeTab)}
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">
          {loading ? "Loading..." : "Refresh"}
        </button>
      </div>

      {error ? (
        <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
          <h2 className="text-base font-semibold text-slate-900">{activeMeta.label}</h2>
          <code className="text-xs text-slate-500">{activeMeta.endpoint}</code>
        </div>
        {tabPanels[activeTab]}
      </div>
    </section>
  );
}
