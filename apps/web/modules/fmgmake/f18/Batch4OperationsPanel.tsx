"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";

export type Batch4Tab = "sdk-grants" | "storage-partition" | "e2ee-vault" | "onboarding" | "billing";

export interface Batch4ModuleStatus {
  readonly featureId: string;
  readonly tab: Batch4Tab;
  readonly title: string;
  readonly endpoint: string;
  readonly summary: string;
  readonly healthy: boolean;
}

export interface Batch4OperationsPanelProps {
  readonly tenantId: string;
  readonly workspaceId?: string;
  readonly modules: readonly Batch4ModuleStatus[];
}

interface SdkGrantItem {
  readonly id: string;
  readonly grantName: string;
  readonly keyPrefix: string;
  readonly scopesJson: string;
  readonly sdkTarget: string;
  readonly contractVer: string;
  readonly revoked: boolean;
  readonly createdAt: string;
}

interface StoragePartitionItem {
  readonly id: string;
  readonly tableName: string;
  readonly partitionKey: string;
  readonly hashBucket: number;
  readonly rangeWindow: string;
  readonly objectStoreUri: string;
  readonly estimatedRows: number;
  readonly status: string;
  readonly updatedAt: string;
}

interface E2eeAuditItem {
  readonly id: string;
  readonly vaultItemKey: string;
  readonly actorId: string;
  readonly relation: string;
  readonly entryHmac: string;
  readonly action: string;
  readonly allowed: boolean;
  readonly createdAt: string;
}

interface OnboardingTemplate {
  readonly id: string;
  readonly title: string;
  readonly questionCount: number;
}

interface OnboardingItem {
  readonly id: string;
  readonly userId: string;
  readonly currentStep: string;
  readonly selectedTemplateId: string | null;
  readonly importSource: string | null;
  readonly importedItemsCount: number;
  readonly completed: boolean;
  readonly updatedAt: string;
}

interface BillingEntitlementItem {
  readonly id: string;
  readonly planTier: string;
  readonly billingWindow: string;
  readonly monthlyQuota: number;
  readonly usedUnits: number;
  readonly overageUnits: number;
  readonly stripeCustomerId: string | null;
  readonly status: string;
  readonly updatedAt: string;
}

interface ImportQuestionDraft {
  readonly id: string;
  readonly question: string;
  readonly type: "text" | "rating" | "choice" | "nps";
}

interface RequestOptions {
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly url: string;
  readonly workspaceId?: string;
  readonly body?: unknown;
}

type BadgeTone = "emerald" | "amber" | "rose" | "slate" | "blue";

const DEFAULT_ENDPOINTS: Readonly<Record<Batch4Tab, string>> = {
  "sdk-grants": "/api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks",
  "storage-partition": "/api/v2/fmgmake/postgres-object-store-partitioning-backup",
  "e2ee-vault": "/api/v2/fmgmake/r08-zero-knowledge-e2ee-sensitive-vault-mode",
  onboarding: "/api/v2/fmgmake/zero-friction-importer-interactive-templates",
  billing: "/api/v2/fmgmake/stripe-usage-metering-self-serve-billing",
};

const BADGE_CLASSES: Readonly<Record<BadgeTone, string>> = {
  emerald: "bg-emerald-50 text-emerald-700 border-emerald-200",
  amber: "bg-amber-50 text-amber-700 border-amber-200",
  rose: "bg-rose-50 text-rose-700 border-rose-200",
  slate: "bg-slate-100 text-slate-700 border-slate-200",
  blue: "bg-blue-50 text-blue-700 border-blue-200",
};

function currentYearMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function buildRequestHeaders(method: RequestOptions["method"], workspaceId?: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method === "POST" || method === "PATCH") {
    headers["Content-Type"] = "application/json";
  }
  if (method === "POST") {
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  if (workspaceId && workspaceId.trim().length > 0) {
    headers["x-workspace-org-id"] = workspaceId.trim();
  }
  return headers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readErrorMessage(payload: unknown, fallback: string): string {
  if (!isRecord(payload)) {
    return fallback;
  }
  if (typeof payload.message === "string" && payload.message.length > 0) {
    return payload.message;
  }
  if (typeof payload.error === "string" && payload.error.length > 0) {
    return payload.error;
  }
  return fallback;
}

async function executeRequest<T>(
  options: RequestOptions
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(options.url, {
      method: options.method,
      credentials: "include",
      headers: buildRequestHeaders(options.method, options.workspaceId),
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const payload: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      return { ok: false, error: readErrorMessage(payload, `Request failed (HTTP ${res.status})`) };
    }
    return { ok: true, data: payload as T };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network request failed" };
  }
}

function appendQuery(base: string, params: Record<string, string>): string {
  const search = new URLSearchParams(params);
  return `${base}?${search.toString()}`;
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString();
}

function formatScopes(scopesJson: string): string {
  try {
    const parsed: unknown = JSON.parse(scopesJson);
    if (Array.isArray(parsed)) {
      return parsed.filter((s): s is string => typeof s === "string").join(", ");
    }
  } catch {
    return scopesJson;
  }
  return scopesJson;
}

function matchesSearch(fields: readonly (string | null | undefined)[], query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  return fields.some((field) => (field ?? "").toLowerCase().includes(needle));
}

function getHealthLabel(healthy: boolean): string {
  return healthy ? "Healthy" : "Attention";
}

function getHealthTone(healthy: boolean): "emerald" | "rose" {
  return healthy ? "emerald" : "rose";
}

function getPartitionTone(status: string): "emerald" | "blue" | "slate" {
  if (status === "active") return "emerald";
  if (status === "restoring") return "blue";
  return "slate";
}

function StatusBadge({
  label,
  tone,
}: {
  readonly label: string;
  readonly tone: BadgeTone;
}): React.ReactElement {
  return (
    <span
      className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${BADGE_CLASSES[tone]}`}>
      {label}
    </span>
  );
}

function KpiCard({
  label,
  value,
  hint,
}: {
  readonly label: string;
  readonly value: string | number;
  readonly hint?: string;
}): React.ReactElement {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">{label}</p>
      <p className="mt-1 text-xl font-semibold text-slate-900">{value}</p>
      {hint ? <p className="mt-0.5 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

function NoticeBanner({
  error,
  statusMessage,
}: {
  readonly error: string | null;
  readonly statusMessage: string | null;
}): React.ReactElement | null {
  if (!error && !statusMessage) {
    return null;
  }
  return (
    <div className="space-y-2">
      {error ? (
        <p
          role="alert"
          className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {error}
        </p>
      ) : null}
      {statusMessage ? (
        <output className="block rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          {statusMessage}
        </output>
      ) : null}
    </div>
  );
}

function EmptyState({ message }: { readonly message: string }): React.ReactElement {
  return (
    <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-sm text-slate-600">
      {message}
    </div>
  );
}

function PanelHeader({
  mod,
  degraded,
  loading,
  onRefresh,
}: {
  readonly mod: Batch4ModuleStatus;
  readonly degraded: boolean;
  readonly loading: boolean;
  readonly onRefresh: () => void;
}): React.ReactElement {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-semibold text-slate-900">
            {mod.featureId} — {mod.title}
          </h2>
          <StatusBadge
            label={degraded ? "Degraded" : getHealthLabel(mod.healthy)}
            tone={degraded ? "amber" : getHealthTone(mod.healthy)}
          />
        </div>
        <p className="text-sm text-slate-600">{mod.summary}</p>
        <p className="font-mono text-xs text-slate-500">{mod.endpoint}</p>
      </div>
      <button
        type="button"
        onClick={onRefresh}
        disabled={loading}
        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60">
        {loading ? "Refreshing..." : "Refresh"}
      </button>
    </div>
  );
}

function SearchFilterBar({
  idPrefix,
  query,
  onQueryChange,
  filterValue,
  onFilterChange,
  filterLabel,
  filterOptions,
  placeholder,
}: {
  readonly idPrefix: string;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly filterValue: string;
  readonly onFilterChange: (value: string) => void;
  readonly filterLabel: string;
  readonly filterOptions: readonly { readonly value: string; readonly label: string }[];
  readonly placeholder: string;
}): React.ReactElement {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-[220px] flex-1">
        <label htmlFor={`${idPrefix}-search`} className="block text-xs font-medium text-slate-600">
          Search
        </label>
        <input
          id={`${idPrefix}-search`}
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={placeholder}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
        />
      </div>
      <div className="w-44">
        <label htmlFor={`${idPrefix}-filter`} className="block text-xs font-medium text-slate-600">
          {filterLabel}
        </label>
        <select
          id={`${idPrefix}-filter`}
          value={filterValue}
          onChange={(event) => onFilterChange(event.target.value)}
          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900">
          {filterOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

interface TabProps {
  readonly tenantId: string;
  readonly workspaceId?: string;
  readonly mod: Batch4ModuleStatus;
}

function SdkGrantsTab({ tenantId, workspaceId, mod }: TabProps): React.ReactElement {
  const endpoint = mod.endpoint || DEFAULT_ENDPOINTS["sdk-grants"];
  const [records, setRecords] = useState<readonly SdkGrantItem[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [issuedKey, setIssuedKey] = useState<string | null>(null);

  const [grantName, setGrantName] = useState("");
  const [scopesText, setScopesText] = useState("surveys:read,responses:write");
  const [sdkTarget, setSdkTarget] = useState<"typescript" | "python" | "go">("typescript");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const loadGrants = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await executeRequest<{ data?: { degraded?: boolean; records?: SdkGrantItem[] } }>({
      method: "GET",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setDegraded(Boolean(result.data.data?.degraded));
      setRecords(result.data.data?.records ?? []);
    }
    setLoading(false);
  }, [endpoint, tenantId, workspaceId]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadGrants();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [loadGrants]);

  const handleIssueGrant = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const scopes = scopesText
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (grantName.trim().length === 0 || scopes.length === 0) {
      setError("Grant name and at least one scope are required.");
      return;
    }
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    const result = await executeRequest<{ data?: { oneTimePlaintextKey?: string } }>({
      method: "POST",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
      body: { grantName: grantName.trim(), scopes, sdkTarget, contractVer: "v1.0.0" },
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setIssuedKey(result.data.data?.oneTimePlaintextKey ?? null);
      setGrantName("");
      setStatusMessage("API key grant issued for frozen contract v1.0.0.");
      await loadGrants();
    }
    setLoading(false);
  };

  const handleRevoke = async (grantId: string): Promise<void> => {
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    const result = await executeRequest({
      method: "PATCH",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
      body: { grantId, revoked: true },
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setStatusMessage("Grant revoked.");
      await loadGrants();
    }
    setLoading(false);
  };

  const handleDelete = async (grantId: string): Promise<void> => {
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    const result = await executeRequest({
      method: "DELETE",
      url: appendQuery(endpoint, { tenantId, id: grantId }),
      workspaceId,
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setStatusMessage("Grant deleted.");
      await loadGrants();
    }
    setLoading(false);
  };

  const filtered = useMemo(
    () =>
      records.filter((item) => {
        const matchesFilter =
          statusFilter === "all" || (statusFilter === "revoked" ? item.revoked : !item.revoked);
        return matchesFilter && matchesSearch([item.grantName, item.keyPrefix, item.sdkTarget], search);
      }),
    [records, search, statusFilter]
  );

  const activeCount = records.filter((r) => !r.revoked).length;
  const revokedCount = records.length - activeCount;

  return (
    <div className="space-y-5">
      <PanelHeader mod={mod} degraded={degraded} loading={loading} onRefresh={() => void loadGrants()} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Total Grants" value={records.length} />
        <KpiCard label="Active" value={activeCount} />
        <KpiCard label="Revoked" value={revokedCount} />
        <KpiCard label="Contract" value="v1.0.0" hint="OpenAPI 3.1 / gRPC" />
      </div>

      <NoticeBanner error={error} statusMessage={statusMessage} />

      {issuedKey ? (
        <div className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">One-time SDK key (copy now — shown once):</p>
            <button
              type="button"
              onClick={() => setIssuedKey(null)}
              className="rounded border border-blue-300 bg-white px-2 py-0.5 text-xs text-blue-800">
              Dismiss
            </button>
          </div>
          <p className="mt-1 font-mono text-xs break-all">{issuedKey}</p>
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleIssueGrant(e)}
        className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-4">
        <div className="sm:col-span-1">
          <label htmlFor="f16-grant-name" className="block text-xs font-medium text-slate-700">
            Grant Name
          </label>
          <input
            id="f16-grant-name"
            type="text"
            required
            maxLength={120}
            value={grantName}
            onChange={(e) => setGrantName(e.target.value)}
            placeholder="ci-readonly-client"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="f16-scopes" className="block text-xs font-medium text-slate-700">
            Scopes (comma-separated)
          </label>
          <input
            id="f16-scopes"
            type="text"
            required
            value={scopesText}
            onChange={(e) => setScopesText(e.target.value)}
            placeholder="surveys:read,responses:write"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div className="sm:col-span-1">
          <label htmlFor="f16-sdk-target" className="block text-xs font-medium text-slate-700">
            SDK Target
          </label>
          <select
            id="f16-sdk-target"
            value={sdkTarget}
            onChange={(e) => setSdkTarget(e.target.value as "typescript" | "python" | "go")}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm">
            <option value="typescript">TypeScript</option>
            <option value="python">Python</option>
            <option value="go">Go</option>
          </select>
        </div>
        <div className="flex items-center justify-end sm:col-span-4">
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60">
            Issue SDK Grant
          </button>
        </div>
      </form>

      <SearchFilterBar
        idPrefix="f16"
        query={search}
        onQueryChange={setSearch}
        filterValue={statusFilter}
        onFilterChange={setStatusFilter}
        filterLabel="Status"
        filterOptions={[
          { value: "all", label: "All grants" },
          { value: "active", label: "Active" },
          { value: "revoked", label: "Revoked" },
        ]}
        placeholder="Filter by name, prefix, or SDK target..."
      />

      {filtered.length === 0 ? (
        <EmptyState
          message={loading ? "Loading SDK grants..." : "No API key grants match your current filter."}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 uppercase">
              <tr>
                <th className="px-3 py-2">Grant</th>
                <th className="px-3 py-2">Prefix</th>
                <th className="px-3 py-2">Target</th>
                <th className="px-3 py-2">Scopes</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {filtered.map((grant) => (
                <tr key={grant.id}>
                  <td className="px-3 py-2 font-medium text-slate-900">{grant.grantName}</td>
                  <td className="px-3 py-2 font-mono text-xs text-slate-600">{grant.keyPrefix}</td>
                  <td className="px-3 py-2 text-slate-700">{grant.sdkTarget}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{formatScopes(grant.scopesJson)}</td>
                  <td className="px-3 py-2">
                    <StatusBadge
                      label={grant.revoked ? "Revoked" : "Active"}
                      tone={grant.revoked ? "rose" : "emerald"}
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="inline-flex gap-2">
                      {!grant.revoked ? (
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => void handleRevoke(grant.id)}
                          className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100">
                          Revoke
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => void handleDelete(grant.id)}
                        className="rounded border border-rose-300 bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100">
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function StoragePartitionsTab({ tenantId, workspaceId, mod }: TabProps): React.ReactElement {
  const endpoint = mod.endpoint || DEFAULT_ENDPOINTS["storage-partition"];
  const [records, setRecords] = useState<readonly StoragePartitionItem[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [tableName, setTableName] = useState("survey_responses");
  const [rangeWindow, setRangeWindow] = useState(currentYearMonth);
  const [bucketCount, setBucketCount] = useState("16");
  const [objectStorePrefix, setObjectStorePrefix] = useState("s3://fmgmake-backups");
  const [estimatedRows, setEstimatedRows] = useState("0");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const loadPartitions = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await executeRequest<{ data?: { degraded?: boolean; records?: StoragePartitionItem[] } }>({
      method: "GET",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setDegraded(Boolean(result.data.data?.degraded));
      setRecords(result.data.data?.records ?? []);
    }
    setLoading(false);
  }, [endpoint, tenantId, workspaceId]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadPartitions();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [loadPartitions]);

  const handlePlan = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const parsedBuckets = Number.parseInt(bucketCount, 10);
    const parsedRows = Number.parseInt(estimatedRows, 10);
    if (!/^\d{4}-\d{2}$/.test(rangeWindow)) {
      setError("Range window must use YYYY-MM format.");
      return;
    }
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    const result = await executeRequest({
      method: "POST",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
      body: {
        tableName: tableName.trim(),
        rangeWindow,
        bucketCount: Number.isNaN(parsedBuckets) ? 16 : parsedBuckets,
        objectStorePrefix: objectStorePrefix.trim(),
        estimatedRows: Number.isNaN(parsedRows) ? 0 : parsedRows,
      },
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setStatusMessage("Storage partition planned and registered.");
      await loadPartitions();
    }
    setLoading(false);
  };

  const handleStatusChange = async (
    partitionId: string,
    status: "active" | "archived" | "restoring"
  ): Promise<void> => {
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    const result = await executeRequest({
      method: "PATCH",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
      body: { partitionId, status },
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setStatusMessage(`Partition status updated to ${status}.`);
      await loadPartitions();
    }
    setLoading(false);
  };

  const handleDelete = async (partitionId: string): Promise<void> => {
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    const result = await executeRequest({
      method: "DELETE",
      url: appendQuery(endpoint, { tenantId, id: partitionId }),
      workspaceId,
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setStatusMessage("Partition deleted.");
      await loadPartitions();
    }
    setLoading(false);
  };

  const filtered = useMemo(
    () =>
      records.filter((item) => {
        const matchesFilter = statusFilter === "all" || item.status === statusFilter;
        return (
          matchesFilter && matchesSearch([item.tableName, item.partitionKey, item.objectStoreUri], search)
        );
      }),
    [records, search, statusFilter]
  );

  const totalRows = records.reduce((sum, item) => sum + item.estimatedRows, 0);
  const activeCount = records.filter((item) => item.status === "active").length;
  const archivedCount = records.filter((item) => item.status === "archived").length;

  return (
    <div className="space-y-5">
      <PanelHeader mod={mod} degraded={degraded} loading={loading} onRefresh={() => void loadPartitions()} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Total Partitions" value={records.length} />
        <KpiCard label="Active" value={activeCount} />
        <KpiCard label="Archived" value={archivedCount} />
        <KpiCard label="Estimated Rows" value={totalRows.toLocaleString()} />
      </div>

      <NoticeBanner error={error} statusMessage={statusMessage} />

      <form
        onSubmit={(e) => void handlePlan(e)}
        className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3">
        <div>
          <label htmlFor="f17-table" className="block text-xs font-medium text-slate-700">
            Table Name
          </label>
          <input
            id="f17-table"
            type="text"
            required
            maxLength={120}
            value={tableName}
            onChange={(e) => setTableName(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f17-window" className="block text-xs font-medium text-slate-700">
            Range Window (YYYY-MM)
          </label>
          <input
            id="f17-window"
            type="text"
            required
            pattern="\d{4}-\d{2}"
            value={rangeWindow}
            onChange={(e) => setRangeWindow(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f17-buckets" className="block text-xs font-medium text-slate-700">
            Hash Buckets (1–256)
          </label>
          <input
            id="f17-buckets"
            type="number"
            min={1}
            max={256}
            value={bucketCount}
            onChange={(e) => setBucketCount(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="f17-prefix" className="block text-xs font-medium text-slate-700">
            Object Store Prefix
          </label>
          <input
            id="f17-prefix"
            type="text"
            required
            minLength={5}
            maxLength={240}
            value={objectStorePrefix}
            onChange={(e) => setObjectStorePrefix(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f17-rows" className="block text-xs font-medium text-slate-700">
            Estimated Rows
          </label>
          <input
            id="f17-rows"
            type="number"
            min={0}
            max={500000000}
            value={estimatedRows}
            onChange={(e) => setEstimatedRows(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div className="flex justify-end sm:col-span-3">
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60">
            Plan &amp; Register Partition
          </button>
        </div>
      </form>

      <SearchFilterBar
        idPrefix="f17"
        query={search}
        onQueryChange={setSearch}
        filterValue={statusFilter}
        onFilterChange={setStatusFilter}
        filterLabel="Status"
        filterOptions={[
          { value: "all", label: "All statuses" },
          { value: "active", label: "Active" },
          { value: "archived", label: "Archived" },
          { value: "restoring", label: "Restoring" },
        ]}
        placeholder="Filter by table, partition key, or URI..."
      />

      {filtered.length === 0 ? (
        <EmptyState
          message={loading ? "Loading partitions..." : "No storage partitions match your current filter."}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 uppercase">
              <tr>
                <th className="px-3 py-2">Partition Key</th>
                <th className="px-3 py-2">Table</th>
                <th className="px-3 py-2">Window</th>
                <th className="px-3 py-2">Rows</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {filtered.map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2 font-mono text-xs text-slate-900">{item.partitionKey}</td>
                  <td className="px-3 py-2 text-slate-800">{item.tableName}</td>
                  <td className="px-3 py-2 text-slate-600">{item.rangeWindow}</td>
                  <td className="px-3 py-2 text-slate-700">{item.estimatedRows.toLocaleString()}</td>
                  <td className="px-3 py-2">
                    <StatusBadge label={item.status} tone={getPartitionTone(item.status)} />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="inline-flex flex-wrap justify-end gap-1.5">
                      <select
                        aria-label={`Change status for ${item.partitionKey}`}
                        value={item.status}
                        disabled={loading}
                        onChange={(e) =>
                          void handleStatusChange(
                            item.id,
                            e.target.value as "active" | "archived" | "restoring"
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs">
                        <option value="active">active</option>
                        <option value="archived">archived</option>
                        <option value="restoring">restoring</option>
                      </select>
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => void handleDelete(item.id)}
                        className="rounded border border-rose-300 bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100">
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function E2eeVaultTab({ tenantId, workspaceId, mod }: TabProps): React.ReactElement {
  const endpoint = mod.endpoint || DEFAULT_ENDPOINTS["e2ee-vault"];
  const [entries, setEntries] = useState<readonly E2eeAuditItem[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [unsealedPlaintext, setUnsealedPlaintext] = useState<string | null>(null);

  const [action, setAction] = useState<"seal" | "unseal">("seal");
  const [vaultItemKey, setVaultItemKey] = useState("");
  const [relation, setRelation] = useState<"owner" | "decryptor" | "auditor">("owner");
  const [sensitivePayload, setSensitivePayload] = useState("");
  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState("all");

  const loadLedger = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await executeRequest<{ data?: { degraded?: boolean; entries?: E2eeAuditItem[] } }>({
      method: "GET",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setDegraded(Boolean(result.data.data?.degraded));
      setEntries(result.data.data?.entries ?? []);
    }
    setLoading(false);
  }, [endpoint, tenantId, workspaceId]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadLedger();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [loadLedger]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (vaultItemKey.trim().length === 0) {
      setError("Vault item key is required.");
      return;
    }
    if (action === "seal" && sensitivePayload.length === 0) {
      setError("Sensitive secret value is required when sealing.");
      return;
    }
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    setUnsealedPlaintext(null);

    const body =
      action === "seal"
        ? { action: "seal", vaultItemKey: vaultItemKey.trim(), relation, sensitivePayload }
        : { action: "unseal", vaultItemKey: vaultItemKey.trim(), relation };

    const result = await executeRequest<{ data?: { plaintext?: string } }>({
      method: "POST",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
      body,
    });
    if (!result.ok) {
      setError(result.error);
    } else if (action === "seal") {
      setSensitivePayload("");
      setStatusMessage("Secret sealed and appended to the HMAC audit ledger.");
      await loadLedger();
    } else {
      setUnsealedPlaintext(result.data.data?.plaintext ?? "");
      setStatusMessage("Secret unsealed and audit event recorded.");
      await loadLedger();
    }
    setLoading(false);
  };

  const filtered = useMemo(
    () =>
      entries.filter((entry) => {
        const matchesFilter = actionFilter === "all" || entry.action === actionFilter;
        return matchesFilter && matchesSearch([entry.vaultItemKey, entry.actorId, entry.relation], search);
      }),
    [entries, search, actionFilter]
  );

  const sealCount = entries.filter((e) => e.action === "seal").length;
  const unsealCount = entries.filter((e) => e.action === "unseal").length;
  const deniedCount = entries.filter((e) => !e.allowed).length;

  return (
    <div className="space-y-5">
      <PanelHeader mod={mod} degraded={degraded} loading={loading} onRefresh={() => void loadLedger()} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Ledger Entries" value={entries.length} />
        <KpiCard label="Seal Ops" value={sealCount} />
        <KpiCard label="Unseal Ops" value={unsealCount} />
        <KpiCard label="Denied" value={deniedCount} />
      </div>

      <NoticeBanner error={error} statusMessage={statusMessage} />

      {unsealedPlaintext !== null ? (
        <div className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
          <div className="flex items-center justify-between gap-2">
            <p className="font-medium">Decrypted vault value:</p>
            <button
              type="button"
              onClick={() => setUnsealedPlaintext(null)}
              className="rounded border border-blue-300 bg-white px-2 py-0.5 text-xs text-blue-800">
              Hide
            </button>
          </div>
          <p className="mt-1 font-mono text-xs break-all">{unsealedPlaintext}</p>
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3">
        <div>
          <label htmlFor="f18-action" className="block text-xs font-medium text-slate-700">
            Operation
          </label>
          <select
            id="f18-action"
            value={action}
            onChange={(e) => setAction(e.target.value as "seal" | "unseal")}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm">
            <option value="seal">Seal secret (encrypt)</option>
            <option value="unseal">Unseal secret (decrypt)</option>
          </select>
        </div>
        <div>
          <label htmlFor="f18-key" className="block text-xs font-medium text-slate-700">
            Vault Item Key
          </label>
          <input
            id="f18-key"
            type="text"
            required
            maxLength={128}
            value={vaultItemKey}
            onChange={(e) => setVaultItemKey(e.target.value)}
            placeholder="pii-ssn-batch-01"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f18-relation" className="block text-xs font-medium text-slate-700">
            ReBAC Relation
          </label>
          <select
            id="f18-relation"
            value={relation}
            onChange={(e) => setRelation(e.target.value as "owner" | "decryptor" | "auditor")}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm">
            <option value="owner">owner</option>
            <option value="decryptor">decryptor</option>
            <option value="auditor">auditor</option>
          </select>
        </div>
        {action === "seal" ? (
          <div className="sm:col-span-3">
            <label htmlFor="f18-secret" className="block text-xs font-medium text-slate-700">
              Sensitive Secret Value
            </label>
            <input
              id="f18-secret"
              type="password"
              required
              value={sensitivePayload}
              onChange={(e) => setSensitivePayload(e.target.value)}
              placeholder="Enter secret to encrypt with AES-256-GCM"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            />
          </div>
        ) : null}
        <div className="flex justify-end sm:col-span-3">
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60">
            {action === "seal" ? "Seal Secret" : "Unseal Secret"}
          </button>
        </div>
      </form>

      <SearchFilterBar
        idPrefix="f18"
        query={search}
        onQueryChange={setSearch}
        filterValue={actionFilter}
        onFilterChange={setActionFilter}
        filterLabel="Action"
        filterOptions={[
          { value: "all", label: "All operations" },
          { value: "seal", label: "Seal" },
          { value: "unseal", label: "Unseal" },
        ]}
        placeholder="Filter by vault item key, actor, or relation..."
      />

      {filtered.length === 0 ? (
        <EmptyState
          message={loading ? "Loading audit ledger..." : "No vault audit entries match your filter."}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 uppercase">
              <tr>
                <th className="px-3 py-2">Vault Key</th>
                <th className="px-3 py-2">Action</th>
                <th className="px-3 py-2">Relation</th>
                <th className="px-3 py-2">Actor</th>
                <th className="px-3 py-2">Decision</th>
                <th className="px-3 py-2">HMAC Chain</th>
                <th className="px-3 py-2">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {filtered.map((entry) => (
                <tr key={entry.id}>
                  <td className="px-3 py-2 font-mono text-xs text-slate-900">{entry.vaultItemKey}</td>
                  <td className="px-3 py-2 text-slate-700">{entry.action}</td>
                  <td className="px-3 py-2 text-slate-700">{entry.relation}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{entry.actorId}</td>
                  <td className="px-3 py-2">
                    <StatusBadge
                      label={entry.allowed ? "Allowed" : "Denied"}
                      tone={entry.allowed ? "emerald" : "rose"}
                    />
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-slate-500">
                    {entry.entryHmac.slice(0, 12)}…
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-500">{formatTimestamp(entry.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function OnboardingTab({ tenantId, workspaceId, mod }: TabProps): React.ReactElement {
  const endpoint = mod.endpoint || DEFAULT_ENDPOINTS.onboarding;
  const [records, setRecords] = useState<readonly OnboardingItem[]>([]);
  const [templates, setTemplates] = useState<readonly OnboardingTemplate[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [userId, setUserId] = useState("");
  const [targetStep, setTargetStep] = useState<
    "welcome" | "template_selected" | "source_imported" | "published"
  >("template_selected");
  const [selectedTemplateId, setSelectedTemplateId] = useState("tpl-nps-pulse");
  const [importSource, setImportSource] = useState<"typeform" | "google_forms" | "csv_json">("csv_json");
  const [draftQuestion, setDraftQuestion] = useState("");
  const [draftType, setDraftType] = useState<"text" | "rating" | "choice" | "nps">("text");
  const [importItems, setImportItems] = useState<readonly ImportQuestionDraft[]>([]);
  const [search, setSearch] = useState("");
  const [completionFilter, setCompletionFilter] = useState("all");

  const loadProgress = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await executeRequest<{
      data?: { degraded?: boolean; templates?: OnboardingTemplate[]; records?: OnboardingItem[] };
    }>({
      method: "GET",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setDegraded(Boolean(result.data.data?.degraded));
      setTemplates(result.data.data?.templates ?? []);
      setRecords(result.data.data?.records ?? []);
    }
    setLoading(false);
  }, [endpoint, tenantId, workspaceId]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadProgress();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [loadProgress]);

  const handleAddQuestion = (): void => {
    const trimmed = draftQuestion.trim();
    if (trimmed.length === 0) {
      return;
    }
    setImportItems((prev) => [...prev, { id: crypto.randomUUID(), question: trimmed, type: draftType }]);
    setDraftQuestion("");
  };

  const handleRemoveImportItem = (id: string): void => {
    setImportItems((prev) => prev.filter((q) => q.id !== id));
  };

  const handleAdvance = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (userId.trim().length === 0) {
      setError("User ID is required.");
      return;
    }
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    const result = await executeRequest({
      method: "POST",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
      body: {
        userId: userId.trim(),
        targetStep,
        selectedTemplateId: selectedTemplateId.trim() || undefined,
        importSource,
        importItems:
          importItems.length > 0
            ? importItems.map((item) => ({ question: item.question, type: item.type }))
            : undefined,
      },
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setStatusMessage(`Onboarding advanced to ${targetStep}.`);
      setImportItems([]);
      await loadProgress();
    }
    setLoading(false);
  };

  const handleReset = async (targetUserId: string): Promise<void> => {
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    const result = await executeRequest({
      method: "DELETE",
      url: appendQuery(endpoint, { tenantId, userId: targetUserId }),
      workspaceId,
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setStatusMessage(`Reset onboarding progress for ${targetUserId}.`);
      await loadProgress();
    }
    setLoading(false);
  };

  const filtered = useMemo(
    () =>
      records.filter((item) => {
        const matchesFilter =
          completionFilter === "all" || (completionFilter === "completed" ? item.completed : !item.completed);
        return (
          matchesFilter && matchesSearch([item.userId, item.currentStep, item.selectedTemplateId], search)
        );
      }),
    [records, search, completionFilter]
  );

  const completedCount = records.filter((r) => r.completed).length;
  const importedTotal = records.reduce((sum, r) => sum + r.importedItemsCount, 0);

  return (
    <div className="space-y-5">
      <PanelHeader mod={mod} degraded={degraded} loading={loading} onRefresh={() => void loadProgress()} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Tracked Users" value={records.length} />
        <KpiCard label="Completed" value={completedCount} />
        <KpiCard label="In Progress" value={records.length - completedCount} />
        <KpiCard label="Imported Items" value={importedTotal} />
      </div>

      <NoticeBanner error={error} statusMessage={statusMessage} />

      {templates.length > 0 ? (
        <div className="grid gap-2 sm:grid-cols-3">
          {templates.map((tpl) => {
            const selected = selectedTemplateId === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => setSelectedTemplateId(tpl.id)}
                className={`rounded-lg border p-3 text-left text-sm transition ${
                  selected
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-900 hover:bg-slate-50"
                }`}>
                <p className="font-medium">{tpl.title}</p>
                <p className={`mt-0.5 text-xs ${selected ? "text-slate-200" : "text-slate-500"}`}>
                  {tpl.questionCount} questions · {tpl.id}
                </p>
              </button>
            );
          })}
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleAdvance(e)}
        className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <label htmlFor="f19-user" className="block text-xs font-medium text-slate-700">
              User ID
            </label>
            <input
              id="f19-user"
              type="text"
              required
              maxLength={128}
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              placeholder="usr_onboarding_01"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label htmlFor="f19-step" className="block text-xs font-medium text-slate-700">
              Target Step
            </label>
            <select
              id="f19-step"
              value={targetStep}
              onChange={(e) =>
                setTargetStep(
                  e.target.value as "welcome" | "template_selected" | "source_imported" | "published"
                )
              }
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm">
              <option value="welcome">welcome</option>
              <option value="template_selected">template_selected</option>
              <option value="source_imported">source_imported</option>
              <option value="published">published</option>
            </select>
          </div>
          <div>
            <label htmlFor="f19-template" className="block text-xs font-medium text-slate-700">
              Template ID
            </label>
            <input
              id="f19-template"
              type="text"
              value={selectedTemplateId}
              onChange={(e) => setSelectedTemplateId(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label htmlFor="f19-source" className="block text-xs font-medium text-slate-700">
              Import Source
            </label>
            <select
              id="f19-source"
              value={importSource}
              onChange={(e) => setImportSource(e.target.value as "typeform" | "google_forms" | "csv_json")}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm">
              <option value="typeform">Typeform</option>
              <option value="google_forms">Google Forms</option>
              <option value="csv_json">CSV / JSON</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-2 border-t border-slate-200 pt-3">
          <div className="min-w-[200px] flex-1">
            <label htmlFor="f19-question" className="block text-xs font-medium text-slate-700">
              Import Question (optional)
            </label>
            <input
              id="f19-question"
              type="text"
              value={draftQuestion}
              onChange={(e) => setDraftQuestion(e.target.value)}
              placeholder="How likely are you to recommend us?"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            />
          </div>
          <div className="w-32">
            <label htmlFor="f19-qtype" className="block text-xs font-medium text-slate-700">
              Type
            </label>
            <select
              id="f19-qtype"
              value={draftType}
              onChange={(e) => setDraftType(e.target.value as "text" | "rating" | "choice" | "nps")}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm">
              <option value="text">text</option>
              <option value="rating">rating</option>
              <option value="choice">choice</option>
              <option value="nps">nps</option>
            </select>
          </div>
          <button
            type="button"
            onClick={handleAddQuestion}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-100">
            Add Question
          </button>
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60">
            Advance Onboarding
          </button>
        </div>

        {importItems.length > 0 ? (
          <ul className="space-y-1 text-xs text-slate-700">
            {importItems.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between rounded border border-slate-200 bg-white px-2.5 py-1">
                <span>
                  <span className="font-medium">{item.type}:</span> {item.question}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemoveImportItem(item.id)}
                  className="text-rose-600 hover:underline">
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </form>

      <SearchFilterBar
        idPrefix="f19"
        query={search}
        onQueryChange={setSearch}
        filterValue={completionFilter}
        onFilterChange={setCompletionFilter}
        filterLabel="Completion"
        filterOptions={[
          { value: "all", label: "All users" },
          { value: "completed", label: "Completed" },
          { value: "in_progress", label: "In progress" },
        ]}
        placeholder="Filter by user ID, step, or template..."
      />

      {filtered.length === 0 ? (
        <EmptyState
          message={loading ? "Loading onboarding progress..." : "No onboarding records match your filter."}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 uppercase">
              <tr>
                <th className="px-3 py-2">User ID</th>
                <th className="px-3 py-2">Step</th>
                <th className="px-3 py-2">Template</th>
                <th className="px-3 py-2">Imported</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {filtered.map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2 font-mono text-xs text-slate-900">{item.userId}</td>
                  <td className="px-3 py-2 text-slate-700">{item.currentStep}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{item.selectedTemplateId ?? "—"}</td>
                  <td className="px-3 py-2 text-slate-700">{item.importedItemsCount}</td>
                  <td className="px-3 py-2">
                    <StatusBadge
                      label={item.completed ? "Completed" : "In Progress"}
                      tone={item.completed ? "emerald" : "blue"}
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void handleReset(item.userId)}
                      className="rounded border border-rose-300 bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100">
                      Reset
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function BillingMeteringTab({ tenantId, workspaceId, mod }: TabProps): React.ReactElement {
  const endpoint = mod.endpoint || DEFAULT_ENDPOINTS.billing;
  const [records, setRecords] = useState<readonly BillingEntitlementItem[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [billingWindow, setBillingWindow] = useState(currentYearMonth);
  const [planTier, setPlanTier] = useState<"free" | "pro" | "team" | "enterprise">("free");
  const [unitsDelta, setUnitsDelta] = useState("100");
  const [stripeCustomerId, setStripeCustomerId] = useState("");
  const [stripeWebhookSignature, setStripeWebhookSignature] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const loadEntitlements = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await executeRequest<{
      data?: { degraded?: boolean; records?: BillingEntitlementItem[] };
    }>({
      method: "GET",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setDegraded(Boolean(result.data.data?.degraded));
      setRecords(result.data.data?.records ?? []);
    }
    setLoading(false);
  }, [endpoint, tenantId, workspaceId]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadEntitlements();
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [loadEntitlements]);

  const handleRecordUsage = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const delta = Number.parseInt(unitsDelta, 10);
    if (!/^\d{4}-\d{2}$/.test(billingWindow) || Number.isNaN(delta) || delta < 1) {
      setError("Valid YYYY-MM billing window and positive integer units are required.");
      return;
    }
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    const result = await executeRequest({
      method: "POST",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
      body: {
        billingWindow,
        planTier,
        unitsDelta: delta,
        stripeCustomerId: stripeCustomerId.trim() || undefined,
        stripeWebhookSignature: stripeWebhookSignature.trim() || undefined,
      },
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setStatusMessage(`Recorded ${delta.toLocaleString()} metered units for ${billingWindow}.`);
      setStripeWebhookSignature("");
      await loadEntitlements();
    }
    setLoading(false);
  };

  const handleChangePlan = async (
    targetWindow: string,
    nextTier: "free" | "pro" | "team" | "enterprise"
  ): Promise<void> => {
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    const result = await executeRequest({
      method: "PATCH",
      url: appendQuery(endpoint, { tenantId }),
      workspaceId,
      body: { billingWindow: targetWindow, planTier: nextTier },
    });
    if (!result.ok) {
      setError(result.error);
    } else {
      setStatusMessage(`Updated ${targetWindow} plan to ${nextTier}.`);
      await loadEntitlements();
    }
    setLoading(false);
  };

  const filtered = useMemo(
    () =>
      records.filter((item) => {
        const matchesFilter = statusFilter === "all" || item.status === statusFilter;
        return (
          matchesFilter && matchesSearch([item.billingWindow, item.planTier, item.stripeCustomerId], search)
        );
      }),
    [records, search, statusFilter]
  );

  const totalUsed = records.reduce((sum, r) => sum + r.usedUnits, 0);
  const totalOverage = records.reduce((sum, r) => sum + r.overageUnits, 0);

  return (
    <div className="space-y-5">
      <PanelHeader
        mod={mod}
        degraded={degraded}
        loading={loading}
        onRefresh={() => void loadEntitlements()}
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Billing Windows" value={records.length} />
        <KpiCard label="Used Units" value={totalUsed.toLocaleString()} />
        <KpiCard label="Overage Units" value={totalOverage.toLocaleString()} />
        <KpiCard label="Overage Windows" value={records.filter((r) => r.status === "overage").length} />
      </div>

      <NoticeBanner error={error} statusMessage={statusMessage} />

      <form
        onSubmit={(e) => void handleRecordUsage(e)}
        className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3">
        <div>
          <label htmlFor="f20-window" className="block text-xs font-medium text-slate-700">
            Billing Window (YYYY-MM)
          </label>
          <input
            id="f20-window"
            type="text"
            required
            pattern="\d{4}-\d{2}"
            value={billingWindow}
            onChange={(e) => setBillingWindow(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f20-tier" className="block text-xs font-medium text-slate-700">
            Plan Tier
          </label>
          <select
            id="f20-tier"
            value={planTier}
            onChange={(e) => setPlanTier(e.target.value as "free" | "pro" | "team" | "enterprise")}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm">
            <option value="free">free (1,000)</option>
            <option value="pro">pro (25,000)</option>
            <option value="team">team (100,000)</option>
            <option value="enterprise">enterprise (1,000,000)</option>
          </select>
        </div>
        <div>
          <label htmlFor="f20-units" className="block text-xs font-medium text-slate-700">
            Units Delta
          </label>
          <input
            id="f20-units"
            type="number"
            min={1}
            max={10000000}
            required
            value={unitsDelta}
            onChange={(e) => setUnitsDelta(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="f20-customer" className="block text-xs font-medium text-slate-700">
            Stripe Customer ID (optional)
          </label>
          <input
            id="f20-customer"
            type="text"
            value={stripeCustomerId}
            onChange={(e) => setStripeCustomerId(e.target.value)}
            placeholder="cus_..."
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="f20-sig" className="block text-xs font-medium text-slate-700">
            Stripe Webhook Signature (optional)
          </label>
          <input
            id="f20-sig"
            type="text"
            value={stripeWebhookSignature}
            onChange={(e) => setStripeWebhookSignature(e.target.value)}
            placeholder="HMAC signature (min 16 chars)"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div className="flex justify-end sm:col-span-3">
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60">
            Record Metered Usage
          </button>
        </div>
      </form>

      <SearchFilterBar
        idPrefix="f20"
        query={search}
        onQueryChange={setSearch}
        filterValue={statusFilter}
        onFilterChange={setStatusFilter}
        filterLabel="Status"
        filterOptions={[
          { value: "all", label: "All windows" },
          { value: "active", label: "Active" },
          { value: "overage", label: "Overage" },
        ]}
        placeholder="Filter by window, plan tier, or Stripe customer..."
      />

      {filtered.length === 0 ? (
        <EmptyState
          message={loading ? "Loading billing entitlements..." : "No billing entitlements match your filter."}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 uppercase">
              <tr>
                <th className="px-3 py-2">Window</th>
                <th className="px-3 py-2">Plan</th>
                <th className="px-3 py-2">Usage / Quota</th>
                <th className="px-3 py-2">Overage</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Change Plan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {filtered.map((item) => {
                const ratio =
                  item.monthlyQuota > 0
                    ? Math.min(100, Math.round((item.usedUnits / item.monthlyQuota) * 100))
                    : 0;
                return (
                  <tr key={item.id}>
                    <td className="px-3 py-2 font-mono text-xs text-slate-900">{item.billingWindow}</td>
                    <td className="px-3 py-2 font-medium text-slate-800">{item.planTier}</td>
                    <td className="px-3 py-2">
                      <div className="text-xs text-slate-700">
                        {item.usedUnits.toLocaleString()} / {item.monthlyQuota.toLocaleString()} ({ratio}%)
                      </div>
                      <div className="mt-1 h-1.5 w-32 overflow-hidden rounded-full bg-slate-200">
                        <div
                          className={`h-full ${item.status === "overage" ? "bg-rose-500" : "bg-emerald-500"}`}
                          style={{ width: `${ratio}%` }}
                        />
                      </div>
                    </td>
                    <td className="px-3 py-2 text-slate-700">{item.overageUnits.toLocaleString()}</td>
                    <td className="px-3 py-2">
                      <StatusBadge
                        label={item.status}
                        tone={item.status === "overage" ? "rose" : "emerald"}
                      />
                    </td>
                    <td className="px-3 py-2 text-right">
                      <select
                        aria-label={`Change plan for ${item.billingWindow}`}
                        value={item.planTier}
                        disabled={loading}
                        onChange={(e) =>
                          void handleChangePlan(
                            item.billingWindow,
                            e.target.value as "free" | "pro" | "team" | "enterprise"
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs">
                        <option value="free">free</option>
                        <option value="pro">pro</option>
                        <option value="team">team</option>
                        <option value="enterprise">enterprise</option>
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function renderActiveTab(tab: Batch4Tab, props: TabProps): React.ReactElement {
  switch (tab) {
    case "sdk-grants":
      return <SdkGrantsTab {...props} />;
    case "storage-partition":
      return <StoragePartitionsTab {...props} />;
    case "e2ee-vault":
      return <E2eeVaultTab {...props} />;
    case "onboarding":
      return <OnboardingTab {...props} />;
    case "billing":
      return <BillingMeteringTab {...props} />;
  }
}

export function Batch4OperationsPanel({
  tenantId,
  workspaceId,
  modules,
}: Batch4OperationsPanelProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<Batch4Tab>(modules[0]?.tab ?? "sdk-grants");
  const activeModule = modules.find((m) => m.tab === activeTab) ?? modules[0];

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6" aria-label="FmgMake Batch 4 Operations">
      <header className="space-y-1 border-b border-slate-200 pb-4">
        <h1 className="text-2xl font-semibold text-slate-900">
          FmgMake Batch 4 Operations Console (R22-F16 – R22-F20)
        </h1>
        <p className="text-sm text-slate-600">
          Tenant: <span className="font-mono text-xs text-slate-800">{tenantId}</span>
          {workspaceId ? (
            <>
              {" "}
              · Workspace: <span className="font-mono text-xs text-slate-800">{workspaceId}</span>
            </>
          ) : null}
        </p>
      </header>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Batch 4 feature tabs">
        {modules.map((mod) => {
          const selected = mod.tab === activeTab;
          return (
            <button
              key={mod.featureId}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActiveTab(mod.tab)}
              className={`rounded-md border px-3 py-1.5 text-sm font-medium transition ${
                selected
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
              }`}>
              {mod.featureId}: {mod.title}
            </button>
          );
        })}
      </div>

      {activeModule ? (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm" role="tabpanel">
          {renderActiveTab(activeModule.tab, { tenantId, workspaceId, mod: activeModule })}
        </div>
      ) : (
        <EmptyState message="No Batch 4 modules are configured for this workspace." />
      )}
    </section>
  );
}
