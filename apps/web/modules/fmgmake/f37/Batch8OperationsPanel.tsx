"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BATCH8_CONTRACTS } from "./schemas";

type FeatureTabKey = "f36" | "f37" | "f38" | "f39" | "f40";
type StatusFilter = "all" | "healthy" | "degraded";
type RegionValue = "us-east-1" | "us-west-2" | "eu-central-1" | "ap-south-1" | "ap-southeast-1";
type GeoDnsPolicyValue = "latency_based" | "residency_pinned" | "active_active_quorum";
type CapabilityValue =
  | "read:aggregates"
  | "read:anonymized_rows"
  | "subscribe:cloudevents"
  | "export:parquet";
type RouteValue = "/surveys" | "/insights" | "/rebac" | "/panels" | "/settings";
type OsPlatformValue = "windows" | "macos" | "linux";
type TargetPlatformValue = "meridian-revenue-os" | "standalone-only";
type RepoValue = "R12" | "R18" | "R20" | "R21" | "R22" | "R26" | "R29";

interface FeatureTabMeta {
  readonly key: FeatureTabKey;
  readonly featureId: string;
  readonly label: string;
  readonly slug: string;
  readonly slaDesc: string;
}

interface KpiCardItem {
  readonly label: string;
  readonly value: string;
  readonly helper: string;
}

interface BannerState {
  readonly tone: "neutral" | "success" | "error";
  readonly message: string;
}

interface F36Item {
  readonly id: string;
  readonly homeRegion: string;
  readonly replicaRegionsJson: readonly string[];
  readonly geoDnsPolicy: string;
  readonly edgeLatencyP95Ms: number;
  readonly topologyDigestHex: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly createdAt?: string;
}

interface F37Item {
  readonly id: string;
  readonly partnerOrgId: string;
  readonly datasetSlug: string;
  readonly negotiatedCapsJson: readonly string[];
  readonly handshakeLatencyMs: number;
  readonly eventSummary: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly createdAt?: string;
}

interface F38Item {
  readonly id: string;
  readonly workspaceSlug: string;
  readonly enabledRoutesJson: readonly string[];
  readonly onboardingCompletedPct: number;
  readonly commandPaletteCount: number;
  readonly standaloneModeOnly: boolean;
  readonly status: string;
  readonly createdAt?: string;
}

interface F39Item {
  readonly id: string;
  readonly kioskDeviceId: string;
  readonly osPlatform: string;
  readonly kioskAutoResetSec: number;
  readonly deltaCursorSeq: number;
  readonly conflictCount: number;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly createdAt?: string;
}

interface F40Item {
  readonly id: string;
  readonly targetPlatform: string;
  readonly sdkContractVersion: string;
  readonly verifiedOidcSub: string;
  readonly verifiedOidcIssuer: string;
  readonly integratedReposJson: readonly string[];
  readonly standalonePreserved: boolean;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly createdAt?: string;
}

interface ListResponse<TItem> {
  readonly items?: readonly TItem[];
  readonly error?: string;
}

const REGION_OPTIONS: readonly RegionValue[] = [
  "us-east-1",
  "us-west-2",
  "eu-central-1",
  "ap-south-1",
  "ap-southeast-1",
];

const GEO_DNS_OPTIONS: readonly GeoDnsPolicyValue[] = [
  "latency_based",
  "residency_pinned",
  "active_active_quorum",
];

const CAPABILITY_OPTIONS: readonly CapabilityValue[] = [
  "read:aggregates",
  "read:anonymized_rows",
  "subscribe:cloudevents",
  "export:parquet",
];

const ROUTE_OPTIONS: readonly RouteValue[] = ["/surveys", "/insights", "/rebac", "/panels", "/settings"];
const OS_PLATFORM_OPTIONS: readonly OsPlatformValue[] = ["windows", "macos", "linux"];
const TARGET_PLATFORM_OPTIONS: readonly TargetPlatformValue[] = ["meridian-revenue-os", "standalone-only"];
const REPO_OPTIONS: readonly RepoValue[] = ["R12", "R18", "R20", "R21", "R22", "R26", "R29"];

const FEATURE_TABS: readonly FeatureTabMeta[] = [
  {
    key: "f36",
    featureId: BATCH8_CONTRACTS.f36.featureId,
    label: "Multi-Region Geo-Replication",
    slug: BATCH8_CONTRACTS.f36.routeSlug,
    slaDesc: BATCH8_CONTRACTS.f36.slaDesc,
  },
  {
    key: "f37",
    featureId: BATCH8_CONTRACTS.f37.featureId,
    label: "Cross-Org Federation & Marketplace",
    slug: BATCH8_CONTRACTS.f37.routeSlug,
    slaDesc: BATCH8_CONTRACTS.f37.slaDesc,
  },
  {
    key: "f38",
    featureId: BATCH8_CONTRACTS.f38.featureId,
    label: "Standalone Web Application",
    slug: BATCH8_CONTRACTS.f38.routeSlug,
    slaDesc: BATCH8_CONTRACTS.f38.slaDesc,
  },
  {
    key: "f39",
    featureId: BATCH8_CONTRACTS.f39.featureId,
    label: "Standalone Desktop Application",
    slug: BATCH8_CONTRACTS.f39.routeSlug,
    slaDesc: BATCH8_CONTRACTS.f39.slaDesc,
  },
  {
    key: "f40",
    featureId: BATCH8_CONTRACTS.f40.featureId,
    label: "Final Platform Integration",
    slug: BATCH8_CONTRACTS.f40.routeSlug,
    slaDesc: BATCH8_CONTRACTS.f40.slaDesc,
  },
];

const BANNER_CLASSES: Record<BannerState["tone"], string> = {
  neutral: "border-slate-200 bg-slate-50 text-slate-700",
  success: "border-emerald-200 bg-emerald-50 text-emerald-800",
  error: "border-rose-200 bg-rose-50 text-rose-800",
};

function createIdempotencyKey(): string {
  return crypto.randomUUID();
}

function buildRequestHeaders(workspaceId: string, isMutation: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  const trimmedWorkspace = workspaceId.trim();
  if (trimmedWorkspace.length > 0) {
    headers["x-workspace-org-id"] = trimmedWorkspace;
  }
  if (isMutation) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = createIdempotencyKey();
  }
  return headers;
}

function getStatusBadgeClass(status: string, degradedFallback?: boolean): string {
  const normalized = status.toLowerCase();
  if (
    degradedFallback ||
    normalized.includes("degraded") ||
    normalized.includes("offline") ||
    normalized.includes("fail")
  ) {
    return "bg-amber-100 text-amber-800 ring-1 ring-inset ring-amber-200";
  }
  if (normalized.includes("error") || normalized.includes("reject")) {
    return "bg-rose-100 text-rose-800 ring-1 ring-inset ring-rose-200";
  }
  return "bg-emerald-100 text-emerald-800 ring-1 ring-inset ring-emerald-200";
}

function formatTimestamp(value?: string): string {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString();
}

function extractApiError(payload: unknown, fallback: string): string {
  if (typeof payload === "object" && payload !== null && "error" in payload) {
    const err = (payload as { error?: unknown }).error;
    if (typeof err === "string" && err.length > 0) {
      return err;
    }
  }
  return fallback;
}

function matchesSearch(fields: readonly string[], query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) {
    return true;
  }
  return fields.some((field) => field.toLowerCase().includes(trimmed));
}

function isDegradedRecord(status: string, degradedFallback?: boolean): boolean {
  if (degradedFallback) {
    return true;
  }
  const normalized = status.toLowerCase();
  return normalized.includes("degraded") || normalized.includes("offline") || normalized.includes("fallback");
}

function matchesStatusFilter(status: string, filter: StatusFilter, degradedFallback?: boolean): boolean {
  if (filter === "all") {
    return true;
  }
  const degraded = isDegradedRecord(status, degradedFallback);
  return filter === "degraded" ? degraded : !degraded;
}

function toggleArrayOption<TItem extends string>(
  current: readonly TItem[],
  option: TItem,
  maxItems: number
): TItem[] {
  if (current.includes(option)) {
    return current.filter((item) => item !== option);
  }
  if (current.length >= maxItems) {
    return [...current];
  }
  return [...current, option];
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length >= 2 && entry.length <= 80)
    .slice(0, 20);
}

function averageOf(values: readonly number[]): string {
  if (values.length === 0) {
    return "0";
  }
  const total = values.reduce((acc, value) => acc + value, 0);
  return String(Math.round(total / values.length));
}

function StatusBadge(props: { readonly status: string; readonly degradedFallback?: boolean }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${getStatusBadgeClass(props.status, props.degradedFallback)}`}>
      {props.status}
    </span>
  );
}

function KpiGrid(props: { readonly items: readonly KpiCardItem[] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {props.items.map((item) => (
        <div key={item.label} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">{item.label}</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">{item.value}</p>
          <p className="mt-1 text-xs text-slate-500">{item.helper}</p>
        </div>
      ))}
    </div>
  );
}

function FeedbackBanner(props: { readonly banner: BannerState | null }) {
  if (!props.banner) {
    return null;
  }
  return (
    <output
      className={`block rounded-md border px-3 py-2 text-xs font-medium ${BANNER_CLASSES[props.banner.tone]}`}>
      {props.banner.message}
    </output>
  );
}

function FilterBar(props: {
  readonly searchQuery: string;
  readonly onSearchChange: (value: string) => void;
  readonly statusFilter: StatusFilter;
  readonly onStatusFilterChange: (value: StatusFilter) => void;
  readonly onRefresh: () => void;
  readonly busy: boolean;
  readonly searchPlaceholder: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <input
        type="search"
        value={props.searchQuery}
        onChange={(event) => props.onSearchChange(event.target.value)}
        placeholder={props.searchPlaceholder}
        aria-label="Search records"
        className="min-w-[220px] flex-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400"
      />
      <select
        value={props.statusFilter}
        onChange={(event) => props.onStatusFilterChange(event.target.value as StatusFilter)}
        aria-label="Filter by status"
        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900">
        <option value="all">All Statuses</option>
        <option value="healthy">Healthy / Active</option>
        <option value="degraded">Degraded / Fallback</option>
      </select>
      <button
        type="button"
        disabled={props.busy}
        onClick={props.onRefresh}
        className="rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50">
        Refresh
      </button>
    </div>
  );
}

function CheckboxGroup<TItem extends string>(props: {
  readonly legend: string;
  readonly options: readonly TItem[];
  readonly selected: readonly TItem[];
  readonly onToggle: (value: TItem) => void;
}) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-xs font-medium text-slate-700">{props.legend}</legend>
      <div className="flex flex-wrap gap-2">
        {props.options.map((option) => (
          <label
            key={option}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800">
            <input
              type="checkbox"
              checked={props.selected.includes(option)}
              onChange={() => props.onToggle(option)}
              className="rounded border-slate-300"
            />
            <span>{option}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function F36MultiRegionSection(props: { readonly workspaceId: string }) {
  const endpoint = `/api/v2/fmgmake/${BATCH8_CONTRACTS.f36.routeSlug}`;
  const [items, setItems] = useState<readonly F36Item[]>([]);
  const [homeRegion, setHomeRegion] = useState<RegionValue>("eu-central-1");
  const [replicaRegions, setReplicaRegions] = useState<readonly RegionValue[]>(["us-east-1", "ap-south-1"]);
  const [geoDnsPolicy, setGeoDnsPolicy] = useState<GeoDnsPolicyValue>("active_active_quorum");
  const [simulateReplicaDegraded, setSimulateReplicaDegraded] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>(null);

  const loadRecords = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch(`${endpoint}?limit=25`, {
        method: "GET",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, false),
      });
      const data = (await res.json()) as ListResponse<F36Item>;
      if (!res.ok) {
        setBanner({ tone: "error", message: extractApiError(data, `GET failed (${String(res.status)})`) });
        return;
      }
      setItems(Array.isArray(data.items) ? data.items : []);
      setBanner({
        tone: "neutral",
        message: `Loaded ${String((data.items ?? []).length)} shard topology records.`,
      });
    } catch (error) {
      setBanner({
        tone: "error",
        message: error instanceof Error ? error.message : "Failed to load records.",
      });
    } finally {
      setBusy(false);
    }
  }, [endpoint, props.workspaceId]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadRecords();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [loadRecords]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (replicaRegions.length === 0) {
      setBanner({ tone: "error", message: "Select at least one replica region." });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, true),
        body: JSON.stringify({
          homeRegion,
          replicaRegions,
          geoDnsPolicy,
          simulateReplicaDegraded,
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setBanner({ tone: "error", message: extractApiError(data, `POST failed (${String(res.status)})`) });
        return;
      }
      setBanner({ tone: "success", message: `Topology provisioned (HTTP ${String(res.status)}).` });
      await loadRecords();
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Request failed." });
    } finally {
      setBusy(false);
    }
  };

  const filteredItems = useMemo(
    () =>
      items.filter(
        (item) =>
          matchesSearch(
            [item.homeRegion, item.geoDnsPolicy, item.topologyDigestHex, ...item.replicaRegionsJson],
            searchQuery
          ) && matchesStatusFilter(item.status, statusFilter, item.degradedFallback)
      ),
    [items, searchQuery, statusFilter]
  );

  const degradedCount = items.filter((item) => isDegradedRecord(item.status, item.degradedFallback)).length;
  const kpis: readonly KpiCardItem[] = [
    { label: "Total Topologies", value: String(items.length), helper: "Regional shard directory entries" },
    { label: "Healthy", value: String(items.length - degradedCount), helper: "Quorum/active topologies" },
    { label: "Degraded", value: String(degradedCount), helper: "Fallback mode active" },
    {
      label: "Avg Edge P95",
      value: `${averageOf(items.map((item) => item.edgeLatencyP95Ms))} ms`,
      helper: "Target: < 80 ms",
    },
  ];

  return (
    <div className="space-y-5">
      <KpiGrid items={kpis} />
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Home Region</span>
            <select
              value={homeRegion}
              onChange={(event) => setHomeRegion(event.target.value as RegionValue)}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900">
              {REGION_OPTIONS.map((region) => (
                <option key={region} value={region}>
                  {region}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Geo-DNS Policy</span>
            <select
              value={geoDnsPolicy}
              onChange={(event) => setGeoDnsPolicy(event.target.value as GeoDnsPolicyValue)}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900">
              {GEO_DNS_OPTIONS.map((policy) => (
                <option key={policy} value={policy}>
                  {policy}
                </option>
              ))}
            </select>
          </label>
        </div>
        <CheckboxGroup
          legend="Replica Regions (1 to 4)"
          options={REGION_OPTIONS}
          selected={replicaRegions}
          onToggle={(value) => setReplicaRegions((prev) => toggleArrayOption(prev, value, 4))}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={simulateReplicaDegraded}
              onChange={(event) => setSimulateReplicaDegraded(event.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Simulate degraded replica fallback</span>
          </label>
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            Provision Topology
          </button>
        </div>
        <FeedbackBanner banner={banner} />
      </form>
      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
        <FilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          onRefresh={() => void loadRecords()}
          busy={busy}
          searchPlaceholder="Filter by region, DNS policy, or digest..."
        />
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 font-medium">Home</th>
                <th className="px-3 py-2 font-medium">Replicas</th>
                <th className="px-3 py-2 font-medium">Policy</th>
                <th className="px-3 py-2 font-medium">Edge P95</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {filteredItems.map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2 font-medium">{item.homeRegion}</td>
                  <td className="px-3 py-2">{item.replicaRegionsJson.join(", ")}</td>
                  <td className="px-3 py-2">{item.geoDnsPolicy}</td>
                  <td className="px-3 py-2">{String(item.edgeLatencyP95Ms)} ms</td>
                  <td className="px-3 py-2">
                    <StatusBadge status={item.status} degradedFallback={item.degradedFallback} />
                  </td>
                  <td className="px-3 py-2 text-slate-500">{formatTimestamp(item.createdAt)}</td>
                </tr>
              ))}
              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                    No regional shard records match the current filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function F37FederationSection(props: { readonly workspaceId: string }) {
  const endpoint = `/api/v2/fmgmake/${BATCH8_CONTRACTS.f37.routeSlug}`;
  const [items, setItems] = useState<readonly F37Item[]>([]);
  const [partnerOrgId, setPartnerOrgId] = useState("org_partner_99");
  const [datasetSlug, setDatasetSlug] = useState("nps-benchmarks-q4");
  const [requestedCapabilities, setRequestedCapabilities] = useState<readonly CapabilityValue[]>([
    "read:aggregates",
    "subscribe:cloudevents",
  ]);
  const [eventSummary, setEventSummary] = useState("Activated Q4 anonymized NPS feed");
  const [simulatePartnerDegraded, setSimulatePartnerDegraded] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>(null);

  const loadRecords = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch(`${endpoint}?limit=25`, {
        method: "GET",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, false),
      });
      const data = (await res.json()) as ListResponse<F37Item>;
      if (!res.ok) {
        setBanner({ tone: "error", message: extractApiError(data, `GET failed (${String(res.status)})`) });
        return;
      }
      setItems(Array.isArray(data.items) ? data.items : []);
      setBanner({
        tone: "neutral",
        message: `Loaded ${String((data.items ?? []).length)} federation links.`,
      });
    } catch (error) {
      setBanner({
        tone: "error",
        message: error instanceof Error ? error.message : "Failed to load records.",
      });
    } finally {
      setBusy(false);
    }
  }, [endpoint, props.workspaceId]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadRecords();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [loadRecords]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (requestedCapabilities.length === 0) {
      setBanner({ tone: "error", message: "Select at least one federation capability." });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, true),
        body: JSON.stringify({
          partnerOrgId: partnerOrgId.trim(),
          datasetSlug: datasetSlug.trim(),
          requestedCapabilities,
          eventSummary: eventSummary.trim(),
          simulatePartnerDegraded,
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setBanner({ tone: "error", message: extractApiError(data, `POST failed (${String(res.status)})`) });
        return;
      }
      setBanner({ tone: "success", message: `Federation handshake completed (HTTP ${String(res.status)}).` });
      await loadRecords();
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Request failed." });
    } finally {
      setBusy(false);
    }
  };

  const filteredItems = useMemo(
    () =>
      items.filter(
        (item) =>
          matchesSearch(
            [item.partnerOrgId, item.datasetSlug, item.eventSummary, ...item.negotiatedCapsJson],
            searchQuery
          ) && matchesStatusFilter(item.status, statusFilter, item.degradedFallback)
      ),
    [items, searchQuery, statusFilter]
  );

  const degradedCount = items.filter((item) => isDegradedRecord(item.status, item.degradedFallback)).length;
  const kpis: readonly KpiCardItem[] = [
    { label: "Federation Links", value: String(items.length), helper: "Cross-org data contracts" },
    { label: "Active Links", value: String(items.length - degradedCount), helper: "Negotiated successfully" },
    { label: "Degraded", value: String(degradedCount), helper: "Partner fallback active" },
    {
      label: "Avg Handshake",
      value: `${averageOf(items.map((item) => item.handshakeLatencyMs))} ms`,
      helper: "Target: < 50 ms",
    },
  ];

  return (
    <div className="space-y-5">
      <KpiGrid items={kpis} />
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Partner Org ID</span>
            <input
              type="text"
              required
              minLength={3}
              maxLength={128}
              value={partnerOrgId}
              onChange={(event) => setPartnerOrgId(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Dataset Slug</span>
            <input
              type="text"
              required
              minLength={3}
              maxLength={128}
              value={datasetSlug}
              onChange={(event) => setDatasetSlug(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </label>
        </div>
        <label className="block space-y-1 text-xs font-medium text-slate-700">
          <span>Event Summary</span>
          <input
            type="text"
            required
            minLength={3}
            maxLength={240}
            value={eventSummary}
            onChange={(event) => setEventSummary(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
          />
        </label>
        <CheckboxGroup
          legend="Requested Capabilities (1 to 4)"
          options={CAPABILITY_OPTIONS}
          selected={requestedCapabilities}
          onToggle={(value) => setRequestedCapabilities((prev) => toggleArrayOption(prev, value, 4))}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={simulatePartnerDegraded}
              onChange={(event) => setSimulatePartnerDegraded(event.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Simulate partner degraded fallback</span>
          </label>
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            Negotiate Link
          </button>
        </div>
        <FeedbackBanner banner={banner} />
      </form>
      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
        <FilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          onRefresh={() => void loadRecords()}
          busy={busy}
          searchPlaceholder="Filter by partner org, dataset, or summary..."
        />
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 font-medium">Partner Org</th>
                <th className="px-3 py-2 font-medium">Dataset</th>
                <th className="px-3 py-2 font-medium">Capabilities</th>
                <th className="px-3 py-2 font-medium">Latency</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {filteredItems.map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2 font-medium">{item.partnerOrgId}</td>
                  <td className="px-3 py-2">{item.datasetSlug}</td>
                  <td className="px-3 py-2">{item.negotiatedCapsJson.join(", ")}</td>
                  <td className="px-3 py-2">{String(item.handshakeLatencyMs)} ms</td>
                  <td className="px-3 py-2">
                    <StatusBadge status={item.status} degradedFallback={item.degradedFallback} />
                  </td>
                  <td className="px-3 py-2 text-slate-500">{formatTimestamp(item.createdAt)}</td>
                </tr>
              ))}
              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                    No federation link records match the current filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function F38StandaloneWebSection(props: { readonly workspaceId: string }) {
  const endpoint = `/api/v2/fmgmake/${BATCH8_CONTRACTS.f38.routeSlug}`;
  const [items, setItems] = useState<readonly F38Item[]>([]);
  const [workspaceSlug, setWorkspaceSlug] = useState("meridian-standalone");
  const [enabledRoutes, setEnabledRoutes] = useState<readonly RouteValue[]>([
    "/surveys",
    "/insights",
    "/rebac",
    "/panels",
    "/settings",
  ]);
  const [onboardingStepsCompleted, setOnboardingStepsCompleted] = useState(5);
  const [commandPaletteText, setCommandPaletteText] = useState(
    "new-survey, open-rebac-debugger, export-insights"
  );
  const [standaloneModeOnly, setStandaloneModeOnly] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>(null);

  const loadRecords = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch(`${endpoint}?limit=25`, {
        method: "GET",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, false),
      });
      const data = (await res.json()) as ListResponse<F38Item>;
      if (!res.ok) {
        setBanner({ tone: "error", message: extractApiError(data, `GET failed (${String(res.status)})`) });
        return;
      }
      setItems(Array.isArray(data.items) ? data.items : []);
      setBanner({
        tone: "neutral",
        message: `Loaded ${String((data.items ?? []).length)} standalone web workspaces.`,
      });
    } catch (error) {
      setBanner({
        tone: "error",
        message: error instanceof Error ? error.message : "Failed to load records.",
      });
    } finally {
      setBusy(false);
    }
  }, [endpoint, props.workspaceId]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadRecords();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [loadRecords]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const commandPaletteActions = parseCommaList(commandPaletteText);
    if (enabledRoutes.length === 0) {
      setBanner({ tone: "error", message: "Select at least one enabled route." });
      return;
    }
    if (commandPaletteActions.length === 0) {
      setBanner({ tone: "error", message: "Provide at least one command palette action." });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, true),
        body: JSON.stringify({
          workspaceSlug: workspaceSlug.trim(),
          enabledRoutes,
          onboardingStepsCompleted,
          commandPaletteActions,
          standaloneModeOnly,
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setBanner({ tone: "error", message: extractApiError(data, `POST failed (${String(res.status)})`) });
        return;
      }
      setBanner({ tone: "success", message: `Standalone workspace saved (HTTP ${String(res.status)}).` });
      await loadRecords();
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Request failed." });
    } finally {
      setBusy(false);
    }
  };

  const filteredItems = useMemo(
    () =>
      items.filter(
        (item) =>
          matchesSearch([item.workspaceSlug, ...item.enabledRoutesJson], searchQuery) &&
          matchesStatusFilter(item.status, statusFilter)
      ),
    [items, searchQuery, statusFilter]
  );

  const standaloneCount = items.filter((item) => item.standaloneModeOnly).length;
  const kpis: readonly KpiCardItem[] = [
    { label: "Web Workspaces", value: String(items.length), helper: "Configured standalone apps" },
    { label: "Standalone Only", value: String(standaloneCount), helper: "Zero P1 dependencies" },
    {
      label: "Avg Onboarding",
      value: `${averageOf(items.map((item) => item.onboardingCompletedPct))}%`,
      helper: "Target: < 2 min flow",
    },
    {
      label: "Avg Palette Actions",
      value: averageOf(items.map((item) => item.commandPaletteCount)),
      helper: "Quick command entries",
    },
  ];

  return (
    <div className="space-y-5">
      <KpiGrid items={kpis} />
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Workspace Slug</span>
            <input
              type="text"
              required
              minLength={2}
              maxLength={80}
              value={workspaceSlug}
              onChange={(event) => setWorkspaceSlug(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Onboarding Steps Completed (0–5)</span>
            <input
              type="number"
              min={0}
              max={5}
              required
              value={onboardingStepsCompleted}
              onChange={(event) => setOnboardingStepsCompleted(Number(event.target.value))}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </label>
        </div>
        <label className="block space-y-1 text-xs font-medium text-slate-700">
          <span>Command Palette Actions (comma-separated)</span>
          <input
            type="text"
            required
            value={commandPaletteText}
            onChange={(event) => setCommandPaletteText(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
          />
        </label>
        <CheckboxGroup
          legend="Enabled Routes (1 to 5)"
          options={ROUTE_OPTIONS}
          selected={enabledRoutes}
          onToggle={(value) => setEnabledRoutes((prev) => toggleArrayOption(prev, value, 5))}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={standaloneModeOnly}
              onChange={(event) => setStandaloneModeOnly(event.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Enforce standalone mode only</span>
          </label>
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            Save Workspace
          </button>
        </div>
        <FeedbackBanner banner={banner} />
      </form>
      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
        <FilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          onRefresh={() => void loadRecords()}
          busy={busy}
          searchPlaceholder="Filter by workspace slug or route..."
        />
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 font-medium">Slug</th>
                <th className="px-3 py-2 font-medium">Routes</th>
                <th className="px-3 py-2 font-medium">Onboarding</th>
                <th className="px-3 py-2 font-medium">Actions</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {filteredItems.map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2 font-medium">{item.workspaceSlug}</td>
                  <td className="px-3 py-2">{item.enabledRoutesJson.join(", ")}</td>
                  <td className="px-3 py-2">{String(item.onboardingCompletedPct)}%</td>
                  <td className="px-3 py-2">{String(item.commandPaletteCount)}</td>
                  <td className="px-3 py-2">
                    <StatusBadge status={item.status} />
                  </td>
                  <td className="px-3 py-2 text-slate-500">{formatTimestamp(item.createdAt)}</td>
                </tr>
              ))}
              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                    No standalone web workspace records match the current filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function F39DesktopAppSection(props: { readonly workspaceId: string }) {
  const endpoint = `/api/v2/fmgmake/${BATCH8_CONTRACTS.f39.routeSlug}`;
  const [items, setItems] = useState<readonly F39Item[]>([]);
  const [kioskDeviceId, setKioskDeviceId] = useState("tauri-clinic-04");
  const [osPlatform, setOsPlatform] = useState<OsPlatformValue>("linux");
  const [kioskAutoResetSec, setKioskAutoResetSec] = useState(90);
  const [vaultDeltaPayload, setVaultDeltaPayload] = useState("batch=resp_1:score=9");
  const [clientCursorSeq, setClientCursorSeq] = useState(0);
  const [simulateOfflineKiosk, setSimulateOfflineKiosk] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>(null);

  const loadRecords = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch(`${endpoint}?limit=25`, {
        method: "GET",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, false),
      });
      const data = (await res.json()) as ListResponse<F39Item>;
      if (!res.ok) {
        setBanner({ tone: "error", message: extractApiError(data, `GET failed (${String(res.status)})`) });
        return;
      }
      setItems(Array.isArray(data.items) ? data.items : []);
      setBanner({
        tone: "neutral",
        message: `Loaded ${String((data.items ?? []).length)} desktop vault syncs.`,
      });
    } catch (error) {
      setBanner({
        tone: "error",
        message: error instanceof Error ? error.message : "Failed to load records.",
      });
    } finally {
      setBusy(false);
    }
  }, [endpoint, props.workspaceId]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadRecords();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [loadRecords]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, true),
        body: JSON.stringify({
          kioskDeviceId: kioskDeviceId.trim(),
          osPlatform,
          kioskAutoResetSec,
          vaultDeltaPayload,
          clientCursorSeq,
          simulateOfflineKiosk,
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setBanner({ tone: "error", message: extractApiError(data, `POST failed (${String(res.status)})`) });
        return;
      }
      setBanner({ tone: "success", message: `Desktop vault synced (HTTP ${String(res.status)}).` });
      await loadRecords();
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Request failed." });
    } finally {
      setBusy(false);
    }
  };

  const filteredItems = useMemo(
    () =>
      items.filter(
        (item) =>
          matchesSearch([item.kioskDeviceId, item.osPlatform, item.status], searchQuery) &&
          matchesStatusFilter(item.status, statusFilter, item.degradedFallback)
      ),
    [items, searchQuery, statusFilter]
  );

  const degradedCount = items.filter((item) => isDegradedRecord(item.status, item.degradedFallback)).length;
  const totalConflicts = items.reduce((acc, item) => acc + item.conflictCount, 0);
  const kpis: readonly KpiCardItem[] = [
    { label: "Vault Syncs", value: String(items.length), helper: "Encrypted kiosk checkpoints" },
    { label: "Online Synced", value: String(items.length - degradedCount), helper: "SQLCipher verified" },
    { label: "Offline Fallback", value: String(degradedCount), helper: "Queued on device" },
    { label: "Sync Conflicts", value: String(totalConflicts), helper: "Total unresolved deltas" },
  ];

  return (
    <div className="space-y-5">
      <KpiGrid items={kpis} />
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Kiosk Device ID</span>
            <input
              type="text"
              required
              minLength={3}
              maxLength={128}
              value={kioskDeviceId}
              onChange={(event) => setKioskDeviceId(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>OS Platform</span>
            <select
              value={osPlatform}
              onChange={(event) => setOsPlatform(event.target.value as OsPlatformValue)}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900">
              {OS_PLATFORM_OPTIONS.map((platform) => (
                <option key={platform} value={platform}>
                  {platform}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Auto-Reset (sec)</span>
            <input
              type="number"
              min={15}
              max={3600}
              required
              value={kioskAutoResetSec}
              onChange={(event) => setKioskAutoResetSec(Number(event.target.value))}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Client Cursor Seq</span>
            <input
              type="number"
              min={0}
              required
              value={clientCursorSeq}
              onChange={(event) => setClientCursorSeq(Number(event.target.value))}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </label>
        </div>
        <label className="block space-y-1 text-xs font-medium text-slate-700">
          <span>Vault Delta Batch Summary</span>
          <input
            type="text"
            required
            minLength={4}
            maxLength={16384}
            value={vaultDeltaPayload}
            onChange={(event) => setVaultDeltaPayload(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
          />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={simulateOfflineKiosk}
              onChange={(event) => setSimulateOfflineKiosk(event.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Simulate offline kiosk mode</span>
          </label>
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            Sync Desktop Vault
          </button>
        </div>
        <FeedbackBanner banner={banner} />
      </form>
      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
        <FilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          onRefresh={() => void loadRecords()}
          busy={busy}
          searchPlaceholder="Filter by device ID or OS platform..."
        />
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 font-medium">Device</th>
                <th className="px-3 py-2 font-medium">OS</th>
                <th className="px-3 py-2 font-medium">Cursor</th>
                <th className="px-3 py-2 font-medium">Conflicts</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {filteredItems.map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2 font-medium">{item.kioskDeviceId}</td>
                  <td className="px-3 py-2">{item.osPlatform}</td>
                  <td className="px-3 py-2">{String(item.deltaCursorSeq)}</td>
                  <td className="px-3 py-2">{String(item.conflictCount)}</td>
                  <td className="px-3 py-2">
                    <StatusBadge status={item.status} degradedFallback={item.degradedFallback} />
                  </td>
                  <td className="px-3 py-2 text-slate-500">{formatTimestamp(item.createdAt)}</td>
                </tr>
              ))}
              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                    No desktop vault sync records match the current filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function F40PlatformIntegrationSection(props: { readonly workspaceId: string }) {
  const endpoint = `/api/v2/fmgmake/${BATCH8_CONTRACTS.f40.routeSlug}`;
  const [items, setItems] = useState<readonly F40Item[]>([]);
  const [targetPlatform, setTargetPlatform] = useState<TargetPlatformValue>("meridian-revenue-os");
  const [sdkContractVersion, setSdkContractVersion] = useState("sdk.v1.frozen");
  const [oidcIdToken, setOidcIdToken] = useState("");
  const [expectedIssuer, setExpectedIssuer] = useState("https://auth.meridian.local");
  const [integratedRepos, setIntegratedRepos] = useState<readonly RepoValue[]>(["R12", "R18", "R22", "R29"]);
  const [standalonePreserved, setStandalonePreserved] = useState(true);
  const [simulatePlatformDegraded, setSimulatePlatformDegraded] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>(null);

  const loadRecords = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch(`${endpoint}?limit=25`, {
        method: "GET",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, false),
      });
      const data = (await res.json()) as ListResponse<F40Item>;
      if (!res.ok) {
        setBanner({ tone: "error", message: extractApiError(data, `GET failed (${String(res.status)})`) });
        return;
      }
      setItems(Array.isArray(data.items) ? data.items : []);
      setBanner({
        tone: "neutral",
        message: `Loaded ${String((data.items ?? []).length)} integration claims.`,
      });
    } catch (error) {
      setBanner({
        tone: "error",
        message: error instanceof Error ? error.message : "Failed to load records.",
      });
    } finally {
      setBusy(false);
    }
  }, [endpoint, props.workspaceId]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadRecords();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [loadRecords]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (integratedRepos.length === 0) {
      setBanner({ tone: "error", message: "Select at least one integrated repository." });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: buildRequestHeaders(props.workspaceId, true),
        body: JSON.stringify({
          targetPlatform,
          sdkContractVersion: sdkContractVersion.trim(),
          oidcIdToken: oidcIdToken.trim(),
          expectedIssuer: expectedIssuer.trim(),
          integratedRepos,
          standalonePreserved,
          simulatePlatformDegraded,
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setBanner({ tone: "error", message: extractApiError(data, `POST failed (${String(res.status)})`) });
        return;
      }
      setBanner({ tone: "success", message: `Integration claim verified (HTTP ${String(res.status)}).` });
      await loadRecords();
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Request failed." });
    } finally {
      setBusy(false);
    }
  };

  const filteredItems = useMemo(
    () =>
      items.filter(
        (item) =>
          matchesSearch(
            [
              item.targetPlatform,
              item.sdkContractVersion,
              item.verifiedOidcSub,
              item.verifiedOidcIssuer,
              ...item.integratedReposJson,
            ],
            searchQuery
          ) && matchesStatusFilter(item.status, statusFilter, item.degradedFallback)
      ),
    [items, searchQuery, statusFilter]
  );

  const degradedCount = items.filter((item) => isDegradedRecord(item.status, item.degradedFallback)).length;
  const standaloneKept = items.filter((item) => item.standalonePreserved).length;
  const kpis: readonly KpiCardItem[] = [
    { label: "Total Claims", value: String(items.length), helper: "Platform integration proofs" },
    { label: "Verified Active", value: String(items.length - degradedCount), helper: "OIDC/ReBAC validated" },
    { label: "Degraded", value: String(degradedCount), helper: "Fallback mode active" },
    { label: "Standalone Preserved", value: String(standaloneKept), helper: "Independent mode intact" },
  ];

  return (
    <div className="space-y-5">
      <KpiGrid items={kpis} />
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Target Platform</span>
            <select
              value={targetPlatform}
              onChange={(event) => setTargetPlatform(event.target.value as TargetPlatformValue)}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900">
              {TARGET_PLATFORM_OPTIONS.map((platform) => (
                <option key={platform} value={platform}>
                  {platform}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>SDK Contract Version</span>
            <input
              type="text"
              required
              minLength={3}
              maxLength={64}
              value={sdkContractVersion}
              onChange={(event) => setSdkContractVersion(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Expected OIDC Issuer</span>
            <input
              type="url"
              required
              value={expectedIssuer}
              onChange={(event) => setExpectedIssuer(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>OIDC ID Token (HS256 JWT)</span>
            <input
              type="password"
              required
              minLength={10}
              maxLength={4096}
              value={oidcIdToken}
              onChange={(event) => setOidcIdToken(event.target.value)}
              placeholder="Paste signed OIDC ID token"
              className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </label>
        </div>
        <CheckboxGroup
          legend="Integrated Repositories (1 to 7)"
          options={REPO_OPTIONS}
          selected={integratedRepos}
          onToggle={(value) => setIntegratedRepos((prev) => toggleArrayOption(prev, value, 7))}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-4">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={standalonePreserved}
                onChange={(event) => setStandalonePreserved(event.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Standalone mode preserved</span>
            </label>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={simulatePlatformDegraded}
                onChange={(event) => setSimulatePlatformDegraded(event.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Simulate platform degraded fallback</span>
            </label>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            Verify Integration
          </button>
        </div>
        <FeedbackBanner banner={banner} />
      </form>
      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
        <FilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          onRefresh={() => void loadRecords()}
          busy={busy}
          searchPlaceholder="Filter by platform, issuer, subject, or repo..."
        />
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 font-medium">Platform</th>
                <th className="px-3 py-2 font-medium">SDK</th>
                <th className="px-3 py-2 font-medium">OIDC Sub</th>
                <th className="px-3 py-2 font-medium">Repos</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {filteredItems.map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2 font-medium">{item.targetPlatform}</td>
                  <td className="px-3 py-2">{item.sdkContractVersion}</td>
                  <td className="px-3 py-2">{item.verifiedOidcSub}</td>
                  <td className="px-3 py-2">{item.integratedReposJson.join(", ")}</td>
                  <td className="px-3 py-2">
                    <StatusBadge status={item.status} degradedFallback={item.degradedFallback} />
                  </td>
                  <td className="px-3 py-2 text-slate-500">{formatTimestamp(item.createdAt)}</td>
                </tr>
              ))}
              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                    No platform integration claim records match the current filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function renderActiveSection(activeTab: FeatureTabKey, workspaceId: string) {
  switch (activeTab) {
    case "f36":
      return <F36MultiRegionSection workspaceId={workspaceId} />;
    case "f37":
      return <F37FederationSection workspaceId={workspaceId} />;
    case "f38":
      return <F38StandaloneWebSection workspaceId={workspaceId} />;
    case "f39":
      return <F39DesktopAppSection workspaceId={workspaceId} />;
    case "f40":
      return <F40PlatformIntegrationSection workspaceId={workspaceId} />;
  }
}

export function Batch8OperationsPanel(props: { readonly workspaceId: string }) {
  const [activeTab, setActiveTab] = useState<FeatureTabKey>("f36");
  const currentTab = FEATURE_TABS.find((tab) => tab.key === activeTab) ?? FEATURE_TABS[0];

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold text-slate-900">FMGMake Batch 8 Operations</h1>
          <p className="text-sm text-slate-600">
            {currentTab.featureId} — {currentTab.label} ({currentTab.slaDesc})
          </p>
        </div>
        <span className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700">
          Workspace: {props.workspaceId || "unscoped"}
        </span>
      </header>

      <div role="tablist" aria-label="Batch 8 Operations" className="flex flex-wrap gap-2">
        {FEATURE_TABS.map((tab) => {
          const selected = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActiveTab(tab.key)}
              className={
                selected
                  ? "rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white"
                  : "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              }>
              {tab.featureId}: {tab.label}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" aria-label={currentTab.label}>
        {renderActiveSection(activeTab, props.workspaceId)}
      </div>
    </section>
  );
}
