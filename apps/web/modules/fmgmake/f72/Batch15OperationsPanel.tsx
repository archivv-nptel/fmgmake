"use client";

import { useCallback, useEffect, useState } from "react";

type TabId = "f71" | "f72" | "f73" | "f74" | "f75";

interface FeatureTab {
  readonly id: TabId;
  readonly code: string;
  readonly label: string;
  readonly endpoint: string;
}

const TABS: readonly FeatureTab[] = [
  {
    id: "f71",
    code: "R22-F71",
    label: "Translation QA",
    endpoint: "/api/v2/fmgmake/automated-translation-qa-back-check",
  },
  {
    id: "f72",
    code: "R22-F72",
    label: "Trust Boards",
    endpoint: "/api/v2/fmgmake/branded-public-insight-trust-boards",
  },
  {
    id: "f73",
    code: "R22-F73",
    label: "QR Spike Buffer",
    endpoint: "/api/v2/fmgmake/high-volume-event-qr-spike-buffer",
  },
  {
    id: "f74",
    code: "R22-F74",
    label: "Air-Gap Bundle",
    endpoint: "/api/v2/fmgmake/sovereign-self-hosted-air-gap-bundle",
  },
  {
    id: "f75",
    code: "R22-F75",
    label: "DSAR Erasure",
    endpoint: "/api/v2/fmgmake/automated-dsar-right-to-erasure-sweep",
  },
];

interface ApiRecord {
  readonly id: string;
  readonly degraded?: boolean;
  readonly [key: string]: unknown;
}

function summarizeRecord(tabId: TabId, rec: ApiRecord): { title: string; metric: string; status: string } {
  if (tabId === "f71") {
    return {
      title: String(rec.surveyLocaleKey ?? rec.id),
      metric: `Parity ${Number(rec.semanticParityScore ?? 0).toFixed(2)} (${String(rec.sourceLocale ?? "")} -> ${String(rec.targetLocale ?? "")})`,
      status: rec.parityPassed ? "Passed" : "Drift Detected",
    };
  }
  if (tabId === "f72") {
    return {
      title: `${String(rec.title ?? "")} (${String(rec.boardSlug ?? "")})`,
      metric: `PII redacted: ${String(rec.piiRedactionCount ?? 0)}`,
      status: rec.zeroPiiVerified ? "Zero-PII Verified" : "Review Required",
    };
  }
  if (tabId === "f73") {
    return {
      title: String(rec.eventKey ?? rec.id),
      metric: `Batch ${String(rec.batchSize ?? 0)} | Lag ${String(rec.queueLagMs ?? 0)}ms`,
      status: String(rec.ingestMode ?? "batched_pg_upsert"),
    };
  }
  if (tabId === "f74") {
    return {
      title: `${String(rec.bundleKey ?? rec.id)} (v${String(rec.helmChartVersion ?? "")})`,
      metric: String(rec.localR38Endpoint ?? ""),
      status: rec.zeroExternalEgress && rec.offlineLicenseValid ? "Air-Gap Verified" : "Degraded",
    };
  }
  return {
    title: `${String(rec.requestKey ?? rec.id)} (${String(rec.regulation ?? "")})`,
    metric: `Purged: ${String(rec.purgedRecordCount ?? 0)} | k-Anon: ${rec.kAnonStatsPreserved ? "Preserved" : "Off"}`,
    status: rec.degraded ? "Pending Attestation" : "Certified",
  };
}

export function Batch15OperationsPanel({ workspaceId }: { readonly workspaceId: string }) {
  const [activeTab, setActiveTab] = useState<FeatureTab>(TABS[0]);
  const [records, setRecords] = useState<readonly ApiRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);

  // Structured form state per feature (no raw JSON textarea)
  const [f71Key, setF71Key] = useState("nps-q4-ja-jp");
  const [f71TargetLocale, setF71TargetLocale] = useState("ja-JP");
  const [f71SourceText, setF71SourceText] = useState(
    "How satisfied are you from Strongly Disagree to Strongly Agree?"
  );
  const [f71BackText, setF71BackText] = useState(
    "How satisfied are you from Strongly Disagree to Strongly Agree?"
  );
  const [f71Glossary, setF71Glossary] = useState("Strongly Disagree, Strongly Agree");

  const [f72Slug, setF72Slug] = useState("q4-customer-trust-board");
  const [f72Title, setF72Title] = useState("Q4 You Asked, We Built");
  const [f72Theme, setF72Theme] = useState("Faster Onboarding");
  const [f72Action, setF72Action] = useState("Shipped single-click SSO wizard.");
  const [f72Quote, setF72Quote] = useState("Setup took two minutes! Contact support@example.com.");
  const [f72Sensitive, setF72Sensitive] = useState(false);
  const [f72Approved, setF72Approved] = useState(true);

  const [f73EventKey, setF73EventKey] = useState("summit-2026-keynote");
  const [f73ScanCount, setF73ScanCount] = useState(5);
  const [f73LagMs, setF73LagMs] = useState(120);

  const [f74BundleKey, setF74BundleKey] = useState("eu-defense-airgap-v1");
  const [f74HelmVersion, setF74HelmVersion] = useState("1.4.2");
  const [f74Endpoint, setF74Endpoint] = useState("https://r38.fmgmake.svc.cluster.local:8443");
  const [f74License, setF74License] = useState("sovereign-enterprise-2026-seats-500");

  const [f75RequestKey, setF75RequestKey] = useState("dsar-2026-0091");
  const [f75Regulation, setF75Regulation] = useState<"GDPR_ART_17" | "CCPA_DELETE">("GDPR_ART_17");
  const [f75Identifier, setF75Identifier] = useState("user-94821@example.org");
  const [f75PreserveKAnon, setF75PreserveKAnon] = useState(true);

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
      setErrorMessage("Network error while loading records.");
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
        if (!cancelled) setErrorMessage("Network error while loading records.");
      }
    };
    void sync();
    return () => {
      cancelled = true;
    };
  }, [activeTab.endpoint]);

  const buildPayload = (): Record<string, unknown> => {
    if (activeTab.id === "f71") {
      return {
        surveyLocaleKey: f71Key,
        sourceLocale: "en-US",
        targetLocale: f71TargetLocale,
        sourceText: f71SourceText,
        backTranslatedText: f71BackText,
        lockedLikertGlossary: f71Glossary
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      };
    }
    if (activeTab.id === "f72") {
      return {
        boardSlug: f72Slug,
        title: f72Title,
        items: [
          {
            theme: f72Theme,
            actionTaken: f72Action,
            quote: f72Quote,
            sensitive: f72Sensitive,
            manuallyApproved: f72Approved,
          },
        ],
      };
    }
    if (activeTab.id === "f73") {
      const count = Math.min(500, Math.max(1, f73ScanCount));
      const submissions = Array.from({ length: count }, (_, idx) => ({
        scanId: `qr-${idx + 1}`,
        payload: { rating: 5 },
      }));
      return { eventKey: f73EventKey, submissions, queueLagMs: f73LagMs };
    }
    if (activeTab.id === "f74") {
      return {
        bundleKey: f74BundleKey,
        helmChartVersion: f74HelmVersion,
        localR38Endpoint: f74Endpoint,
        offlineSpicedbEnabled: true,
        licensePayload: f74License,
      };
    }
    return {
      requestKey: f75RequestKey,
      regulation: f75Regulation,
      respondentIdentifier: f75Identifier,
      targetTables: ["responses", "nested_json_answers", "r26_profiles"],
      respondentRecords: [
        {
          table: "responses",
          recordId: "resp-1",
          payload: { email: f75Identifier, npsScore: 9, comment: `Feedback from ${f75Identifier}` },
        },
      ],
      preserveKAnonAggregates: f75PreserveKAnon,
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
      setStatusMessage(`${activeTab.code} saved successfully.`);
      await fetchList(activeTab.endpoint);
    } catch {
      setErrorMessage("Network error while saving record.");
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
    const haystack = `${summary.title} ${summary.metric} ${summary.status}`.toLowerCase();
    return haystack.includes(searchQuery.trim().toLowerCase());
  });

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">FmgMake Batch 15 Production Console</h1>
          <p className="text-sm text-slate-600">
            Workspace <span className="font-mono">{workspaceId}</span> — R22-F71 through R22-F75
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

      <nav className="flex flex-wrap gap-2" aria-label="Batch 15 features">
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

        {activeTab.id === "f71" ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="text-xs font-medium text-slate-700">
              Survey Locale Key
              <input
                value={f71Key}
                onChange={(e) => setF71Key(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Target Locale
              <input
                value={f71TargetLocale}
                onChange={(e) => setF71TargetLocale(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Source Text
              <input
                value={f71SourceText}
                onChange={(e) => setF71SourceText(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Back-Translated Text
              <input
                value={f71BackText}
                onChange={(e) => setF71BackText(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 md:col-span-2">
              Locked Likert Glossary (comma-separated)
              <input
                value={f71Glossary}
                onChange={(e) => setF71Glossary(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
          </div>
        ) : null}

        {activeTab.id === "f72" ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="text-xs font-medium text-slate-700">
              Board Slug
              <input
                value={f72Slug}
                onChange={(e) => setF72Slug(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Board Title
              <input
                value={f72Title}
                onChange={(e) => setF72Title(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Theme
              <input
                value={f72Theme}
                onChange={(e) => setF72Theme(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Action Taken
              <input
                value={f72Action}
                onChange={(e) => setF72Action(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700 md:col-span-2">
              Customer Quote (PII auto-redacted)
              <input
                value={f72Quote}
                onChange={(e) => setF72Quote(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={f72Sensitive}
                onChange={(e) => setF72Sensitive(e.target.checked)}
              />
              Sensitive quote
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={f72Approved}
                onChange={(e) => setF72Approved(e.target.checked)}
              />
              Manually approved for public board
            </label>
          </div>
        ) : null}

        {activeTab.id === "f73" ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="text-xs font-medium text-slate-700">
              Event Key
              <input
                value={f73EventKey}
                onChange={(e) => setF73EventKey(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              QR Scans in Batch
              <input
                type="number"
                min={1}
                max={500}
                value={f73ScanCount}
                onChange={(e) => setF73ScanCount(Number(e.target.value))}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Queue Lag (ms)
              <input
                type="number"
                min={0}
                max={60000}
                value={f73LagMs}
                onChange={(e) => setF73LagMs(Number(e.target.value))}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
          </div>
        ) : null}

        {activeTab.id === "f74" ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="text-xs font-medium text-slate-700">
              Bundle Key
              <input
                value={f74BundleKey}
                onChange={(e) => setF74BundleKey(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Helm Chart Version
              <input
                value={f74HelmVersion}
                onChange={(e) => setF74HelmVersion(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Local R38 Endpoint (Private/Cluster Only)
              <input
                value={f74Endpoint}
                onChange={(e) => setF74Endpoint(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Offline License Payload
              <input
                value={f74License}
                onChange={(e) => setF74License(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
          </div>
        ) : null}

        {activeTab.id === "f75" ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="text-xs font-medium text-slate-700">
              DSAR Request Key
              <input
                value={f75RequestKey}
                onChange={(e) => setF75RequestKey(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Regulation
              <select
                value={f75Regulation}
                onChange={(e) => setF75Regulation(e.target.value as "GDPR_ART_17" | "CCPA_DELETE")}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm">
                <option value="GDPR_ART_17">GDPR Article 17</option>
                <option value="CCPA_DELETE">CCPA Delete</option>
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">
              Respondent Identifier
              <input
                value={f75Identifier}
                onChange={(e) => setF75Identifier(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="flex items-center gap-2 pt-5 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={f75PreserveKAnon}
                onChange={(e) => setF75PreserveKAnon(e.target.checked)}
              />
              Preserve k-anonymous aggregates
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
                  <th className="py-2 pr-4">Key / Title</th>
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
                      <td className="py-2.5 text-right">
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
