"use client";

import { useCallback, useEffect, useState } from "react";

type TabId = "f76" | "f77" | "f78" | "f79" | "f80";

interface FeatureTab {
  readonly id: TabId;
  readonly code: string;
  readonly label: string;
  readonly endpoint: string;
}

const TABS: readonly FeatureTab[] = [
  {
    id: "f76",
    code: "R22-F76",
    label: "Survey Fatigue",
    endpoint: "/api/v2/fmgmake/predictive-survey-fatigue-send-window",
  },
  {
    id: "f77",
    code: "R22-F77",
    label: "Mobile SDKs",
    endpoint: "/api/v2/fmgmake/native-mobile-in-app-sdks-swift-kotlin",
  },
  {
    id: "f78",
    code: "R22-F78",
    label: "Unified XM Spine",
    endpoint: "/api/v2/fmgmake/p1-p6-p7-unified-xm-rebac-blueprint",
  },
  {
    id: "f79",
    code: "R22-F79",
    label: "Open-Weight AI",
    endpoint: "/api/v2/fmgmake/open-weight-ai-model-research",
  },
  {
    id: "f80",
    code: "R22-F80",
    label: "Autonomous NL",
    endpoint: "/api/v2/fmgmake/autonomous-natural-language-ai-execution",
  },
];

interface ApiRecord {
  readonly id: string;
  readonly degraded?: boolean;
  readonly status?: string;
  readonly [key: string]: unknown;
}

function summarizeRecord(tabId: TabId, rec: ApiRecord): { title: string; metric: string; status: string } {
  if (tabId === "f76") {
    return {
      title: String(rec.respondentKey ?? rec.id),
      metric: `Fatigue ${Number(rec.fatigueScore ?? 0).toFixed(2)} | Cooldown ${String(rec.cooldownHours ?? 0)}h | Send ${String(rec.optimalSendHourUtc ?? 14)}:00 UTC`,
      status: rec.eligibleToSend ? "Eligible" : String(rec.decisionReason ?? "Blocked"),
    };
  }
  if (tabId === "f77") {
    return {
      title: `${String(rec.releaseKey ?? rec.id)} (${String(rec.platform ?? "")} v${String(rec.sdkVersion ?? "")})`,
      metric: `${String(rec.bundleSizeKb ?? 0)} KB | Crash-free ${String(rec.crashFreeRate ?? 0)}%`,
      status: rec.budgetPassed ? "SLA Passed" : "Budget Exceeded",
    };
  }
  if (tabId === "f78") {
    return {
      title: `${String(rec.syncKey ?? rec.id)} (${String(rec.pillar ?? "")})`,
      metric: `${String(rec.eventType ?? "")} | ${String(rec.syncMode ?? "")}`,
      status: rec.degraded ? "Local Queue Fallback" : "Synced",
    };
  }
  if (tabId === "f79") {
    return {
      title: `${String(rec.modelId ?? rec.id)} (${String(rec.weightLicense ?? "")})`,
      metric: `Tier: ${String(rec.tier ?? "")} | $${String(rec.estCostPer100kUsd ?? 0)} / 100k`,
      status: rec.licenseAudited ? "Commercial Safe" : "Review",
    };
  }
  return {
    title: String(rec.runKey ?? rec.id),
    metric: String(rec.nlBrief ?? "").slice(0, 72),
    status: String(rec.status ?? "pending_hitl_approval"),
  };
}

export function Batch16OperationsPanel({ workspaceId }: { readonly workspaceId: string }) {
  const [activeTab, setActiveTab] = useState<FeatureTab>(TABS[0]);
  const [records, setRecords] = useState<readonly ApiRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const [f76Respondent, setF76Respondent] = useState("user-4821");
  const [f76Sent30d, setF76Sent30d] = useState(1);
  const [f76HoursAgo, setF76HoursAgo] = useState(200);
  const [f76OptedOut, setF76OptedOut] = useState(false);

  const [f77ReleaseKey, setF77ReleaseKey] = useState("ios-sdk-2-1-0");
  const [f77Platform, setF77Platform] = useState<"ios_swift" | "android_kotlin">("ios_swift");
  const [f77Version, setF77Version] = useState("2.1.0");
  const [f77SizeKb, setF77SizeKb] = useState(64);
  const [f77CrashFree, setF77CrashFree] = useState(99.98);

  const [f78SyncKey, setF78SyncKey] = useState("xm-spine-q4-01");
  const [f78Pillar, setF78Pillar] = useState<"P1_PRODUCT" | "P6_FINOPS" | "P7_CLINICAL">("P1_PRODUCT");
  const [f78EventType, setF78EventType] = useState("r22.response.completed");
  const [f78Hipaa, setF78Hipaa] = useState(true);
  const [f78PartnerUp, setF78PartnerUp] = useState(true);

  const [f79ProfileKey, setF79ProfileKey] = useState("voc-cluster-prod");
  const [f79Tier, setF79Tier] = useState<"budget_a40" | "balanced_l40s" | "enterprise_h100">("budget_a40");
  const [f79ModelId, setF79ModelId] = useState("Qwen3-Embedding-0.6B");

  const [f80RunKey, setF80RunKey] = useState("nl-q4-nps-study");
  const [f80Brief, setF80Brief] = useState(
    "Import our Qualtrics annual study, translate into 8 locales, and enforce Authzed ReBAC visibility."
  );

  const fetchList = useCallback(async (endpoint: string) => {
    setBusy(true);
    setErrorMessage("");
    try {
      const response = await fetch(`${endpoint}?limit=50`, { method: "GET", credentials: "include" });
      const data = (await response.json()) as { ok?: boolean; items?: ApiRecord[]; error?: string };
      if (!response.ok || !data.ok) {
        setErrorMessage(data.error ?? `HTTP ${response.status}`);
        setRecords([]);
        return;
      }
      setRecords(data.items ?? []);
    } catch {
      setErrorMessage("Network error while loading Batch 16 records.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const sync = async () => {
      try {
        const response = await fetch(`${activeTab.endpoint}?limit=50`, {
          method: "GET",
          credentials: "include",
        });
        const data = (await response.json()) as { ok?: boolean; items?: ApiRecord[]; error?: string };
        if (cancelled) return;
        if (!response.ok || !data.ok) {
          setErrorMessage(data.error ?? `HTTP ${response.status}`);
          setRecords([]);
          return;
        }
        setRecords(data.items ?? []);
      } catch {
        if (!cancelled) setErrorMessage("Network error while loading Batch 16 records.");
      }
    };
    void sync();
    return () => {
      cancelled = true;
    };
  }, [activeTab.endpoint]);

  const buildPayload = (): Record<string, unknown> => {
    if (activeTab.id === "f76") {
      return {
        respondentKey: f76Respondent,
        optedOut: f76OptedOut,
        surveysSentLast30d: f76Sent30d,
        hoursSinceLastSurvey: f76HoursAgo,
        r07ActiveHoursUtc: [14, 15, 14],
        historicalResponseRate: 0.42,
      };
    }
    if (activeTab.id === "f77") {
      return {
        releaseKey: f77ReleaseKey,
        platform: f77Platform,
        sdkVersion: f77Version,
        bundleSizeKb: f77SizeKb,
        crashFreeRate: f77CrashFree,
        offlineQueueEnabled: true,
      };
    }
    if (activeTab.id === "f78") {
      return {
        syncKey: f78SyncKey,
        pillar: f78Pillar,
        eventType: f78EventType,
        targets: ["R07", "R26", "R37"],
        partnerAvailable: f78PartnerUp,
        hipaaEnforced: f78Hipaa,
        rebacVerified: true,
      };
    }
    if (activeTab.id === "f79") {
      return {
        profileKey: f79ProfileKey,
        tier: f79Tier,
        modelId: f79ModelId,
        monthlyResponses: 100_000,
      };
    }
    return {
      runKey: f80RunKey,
      nlBrief: f80Brief,
      requestedTools: ["import_qsf_qualtrics", "localize_survey_multilang", "enforce_rebac_visibility"],
      authzedRebacStrict: true,
      piiScrubVerbatims: true,
      maxSurveyFrequencyDays: 30,
    };
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setStatusMessage("");
    setErrorMessage("");
    try {
      const response = await fetch(activeTab.endpoint, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `${activeTab.id}-${Date.now()}`,
        },
        body: JSON.stringify(buildPayload()),
      });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        setErrorMessage(data.error ?? `Save failed (HTTP ${response.status})`);
        return;
      }
      setStatusMessage(`${activeTab.code} saved.`);
      await fetchList(activeTab.endpoint);
    } catch {
      setErrorMessage("Network error while saving record.");
    } finally {
      setBusy(false);
    }
  };

  const handleHitlAction = async (id: string, action: "approve_hitl" | "rollback") => {
    setBusy(true);
    setErrorMessage("");
    try {
      const response = await fetch(activeTab.endpoint, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action }),
      });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        setErrorMessage(data.error ?? `Action failed (HTTP ${response.status})`);
        return;
      }
      setStatusMessage(action === "approve_hitl" ? `Approved run ${id}.` : `Rolled back run ${id}.`);
      await fetchList(activeTab.endpoint);
    } catch {
      setErrorMessage("Network error while updating run.");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusy(true);
    setErrorMessage("");
    try {
      const response = await fetch(`${activeTab.endpoint}?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        setErrorMessage(data.error ?? `Delete failed (HTTP ${response.status})`);
        return;
      }
      setStatusMessage(`Deleted ${id}.`);
      await fetchList(activeTab.endpoint);
    } catch {
      setErrorMessage("Network error while deleting record.");
    } finally {
      setBusy(false);
    }
  };

  const degradedCount = records.filter((rec) => rec.degraded).length;
  const filteredRecords = records.filter((rec) => {
    if (!searchQuery.trim()) return true;
    const summary = summarizeRecord(activeTab.id, rec);
    return `${summary.title} ${summary.metric} ${summary.status}`
      .toLowerCase()
      .includes(searchQuery.trim().toLowerCase());
  });

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">FmgMake Batch 16 Production Console</h1>
          <p className="text-sm text-slate-600">
            Workspace <span className="font-mono">{workspaceId}</span> — R22-F76 through R22-F80
          </p>
        </div>
        <div className="flex gap-3">
          <div className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-center">
            <div className="text-xs text-slate-500">Total Records</div>
            <div className="text-lg font-semibold text-slate-900">{records.length}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-center">
            <div className="text-xs text-slate-500">Degraded</div>
            <div className="text-lg font-semibold text-amber-700">{degradedCount}</div>
          </div>
        </div>
      </header>

      <nav className="flex flex-wrap gap-2" aria-label="Batch 16 features">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => {
              setActiveTab(tab);
              setStatusMessage("");
              setErrorMessage("");
            }}
            className={
              tab.id === activeTab.id
                ? "rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white"
                : "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700"
            }>
            {tab.code}: {tab.label}
          </button>
        ))}
      </nav>

      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-base font-semibold text-slate-900">
          {activeTab.code} — {activeTab.label}
        </h2>

        {activeTab.id === "f76" ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="text-xs font-medium text-slate-700">
              Respondent Key
              <input
                value={f76Respondent}
                onChange={(e) => setF76Respondent(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Surveys Sent (Last 30d)
              <input
                type="number"
                value={f76Sent30d}
                onChange={(e) => setF76Sent30d(Number(e.target.value))}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Hours Since Last Survey
              <input
                type="number"
                value={f76HoursAgo}
                onChange={(e) => setF76HoursAgo(Number(e.target.value))}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="flex items-center gap-2 pt-5 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={f76OptedOut}
                onChange={(e) => setF76OptedOut(e.target.checked)}
              />
              Respondent opted out of surveys
            </label>
          </div>
        ) : null}

        {activeTab.id === "f77" ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="text-xs font-medium text-slate-700">
              Release Key
              <input
                value={f77ReleaseKey}
                onChange={(e) => setF77ReleaseKey(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Platform
              <select
                value={f77Platform}
                onChange={(e) => setF77Platform(e.target.value as "ios_swift" | "android_kotlin")}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm">
                <option value="ios_swift">iOS (SwiftUI)</option>
                <option value="android_kotlin">Android (Kotlin Compose)</option>
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">
              SDK Version
              <input
                value={f77Version}
                onChange={(e) => setF77Version(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Bundle Size (KB, max 80)
              <input
                type="number"
                value={f77SizeKb}
                onChange={(e) => setF77SizeKb(Number(e.target.value))}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Crash-Free Rate (%)
              <input
                type="number"
                step="0.01"
                value={f77CrashFree}
                onChange={(e) => setF77CrashFree(Number(e.target.value))}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
          </div>
        ) : null}

        {activeTab.id === "f78" ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="text-xs font-medium text-slate-700">
              Sync Key
              <input
                value={f78SyncKey}
                onChange={(e) => setF78SyncKey(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Pillar
              <select
                value={f78Pillar}
                onChange={(e) => setF78Pillar(e.target.value as "P1_PRODUCT" | "P6_FINOPS" | "P7_CLINICAL")}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm">
                <option value="P1_PRODUCT">P1 Product</option>
                <option value="P6_FINOPS">P6 FinOps</option>
                <option value="P7_CLINICAL">P7 Clinical (HIPAA Required)</option>
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700 md:col-span-2">
              CloudEvents Type (r22.*)
              <input
                value={f78EventType}
                onChange={(e) => setF78EventType(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input type="checkbox" checked={f78Hipaa} onChange={(e) => setF78Hipaa(e.target.checked)} />
              HIPAA enforcement enabled
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={f78PartnerUp}
                onChange={(e) => setF78PartnerUp(e.target.checked)}
              />
              Partner endpoints reachable
            </label>
          </div>
        ) : null}

        {activeTab.id === "f79" ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="text-xs font-medium text-slate-700">
              Profile Key
              <input
                value={f79ProfileKey}
                onChange={(e) => setF79ProfileKey(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Compute Tier
              <select
                value={f79Tier}
                onChange={(e) =>
                  setF79Tier(e.target.value as "budget_a40" | "balanced_l40s" | "enterprise_h100")
                }
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm">
                <option value="budget_a40">Budget (A40 / L4)</option>
                <option value="balanced_l40s">Balanced (L40S)</option>
                <option value="enterprise_h100">Enterprise (H100)</option>
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">
              Open-Weight Model
              <select
                value={f79ModelId}
                onChange={(e) => setF79ModelId(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm">
                <option value="Qwen3-Embedding-0.6B">Qwen3-Embedding-0.6B (Apache-2.0)</option>
                <option value="Nomic-Embed-v2-MoE">Nomic-Embed-v2-MoE (Apache-2.0)</option>
                <option value="Qwen3.5-4B">Qwen3.5-4B (Apache-2.0)</option>
                <option value="Qwen3-30B-A3B">Qwen3-30B-A3B (Apache-2.0)</option>
                <option value="Chronos-2">Chronos-2 (Apache-2.0)</option>
                <option value="LightGBM">LightGBM (MIT)</option>
                <option value="Qwen3Guard-Stream">Qwen3Guard-Stream (Apache-2.0)</option>
              </select>
            </label>
          </div>
        ) : null}

        {activeTab.id === "f80" ? (
          <div className="grid grid-cols-1 gap-3">
            <label className="text-xs font-medium text-slate-700">
              Execution Run Key
              <input
                value={f80RunKey}
                onChange={(e) => setF80RunKey(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Natural-Language Research Brief
              <input
                value={f80Brief}
                onChange={(e) => setF80Brief(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
          </div>
        ) : null}

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
            {busy ? "Processing..." : `Run ${activeTab.code}`}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void fetchList(activeTab.endpoint)}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-700 disabled:opacity-50">
            Refresh
          </button>
        </div>

        {statusMessage ? <p className="text-sm text-emerald-700">{statusMessage}</p> : null}
        {errorMessage ? <p className="text-sm text-red-700">{errorMessage}</p> : null}
      </form>

      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">
            Persisted {activeTab.code} Records ({filteredRecords.length})
          </h3>
          <input
            type="search"
            placeholder="Filter records..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="rounded border border-slate-300 px-2.5 py-1 text-xs"
          />
        </div>

        {filteredRecords.length === 0 ? (
          <p className="text-sm text-slate-500">No matching records for this tenant.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs text-slate-500">
                <tr>
                  <th className="py-2 pr-4">Key / Model</th>
                  <th className="py-2 pr-4">Details</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRecords.map((rec) => {
                  const summary = summarizeRecord(activeTab.id, rec);
                  return (
                    <tr key={rec.id}>
                      <td className="py-2.5 pr-4 font-medium text-slate-900">{summary.title}</td>
                      <td className="py-2.5 pr-4 text-xs text-slate-600">{summary.metric}</td>
                      <td className="py-2.5 pr-4">
                        <span
                          className={
                            rec.degraded
                              ? "rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800"
                              : "rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800"
                          }>
                          {summary.status}
                        </span>
                      </td>
                      <td className="flex justify-end gap-2 py-2.5">
                        {activeTab.id === "f80" && rec.status === "pending_hitl_approval" ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleHitlAction(rec.id, "approve_hitl")}
                            className="rounded border border-emerald-300 px-2 py-1 text-xs font-medium text-emerald-700">
                            Approve HITL
                          </button>
                        ) : null}
                        {activeTab.id === "f80" && rec.status === "executed" ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleHitlAction(rec.id, "rollback")}
                            className="rounded border border-amber-300 px-2 py-1 text-xs font-medium text-amber-800">
                            Rollback
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDelete(rec.id)}
                          className="rounded border border-red-300 px-2 py-1 text-xs font-medium text-red-700">
                          Delete
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
