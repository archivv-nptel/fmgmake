"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";

export type Batch1FeatureTab = "rebac" | "micro-surveys" | "probing" | "sentiment" | "branching";

export type RebacRelation = "viewer" | "editor" | "admin" | "owner";
export type MicroSurveyTrigger = "page_view" | "rage_click" | "checkout_drop" | "custom_event";
export type SentimentPolarity = "positive" | "neutral" | "negative";
export type BranchingOperator = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" | "in";

export interface Batch1OperationsPanelProps {
  readonly workspaceId: string;
}

interface RebacTuple {
  readonly id: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly relation: RebacRelation;
  readonly subjectType: string;
  readonly subjectId: string;
}

interface MicroSurveyRecord {
  readonly id: string;
  readonly name: string;
  readonly routePattern: string;
  readonly triggerType: MicroSurveyTrigger;
  readonly cooldownSec: number;
  readonly sampleRate: number;
  readonly active: boolean;
}

interface ProbingSessionRecord {
  readonly id: string;
  readonly surveyId: string;
  readonly respondentId: string;
  readonly answerText: string;
  readonly status: "open" | "closed";
}

interface SentimentClusterRecord {
  readonly id: string;
  readonly themeKey: string;
  readonly polarity: SentimentPolarity;
  readonly responseCount: number;
  readonly avgScore: number;
}

interface BranchingDagRecord {
  readonly id: string;
  readonly dagId: string;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly sampleRule: string;
}

interface TabMeta {
  readonly id: Batch1FeatureTab;
  readonly label: string;
  readonly endpoint: string;
}

const TABS: readonly TabMeta[] = [
  { id: "rebac", label: "R22-F01 ReBAC", endpoint: "/api/v2/fmgmake/rebac" },
  { id: "micro-surveys", label: "R22-F02 Micro-Surveys", endpoint: "/api/v2/fmgmake/micro-surveys" },
  { id: "probing", label: "R22-F03 AI Probing", endpoint: "/api/v2/fmgmake/probing" },
  { id: "sentiment", label: "R22-F04 Sentiment", endpoint: "/api/v2/fmgmake/sentiment" },
  { id: "branching", label: "R22-F05 Branching DAG", endpoint: "/api/v2/fmgmake/branching" },
];

const ENDPOINT_MAP: Record<Batch1FeatureTab, string> = {
  rebac: "/api/v2/fmgmake/rebac",
  "micro-surveys": "/api/v2/fmgmake/micro-surveys",
  probing: "/api/v2/fmgmake/probing",
  sentiment: "/api/v2/fmgmake/sentiment",
  branching: "/api/v2/fmgmake/branching",
};

const RELATION_OPTIONS: readonly RebacRelation[] = ["viewer", "editor", "admin", "owner"];
const TRIGGER_OPTIONS: readonly MicroSurveyTrigger[] = [
  "page_view",
  "rage_click",
  "checkout_drop",
  "custom_event",
];
const OPERATOR_OPTIONS: readonly BranchingOperator[] = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "in",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, keys: readonly string[], fallback = ""): string {
  for (const key of keys) {
    const candidate = obj[key];
    if (typeof candidate === "string") {
      return candidate;
    }
  }
  return fallback;
}

function readNumber(obj: Record<string, unknown>, keys: readonly string[], fallback = 0): number {
  for (const key of keys) {
    const candidate = obj[key];
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      return candidate;
    }
  }
  return fallback;
}

function readBoolean(obj: Record<string, unknown>, keys: readonly string[], fallback = true): boolean {
  for (const key of keys) {
    const candidate = obj[key];
    if (typeof candidate === "boolean") {
      return candidate;
    }
  }
  return fallback;
}

function extractRawItems(payload: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload.filter(isRecord);
  }
  if (!isRecord(payload)) {
    return [];
  }
  const collectionKeys = ["items", "data", "tuples", "surveys", "sessions", "clusters", "dags"];
  for (const key of collectionKeys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) {
      return candidate.filter(isRecord);
    }
  }
  return [];
}

function toRelation(value: string): RebacRelation {
  if (value === "editor" || value === "admin" || value === "owner") {
    return value;
  }
  return "viewer";
}

function toTrigger(value: string): MicroSurveyTrigger {
  if (value === "rage_click" || value === "checkout_drop" || value === "custom_event") {
    return value;
  }
  return "page_view";
}

function toPolarity(value: string): SentimentPolarity {
  if (value === "positive" || value === "negative") {
    return value;
  }
  return "neutral";
}

function toOperator(value: string): BranchingOperator {
  const match = OPERATOR_OPTIONS.find((item) => item === value);
  return match ?? "eq";
}

function parseRebacItems(payload: unknown): readonly RebacTuple[] {
  return extractRawItems(payload).map((item, index) => ({
    id: readString(item, ["id", "tupleId"], `tuple-${index}`),
    objectType: readString(item, ["objectType", "object_type"], "workspace"),
    objectId: readString(item, ["objectId", "object_id"], ""),
    relation: toRelation(readString(item, ["relation"], "viewer")),
    subjectType: readString(item, ["subjectType", "subject_type"], "user"),
    subjectId: readString(item, ["subjectId", "subject_id"], ""),
  }));
}

function parseSurveyItems(payload: unknown): readonly MicroSurveyRecord[] {
  return extractRawItems(payload).map((item, index) => ({
    id: readString(item, ["id", "surveyId", "survey_id"], `survey-${index}`),
    name: readString(item, ["name", "title"], "Untitled survey"),
    routePattern: readString(item, ["routePattern", "route_pattern"], "/"),
    triggerType: toTrigger(readString(item, ["triggerType", "trigger_type"], "page_view")),
    cooldownSec: readNumber(item, ["cooldownSec", "cooldown_sec"], 60),
    sampleRate: readNumber(item, ["sampleRate", "sample_rate"], 1),
    active: readBoolean(item, ["active", "isActive", "is_active"], true),
  }));
}

function parseProbingItems(payload: unknown): readonly ProbingSessionRecord[] {
  return extractRawItems(payload).map((item, index) => {
    const rawStatus = readString(item, ["status"], "open").toLowerCase();
    return {
      id: readString(item, ["id", "sessionId", "session_id"], `session-${index}`),
      surveyId: readString(item, ["surveyId", "survey_id"], ""),
      respondentId: readString(item, ["respondentId", "respondent_id"], ""),
      answerText: readString(item, ["answerText", "answer_text", "latestAnswer"], ""),
      status: rawStatus === "closed" ? "closed" : "open",
    };
  });
}

function parseSentimentItems(payload: unknown): readonly SentimentClusterRecord[] {
  return extractRawItems(payload).map((item, index) => ({
    id: readString(item, ["id", "clusterId", "themeKey", "theme_key"], `cluster-${index}`),
    themeKey: readString(item, ["themeKey", "theme_key"], "general"),
    polarity: toPolarity(readString(item, ["polarity", "label"], "neutral").toLowerCase()),
    responseCount: readNumber(item, ["responseCount", "response_count", "count"], 0),
    avgScore: readNumber(item, ["avgScore", "avg_score", "score"], 0),
  }));
}

function parseBranchingItems(payload: unknown): readonly BranchingDagRecord[] {
  return extractRawItems(payload).map((item, index) => {
    const nodes = item.nodes;
    const edges = item.edges;
    const nodeCount = Array.isArray(nodes) ? nodes.length : readNumber(item, ["nodeCount", "node_count"], 0);
    const edgeCount = Array.isArray(edges) ? edges.length : readNumber(item, ["edgeCount", "edge_count"], 0);
    const dagId = readString(item, ["dagId", "dag_id", "id"], `dag-${index}`);
    return {
      id: readString(item, ["id", "dagId", "dag_id"], dagId),
      dagId,
      nodeCount,
      edgeCount,
      sampleRule: readString(item, ["sampleRule", "ruleSummary"], `${edgeCount} conditional edge(s)`),
    };
  });
}

function parseErrorText(text: string, status: number): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return `HTTP ${status}`;
  }
  return `HTTP ${status}: ${trimmed.slice(0, 180)}`;
}

async function fetchTabPayload(tab: Batch1FeatureTab, workspaceId: string): Promise<unknown> {
  const url = `${ENDPOINT_MAP[tab]}?workspaceId=${encodeURIComponent(workspaceId)}`;
  const res = await fetch(url, { method: "GET", credentials: "include" });
  if (!res.ok) {
    throw new Error(parseErrorText(await res.text(), res.status));
  }
  return res.json();
}

async function sendJsonMutation(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: Record<string, unknown>
): Promise<number> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (method === "POST") {
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  const init: RequestInit = { method, credentials: "include", headers };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new Error(parseErrorText(await res.text(), res.status));
  }
  return res.status;
}

function matchesSearch(values: readonly string[], query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  return values.some((value) => value.toLowerCase().includes(needle));
}

function PolarityBadge({ polarity }: { readonly polarity: SentimentPolarity }): React.ReactElement {
  const styles: Record<SentimentPolarity, string> = {
    positive: "bg-emerald-100 text-emerald-800 border-emerald-200",
    neutral: "bg-slate-100 text-slate-700 border-slate-200",
    negative: "bg-rose-100 text-rose-800 border-rose-200",
  };
  return (
    <span className={`inline-flex rounded border px-2 py-0.5 text-xs font-medium ${styles[polarity]}`}>
      {polarity}
    </span>
  );
}

function KpiCards({
  workspaceId,
  visibleCount,
  lastStatus,
}: {
  readonly workspaceId: string;
  readonly visibleCount: number;
  readonly lastStatus: string;
}): React.ReactElement {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Workspace</p>
        <p className="mt-1 truncate text-lg font-semibold text-slate-900">{workspaceId}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Visible Records</p>
        <p className="mt-1 text-lg font-semibold text-slate-900">{visibleCount}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Last Operation Status</p>
        <p className="mt-1 truncate text-lg font-semibold text-slate-900">{lastStatus}</p>
      </div>
    </div>
  );
}

function TabNav({
  activeTab,
  onSelect,
}: {
  readonly activeTab: Batch1FeatureTab;
  readonly onSelect: (tab: Batch1FeatureTab) => void;
}): React.ReactElement {
  return (
    <nav aria-label="Batch 1 Feature Tabs" className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
      {TABS.map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            aria-pressed={isActive}
            onClick={() => onSelect(tab.id)}
            className={`rounded-md border px-3 py-1.5 text-sm font-medium transition ${
              isActive
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}>
            {tab.label}
          </button>
        );
      })}
    </nav>
  );
}

function Toolbar({
  searchQuery,
  busy,
  onSearchChange,
  onRefresh,
}: {
  readonly searchQuery: string;
  readonly busy: boolean;
  readonly onSearchChange: (value: string) => void;
  readonly onRefresh: () => void;
}): React.ReactElement {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <label className="flex flex-1 items-center gap-2 text-sm text-slate-700">
        <span className="sr-only">Search records</span>
        <input
          type="search"
          value={searchQuery}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="Filter visible records..."
          className="w-full max-w-md rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:border-slate-500 focus:outline-none"
        />
      </label>
      <button
        type="button"
        disabled={busy}
        onClick={onRefresh}
        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
        {busy ? "Loading..." : "Refresh"}
      </button>
    </div>
  );
}

function ErrorBanner({ message }: { readonly message: string | null }): React.ReactElement | null {
  if (!message) {
    return null;
  }
  return (
    <div
      role="alert"
      className="rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
      {message}
    </div>
  );
}

function FieldInput({
  id,
  label,
  value,
  type = "text",
  min,
  max,
  step,
  placeholder,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly type?: "text" | "number";
  readonly min?: string;
  readonly max?: string;
  readonly step?: string;
  readonly placeholder?: string;
  readonly onChange: (value: string) => void;
}): React.ReactElement {
  return (
    <label htmlFor={id} className="flex flex-col gap-1 text-xs font-medium text-slate-700">
      <span>{label}</span>
      <input
        id={id}
        type={type}
        value={value}
        min={min}
        max={max}
        step={step}
        placeholder={placeholder}
        required
        onChange={(event) => onChange(event.target.value)}
        className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm font-normal text-slate-900 focus:border-slate-500 focus:outline-none"
      />
    </label>
  );
}

function RebacForm({
  busy,
  onSubmit,
}: {
  readonly busy: boolean;
  readonly onSubmit: (payload: Record<string, unknown>) => Promise<void>;
}): React.ReactElement {
  const [objectType, setObjectType] = useState("survey");
  const [objectId, setObjectId] = useState("");
  const [relation, setRelation] = useState<RebacRelation>("viewer");
  const [subjectType, setSubjectType] = useState("user");
  const [subjectId, setSubjectId] = useState("");

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void onSubmit({ objectType, objectId, relation, subjectType, subjectId });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-6">
      <FieldInput id="rebac-object-type" label="objectType" value={objectType} onChange={setObjectType} />
      <FieldInput id="rebac-object-id" label="objectId" value={objectId} onChange={setObjectId} />
      <label htmlFor="rebac-relation" className="flex flex-col gap-1 text-xs font-medium text-slate-700">
        <span>relation</span>
        <select
          id="rebac-relation"
          value={relation}
          onChange={(event) => setRelation(toRelation(event.target.value))}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900">
          {RELATION_OPTIONS.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </label>
      <FieldInput id="rebac-subject-type" label="subjectType" value={subjectType} onChange={setSubjectType} />
      <FieldInput id="rebac-subject-id" label="subjectId" value={subjectId} onChange={setSubjectId} />
      <div className="flex items-end">
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
          Grant Tuple
        </button>
      </div>
    </form>
  );
}

function MicroSurveyForm({
  busy,
  onSubmit,
}: {
  readonly busy: boolean;
  readonly onSubmit: (payload: Record<string, unknown>) => Promise<void>;
}): React.ReactElement {
  const [name, setName] = useState("");
  const [routePattern, setRoutePattern] = useState("/checkout");
  const [triggerType, setTriggerType] = useState<MicroSurveyTrigger>("page_view");
  const [cooldownSec, setCooldownSec] = useState("300");
  const [sampleRate, setSampleRate] = useState("0.25");

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void onSubmit({
      name,
      routePattern,
      triggerType,
      cooldownSec: Number(cooldownSec),
      sampleRate: Number(sampleRate),
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-6">
      <FieldInput id="ms-name" label="name" value={name} onChange={setName} />
      <FieldInput id="ms-route" label="routePattern" value={routePattern} onChange={setRoutePattern} />
      <label htmlFor="ms-trigger" className="flex flex-col gap-1 text-xs font-medium text-slate-700">
        <span>triggerType</span>
        <select
          id="ms-trigger"
          value={triggerType}
          onChange={(event) => setTriggerType(toTrigger(event.target.value))}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900">
          {TRIGGER_OPTIONS.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </label>
      <FieldInput
        id="ms-cooldown"
        label="cooldownSec"
        type="number"
        min="0"
        value={cooldownSec}
        onChange={setCooldownSec}
      />
      <FieldInput
        id="ms-sample-rate"
        label="sampleRate"
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={sampleRate}
        onChange={setSampleRate}
      />
      <div className="flex items-end">
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
          Create Survey
        </button>
      </div>
    </form>
  );
}

function ProbingForm({
  busy,
  onSubmit,
}: {
  readonly busy: boolean;
  readonly onSubmit: (payload: Record<string, unknown>) => Promise<void>;
}): React.ReactElement {
  const [surveyId, setSurveyId] = useState("");
  const [respondentId, setRespondentId] = useState("");
  const [answerText, setAnswerText] = useState("");

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void onSubmit({ surveyId, respondentId, answerText });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-4">
      <FieldInput id="probe-survey" label="surveyId" value={surveyId} onChange={setSurveyId} />
      <FieldInput
        id="probe-respondent"
        label="respondentId"
        value={respondentId}
        onChange={setRespondentId}
      />
      <FieldInput
        id="probe-answer"
        label="answerText"
        value={answerText}
        placeholder="Respondent plain text answer"
        onChange={setAnswerText}
      />
      <div className="flex items-end">
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
          Start Probe
        </button>
      </div>
    </form>
  );
}

function SentimentForm({
  busy,
  onSubmit,
}: {
  readonly busy: boolean;
  readonly onSubmit: (payload: Record<string, unknown>) => Promise<void>;
}): React.ReactElement {
  const [themeKey, setThemeKey] = useState("");
  const [responseText, setResponseText] = useState("");

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void onSubmit({ themeKey, responseText });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3">
      <FieldInput id="sent-theme" label="themeKey" value={themeKey} onChange={setThemeKey} />
      <FieldInput
        id="sent-response"
        label="responseText"
        value={responseText}
        placeholder="Plain text response for scoring"
        onChange={setResponseText}
      />
      <div className="flex items-end">
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
          Score Response
        </button>
      </div>
    </form>
  );
}

function BranchingForm({
  busy,
  onSubmit,
}: {
  readonly busy: boolean;
  readonly onSubmit: (payload: Record<string, unknown>) => Promise<void>;
}): React.ReactElement {
  const [dagId, setDagId] = useState("");
  const [nodesCsv, setNodesCsv] = useState("q1,q2,end");
  const [fromNode, setFromNode] = useState("q1");
  const [toNode, setToNode] = useState("q2");
  const [predicateField, setPredicateField] = useState("score");
  const [predicateOperator, setPredicateOperator] = useState<BranchingOperator>("gte");
  const [predicateValue, setPredicateValue] = useState("7");

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const nodes = nodesCsv
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    void onSubmit({
      dagId,
      nodes,
      edges: [
        {
          from: fromNode,
          to: toNode,
          predicate: { field: predicateField, operator: predicateOperator, value: predicateValue },
        },
      ],
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-4">
      <FieldInput id="dag-id" label="dagId" value={dagId} onChange={setDagId} />
      <FieldInput id="dag-nodes" label="nodesCsv" value={nodesCsv} onChange={setNodesCsv} />
      <FieldInput id="dag-from" label="fromNode" value={fromNode} onChange={setFromNode} />
      <FieldInput id="dag-to" label="toNode" value={toNode} onChange={setToNode} />
      <FieldInput id="dag-field" label="predicateField" value={predicateField} onChange={setPredicateField} />
      <label htmlFor="dag-operator" className="flex flex-col gap-1 text-xs font-medium text-slate-700">
        <span>predicateOperator</span>
        <select
          id="dag-operator"
          value={predicateOperator}
          onChange={(event) => setPredicateOperator(toOperator(event.target.value))}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900">
          {OPERATOR_OPTIONS.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </label>
      <FieldInput id="dag-value" label="predicateValue" value={predicateValue} onChange={setPredicateValue} />
      <div className="flex items-end">
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
          Save DAG
        </button>
      </div>
    </form>
  );
}

function RebacTable({
  items,
  busy,
  onUpgrade,
  onDelete,
}: {
  readonly items: readonly RebacTuple[];
  readonly busy: boolean;
  readonly onUpgrade: (id: string, relation: "editor" | "admin") => void;
  readonly onDelete: (id: string) => void;
}): React.ReactElement {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
          <tr>
            <th className="px-4 py-2">Object</th>
            <th className="px-4 py-2">Relation</th>
            <th className="px-4 py-2">Subject</th>
            <th className="px-4 py-2">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.map((item) => (
            <tr key={item.id}>
              <td className="px-4 py-2 font-mono text-xs">{`${item.objectType}:${item.objectId}`}</td>
              <td className="px-4 py-2">{item.relation}</td>
              <td className="px-4 py-2 font-mono text-xs">{`${item.subjectType}:${item.subjectId}`}</td>
              <td className="px-4 py-2">
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onUpgrade(item.id, "editor")}
                    className="rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50">
                    Set editor
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onUpgrade(item.id, "admin")}
                    className="rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50">
                    Set admin
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onDelete(item.id)}
                    className="rounded border border-rose-300 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50">
                    Revoke
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MicroSurveyTable({
  items,
  busy,
  onToggle,
  onDelete,
}: {
  readonly items: readonly MicroSurveyRecord[];
  readonly busy: boolean;
  readonly onToggle: (id: string, nextActive: boolean) => void;
  readonly onDelete: (id: string) => void;
}): React.ReactElement {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
          <tr>
            <th className="px-4 py-2">Name</th>
            <th className="px-4 py-2">Route</th>
            <th className="px-4 py-2">Trigger</th>
            <th className="px-4 py-2">Cooldown / Rate</th>
            <th className="px-4 py-2">Status</th>
            <th className="px-4 py-2">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.map((item) => (
            <tr key={item.id}>
              <td className="px-4 py-2 font-medium">{item.name}</td>
              <td className="px-4 py-2 font-mono text-xs">{item.routePattern}</td>
              <td className="px-4 py-2">{item.triggerType}</td>
              <td className="px-4 py-2">{`${item.cooldownSec}s / ${item.sampleRate}`}</td>
              <td className="px-4 py-2">{item.active ? "Active" : "Inactive"}</td>
              <td className="px-4 py-2">
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onToggle(item.id, !item.active)}
                    className="rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50">
                    {item.active ? "Deactivate" : "Activate"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onDelete(item.id)}
                    className="rounded border border-rose-300 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50">
                    Delete
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProbingTable({
  items,
  busy,
  onToggleStatus,
  onDelete,
}: {
  readonly items: readonly ProbingSessionRecord[];
  readonly busy: boolean;
  readonly onToggleStatus: (id: string, nextStatus: "open" | "closed") => void;
  readonly onDelete: (id: string) => void;
}): React.ReactElement {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
          <tr>
            <th className="px-4 py-2">Survey</th>
            <th className="px-4 py-2">Respondent</th>
            <th className="px-4 py-2">Answer</th>
            <th className="px-4 py-2">Status</th>
            <th className="px-4 py-2">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.map((item) => {
            const nextStatus = item.status === "open" ? "closed" : "open";
            return (
              <tr key={item.id}>
                <td className="px-4 py-2 font-mono text-xs">{item.surveyId}</td>
                <td className="px-4 py-2 font-mono text-xs">{item.respondentId}</td>
                <td className="max-w-xs truncate px-4 py-2">{item.answerText}</td>
                <td className="px-4 py-2">{item.status}</td>
                <td className="px-4 py-2">
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onToggleStatus(item.id, nextStatus)}
                      className="rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50">
                      {item.status === "open" ? "Close" : "Reopen"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onDelete(item.id)}
                      className="rounded border border-rose-300 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50">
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
  );
}

function SentimentTable({
  items,
  busy,
  onDelete,
}: {
  readonly items: readonly SentimentClusterRecord[];
  readonly busy: boolean;
  readonly onDelete: (id: string) => void;
}): React.ReactElement {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
          <tr>
            <th className="px-4 py-2">Theme</th>
            <th className="px-4 py-2">Polarity</th>
            <th className="px-4 py-2">Responses</th>
            <th className="px-4 py-2">Avg Score</th>
            <th className="px-4 py-2">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.map((item) => (
            <tr key={item.id}>
              <td className="px-4 py-2 font-mono text-xs">{item.themeKey}</td>
              <td className="px-4 py-2">
                <PolarityBadge polarity={item.polarity} />
              </td>
              <td className="px-4 py-2">{item.responseCount}</td>
              <td className="px-4 py-2">{item.avgScore.toFixed(2)}</td>
              <td className="px-4 py-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onDelete(item.id)}
                  className="rounded border border-rose-300 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50">
                  Purge
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BranchingTable({
  items,
  busy,
  onDelete,
}: {
  readonly items: readonly BranchingDagRecord[];
  readonly busy: boolean;
  readonly onDelete: (id: string) => void;
}): React.ReactElement {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
          <tr>
            <th className="px-4 py-2">DAG ID</th>
            <th className="px-4 py-2">Nodes</th>
            <th className="px-4 py-2">Edges</th>
            <th className="px-4 py-2">Summary</th>
            <th className="px-4 py-2">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.map((item) => (
            <tr key={item.id}>
              <td className="px-4 py-2 font-mono text-xs">{item.dagId}</td>
              <td className="px-4 py-2">{item.nodeCount}</td>
              <td className="px-4 py-2">{item.edgeCount}</td>
              <td className="px-4 py-2 text-slate-600">{item.sampleRule}</td>
              <td className="px-4 py-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onDelete(item.id)}
                  className="rounded border border-rose-300 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50">
                  Delete
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RecordsTable({
  activeTab,
  busy,
  rebacItems,
  surveyItems,
  probingItems,
  sentimentItems,
  branchingItems,
  onPatch,
  onDelete,
}: {
  readonly activeTab: Batch1FeatureTab;
  readonly busy: boolean;
  readonly rebacItems: readonly RebacTuple[];
  readonly surveyItems: readonly MicroSurveyRecord[];
  readonly probingItems: readonly ProbingSessionRecord[];
  readonly sentimentItems: readonly SentimentClusterRecord[];
  readonly branchingItems: readonly BranchingDagRecord[];
  readonly onPatch: (id: string, body: Record<string, unknown>) => Promise<void>;
  readonly onDelete: (id: string) => Promise<void>;
}): React.ReactElement {
  switch (activeTab) {
    case "rebac":
      return (
        <RebacTable
          items={rebacItems}
          busy={busy}
          onUpgrade={(id, relation) => void onPatch(id, { relation })}
          onDelete={(id) => void onDelete(id)}
        />
      );
    case "micro-surveys":
      return (
        <MicroSurveyTable
          items={surveyItems}
          busy={busy}
          onToggle={(id, active) => void onPatch(id, { active })}
          onDelete={(id) => void onDelete(id)}
        />
      );
    case "probing":
      return (
        <ProbingTable
          items={probingItems}
          busy={busy}
          onToggleStatus={(id, status) => void onPatch(id, { status })}
          onDelete={(id) => void onDelete(id)}
        />
      );
    case "sentiment":
      return <SentimentTable items={sentimentItems} busy={busy} onDelete={(id) => void onDelete(id)} />;
    case "branching":
      return <BranchingTable items={branchingItems} busy={busy} onDelete={(id) => void onDelete(id)} />;
  }
}

export function Batch1OperationsPanel({ workspaceId }: Batch1OperationsPanelProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<Batch1FeatureTab>("rebac");
  const [searchQuery, setSearchQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastStatus, setLastStatus] = useState("Ready");

  const [rebacItems, setRebacItems] = useState<readonly RebacTuple[]>([]);
  const [surveyItems, setSurveyItems] = useState<readonly MicroSurveyRecord[]>([]);
  const [probingItems, setProbingItems] = useState<readonly ProbingSessionRecord[]>([]);
  const [sentimentItems, setSentimentItems] = useState<readonly SentimentClusterRecord[]>([]);
  const [branchingItems, setBranchingItems] = useState<readonly BranchingDagRecord[]>([]);

  const applyPayload = useCallback((tab: Batch1FeatureTab, payload: unknown): void => {
    switch (tab) {
      case "rebac":
        setRebacItems(parseRebacItems(payload));
        break;
      case "micro-surveys":
        setSurveyItems(parseSurveyItems(payload));
        break;
      case "probing":
        setProbingItems(parseProbingItems(payload));
        break;
      case "sentiment":
        setSentimentItems(parseSentimentItems(payload));
        break;
      case "branching":
        setBranchingItems(parseBranchingItems(payload));
        break;
    }
  }, []);

  const loadTab = useCallback(
    async (tab: Batch1FeatureTab): Promise<void> => {
      setBusy(true);
      setErrorMessage(null);
      try {
        const payload = await fetchTabPayload(tab, workspaceId);
        applyPayload(tab, payload);
        setLastStatus(`GET 200 (${tab})`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to load records.";
        setErrorMessage(msg);
        setLastStatus("GET failed");
      } finally {
        setBusy(false);
      }
    },
    [applyPayload, workspaceId]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const payload = await fetchTabPayload(activeTab, workspaceId);
        if (!cancelled) {
          applyPayload(activeTab, payload);
          setErrorMessage(null);
          setLastStatus(`GET 200 (${activeTab})`);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to load records.");
          setLastStatus("GET failed");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, applyPayload, workspaceId]);

  const handleCreate = useCallback(
    async (payload: Record<string, unknown>): Promise<void> => {
      setBusy(true);
      setErrorMessage(null);
      try {
        const status = await sendJsonMutation(ENDPOINT_MAP[activeTab], "POST", {
          workspaceId,
          ...payload,
        });
        setLastStatus(`POST ${status} (${activeTab})`);
        await loadTab(activeTab);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Create failed.");
        setLastStatus("POST failed");
        setBusy(false);
      }
    },
    [activeTab, loadTab, workspaceId]
  );

  const handlePatch = useCallback(
    async (id: string, body: Record<string, unknown>): Promise<void> => {
      setBusy(true);
      setErrorMessage(null);
      try {
        const url = `${ENDPOINT_MAP[activeTab]}/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`;
        const status = await sendJsonMutation(url, "PATCH", { workspaceId, ...body });
        setLastStatus(`PATCH ${status} (${activeTab})`);
        await loadTab(activeTab);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Update failed.");
        setLastStatus("PATCH failed");
        setBusy(false);
      }
    },
    [activeTab, loadTab, workspaceId]
  );

  const handleDelete = useCallback(
    async (id: string): Promise<void> => {
      setBusy(true);
      setErrorMessage(null);
      try {
        const url = `${ENDPOINT_MAP[activeTab]}/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`;
        const status = await sendJsonMutation(url, "DELETE");
        setLastStatus(`DELETE ${status} (${activeTab})`);
        await loadTab(activeTab);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Delete failed.");
        setLastStatus("DELETE failed");
        setBusy(false);
      }
    },
    [activeTab, loadTab, workspaceId]
  );

  const filteredRebac = useMemo(
    () =>
      rebacItems.filter((item) =>
        matchesSearch(
          [item.objectType, item.objectId, item.relation, item.subjectType, item.subjectId],
          searchQuery
        )
      ),
    [rebacItems, searchQuery]
  );
  const filteredSurveys = useMemo(
    () =>
      surveyItems.filter((item) =>
        matchesSearch(
          [item.name, item.routePattern, item.triggerType, item.active ? "active" : "inactive"],
          searchQuery
        )
      ),
    [surveyItems, searchQuery]
  );
  const filteredProbing = useMemo(
    () =>
      probingItems.filter((item) =>
        matchesSearch([item.surveyId, item.respondentId, item.answerText, item.status], searchQuery)
      ),
    [probingItems, searchQuery]
  );
  const filteredSentiment = useMemo(
    () =>
      sentimentItems.filter((item) =>
        matchesSearch([item.themeKey, item.polarity, String(item.avgScore)], searchQuery)
      ),
    [sentimentItems, searchQuery]
  );
  const filteredBranching = useMemo(
    () => branchingItems.filter((item) => matchesSearch([item.dagId, item.sampleRule], searchQuery)),
    [branchingItems, searchQuery]
  );

  const visibleCount = useMemo(() => {
    const counts: Record<Batch1FeatureTab, number> = {
      rebac: filteredRebac.length,
      "micro-surveys": filteredSurveys.length,
      probing: filteredProbing.length,
      sentiment: filteredSentiment.length,
      branching: filteredBranching.length,
    };
    return counts[activeTab];
  }, [
    activeTab,
    filteredBranching.length,
    filteredProbing.length,
    filteredRebac.length,
    filteredSentiment.length,
    filteredSurveys.length,
  ]);

  const formMap: Record<TabKey, React.ReactNode> = {
    rebac: <RebacForm busy={busy} onSubmit={handleCreate} />,
    "micro-surveys": <MicroSurveyForm busy={busy} onSubmit={handleCreate} />,
    probing: <ProbingForm busy={busy} onSubmit={handleCreate} />,
    sentiment: <SentimentForm busy={busy} onSubmit={handleCreate} />,
    branching: <BranchingForm busy={busy} onSubmit={handleCreate} />,
  };
  const activeForm = formMap[activeTab];

  return (
    <section aria-label="FmgMake Batch 1 Operations" className="space-y-4">
      <KpiCards workspaceId={workspaceId} visibleCount={visibleCount} lastStatus={lastStatus} />
      <TabNav activeTab={activeTab} onSelect={setActiveTab} />
      <Toolbar
        searchQuery={searchQuery}
        busy={busy}
        onSearchChange={setSearchQuery}
        onRefresh={() => void loadTab(activeTab)}
      />
      <ErrorBanner message={errorMessage} />
      {activeForm}
      <RecordsTable
        activeTab={activeTab}
        busy={busy}
        rebacItems={filteredRebac}
        surveyItems={filteredSurveys}
        probingItems={filteredProbing}
        sentimentItems={filteredSentiment}
        branchingItems={filteredBranching}
        onPatch={handlePatch}
        onDelete={handleDelete}
      />
    </section>
  );
}
