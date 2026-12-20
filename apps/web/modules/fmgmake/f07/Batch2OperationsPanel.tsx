"use client";

import React, { useEffect, useState } from "react";

export type Batch2TabKey = "amp-polls" | "consent-forms" | "webhooks" | "rebac-isolation" | "ai-router";

export interface Batch2OperationsPanelProps {
  readonly workspaceId: string;
}

interface TabMeta {
  readonly key: Batch2TabKey;
  readonly label: string;
  readonly endpoint: string;
}

const TAB_LIST: readonly TabMeta[] = [
  { key: "amp-polls", label: "R22-F06 AMP Polls", endpoint: "/api/v2/fmgmake/amp-polls" },
  {
    key: "consent-forms",
    label: "R22-F07 Consent Vault",
    endpoint: "/api/v2/fmgmake/consent-forms",
  },
  { key: "webhooks", label: "R22-F08 Webhooks & SSRF", endpoint: "/api/v2/fmgmake/webhooks" },
  {
    key: "rebac-isolation",
    label: "R22-F09 ReBAC Isolation",
    endpoint: "/api/v2/fmgmake/rebac-isolation",
  },
  { key: "ai-router", label: "R22-F10 AI Router & DLP", endpoint: "/api/v2/fmgmake/ai-router" },
];

const TAB_ENDPOINTS: Record<Batch2TabKey, string> = {
  "amp-polls": "/api/v2/fmgmake/amp-polls",
  "consent-forms": "/api/v2/fmgmake/consent-forms",
  webhooks: "/api/v2/fmgmake/webhooks",
  "rebac-isolation": "/api/v2/fmgmake/rebac-isolation",
  "ai-router": "/api/v2/fmgmake/ai-router",
};

interface AmpVoteRow {
  readonly id: string;
  readonly pollId: string;
  readonly optionId: string;
  readonly voterId: string;
}

interface ConsentRow {
  readonly id: string;
  readonly subjectToken: string;
  readonly policyVersion: string;
  readonly status: "granted" | "revoked";
  readonly purpose: string;
}

interface WebhookRow {
  readonly id: string;
  readonly targetUrl: string;
  readonly eventTypes: readonly string[];
  readonly secretKeyId: string;
  readonly active: boolean;
}

interface OutboxRow {
  readonly id: string;
  readonly eventType: string;
  readonly targetResource: string;
  readonly status: string;
}

interface AiTraceRow {
  readonly id: string;
  readonly modelId: string;
  readonly tokensUsed: number;
  readonly dlpRedactions: number;
  readonly priority: "cost" | "balanced" | "quality";
}

interface TabDataMap {
  readonly votes: readonly AmpVoteRow[];
  readonly consents: readonly ConsentRow[];
  readonly webhooks: readonly WebhookRow[];
  readonly outbox: readonly OutboxRow[];
  readonly traces: readonly AiTraceRow[];
}

const EMPTY_DATA: TabDataMap = {
  votes: [],
  consents: [],
  webhooks: [],
  outbox: [],
  traces: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string, fallback = ""): string {
  const val = obj[key];
  return typeof val === "string" ? val : fallback;
}

function readNumber(obj: Record<string, unknown>, key: string, fallback = 0): number {
  const val = obj[key];
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

function readBoolean(obj: Record<string, unknown>, key: string, fallback = false): boolean {
  const val = obj[key];
  return typeof val === "boolean" ? val : fallback;
}

function readStringArray(obj: Record<string, unknown>, key: string): readonly string[] {
  const val = obj[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === "string");
}

function extractRecords(data: unknown, keys: readonly string[]): readonly Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter(isRecord);
  if (!isRecord(data)) return [];
  for (const key of keys) {
    const candidate = data[key];
    if (Array.isArray(candidate)) return candidate.filter(isRecord);
  }
  return [];
}

function parseVotes(data: unknown): readonly AmpVoteRow[] {
  return extractRecords(data, ["votes", "items", "records"]).map((item, idx) => ({
    id: readString(item, "id", `vote-${idx}`),
    pollId: readString(item, "pollId", "default"),
    optionId: readString(item, "optionId", ""),
    voterId: readString(item, "voterId", ""),
  }));
}

function parseConsents(data: unknown): readonly ConsentRow[] {
  return extractRecords(data, ["records", "consents", "items"]).map((item, idx) => {
    const rawStatus = readString(item, "status", "granted");
    const status: "granted" | "revoked" = rawStatus === "revoked" ? "revoked" : "granted";
    const meta = isRecord(item["metadata"]) ? item["metadata"] : {};
    return {
      id: readString(item, "id", `consent-${idx}`),
      subjectToken: readString(item, "subjectToken", readString(item, "pseudonym", "redacted")),
      policyVersion: readString(item, "policyVersion", "v1"),
      status,
      purpose: readString(item, "purpose", readString(meta, "purpose", "general")),
    };
  });
}

function parseWebhooks(data: unknown): readonly WebhookRow[] {
  return extractRecords(data, ["endpoints", "webhooks", "items"]).map((item, idx) => ({
    id: readString(item, "id", `webhook-${idx}`),
    targetUrl: readString(item, "targetUrl", ""),
    eventTypes: readStringArray(item, "eventTypes"),
    secretKeyId: readString(item, "secretKeyId", ""),
    active: readBoolean(item, "active", true),
  }));
}

function parseOutbox(data: unknown): readonly OutboxRow[] {
  return extractRecords(data, ["events", "outbox", "items"]).map((item, idx) => {
    const payload = isRecord(item["payload"]) ? item["payload"] : {};
    return {
      id: readString(item, "id", `event-${idx}`),
      eventType: readString(item, "eventType", ""),
      targetResource: readString(item, "targetResource", readString(payload, "targetResource", "")),
      status: readString(item, "status", "pending"),
    };
  });
}

function parseTraces(data: unknown): readonly AiTraceRow[] {
  return extractRecords(data, ["traces", "items", "records"]).map((item, idx) => {
    const rawPriority = readString(item, "priority", "balanced");
    let priority: "cost" | "balanced" | "quality" = "balanced";
    if (rawPriority === "cost" || rawPriority === "quality") {
      priority = rawPriority;
    }
    return {
      id: readString(item, "traceId", readString(item, "id", `trace-${idx}`)),
      modelId: readString(item, "modelId", "unknown"),
      tokensUsed: readNumber(item, "tokensUsed", 0),
      dlpRedactions: readNumber(item, "dlpRedactions", 0),
      priority,
    };
  });
}

function parseErrorMessage(bodyText: string, status: number): string {
  if (!bodyText) return `HTTP ${status}`;
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (isRecord(parsed)) {
      const msg = readString(parsed, "error", readString(parsed, "message", ""));
      if (msg) return `HTTP ${status}: ${msg}`;
    }
  } catch {
    return `HTTP ${status}: ${bodyText}`;
  }
  return `HTTP ${status}: ${bodyText}`;
}

function matchesSearch(values: readonly string[], query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return values.some((value) => value.toLowerCase().includes(needle));
}

function getVisibleCount(tab: Batch2TabKey, data: TabDataMap, filter: string): number {
  const counts: Record<Batch2TabKey, number> = {
    "amp-polls": data.votes.filter((v) => matchesSearch([v.id, v.pollId, v.optionId, v.voterId], filter))
      .length,
    "consent-forms": data.consents.filter((c) =>
      matchesSearch([c.id, c.subjectToken, c.policyVersion, c.status, c.purpose], filter)
    ).length,
    webhooks: data.webhooks.filter((w) =>
      matchesSearch([w.id, w.targetUrl, w.secretKeyId, w.eventTypes.join(",")], filter)
    ).length,
    "rebac-isolation": data.outbox.filter((e) =>
      matchesSearch([e.id, e.eventType, e.targetResource, e.status], filter)
    ).length,
    "ai-router": data.traces.filter((t) => matchesSearch([t.id, t.modelId, t.priority], filter)).length,
  };
  return counts[tab];
}

function mergeTabData(prev: TabDataMap, tab: Batch2TabKey, payload: unknown): TabDataMap {
  if (tab === "amp-polls") return { ...prev, votes: parseVotes(payload) };
  if (tab === "consent-forms") return { ...prev, consents: parseConsents(payload) };
  if (tab === "webhooks") return { ...prev, webhooks: parseWebhooks(payload) };
  if (tab === "rebac-isolation") return { ...prev, outbox: parseOutbox(payload) };
  return { ...prev, traces: parseTraces(payload) };
}

interface KpiBarProps {
  readonly workspaceId: string;
  readonly visibleRecords: number;
  readonly lastStatus: string;
}

function KpiBar({ workspaceId, visibleRecords, lastStatus }: KpiBarProps): React.ReactElement {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
        gap: "12px",
        marginBottom: "16px",
      }}>
      <div style={cardStyle}>
        <div style={kpiLabelStyle}>Workspace</div>
        <div style={kpiValueStyle}>{workspaceId}</div>
      </div>
      <div style={cardStyle}>
        <div style={kpiLabelStyle}>Visible Records</div>
        <div style={kpiValueStyle}>{visibleRecords}</div>
      </div>
      <div style={cardStyle}>
        <div style={kpiLabelStyle}>Last Operation Status</div>
        <div style={kpiValueStyle}>{lastStatus}</div>
      </div>
    </div>
  );
}

interface MutationOptions {
  readonly method: "POST" | "PATCH" | "DELETE";
  readonly url: string;
  readonly body?: Record<string, unknown>;
}

type RunMutation = (options: MutationOptions, successLabel: string) => Promise<boolean>;

interface AmpPollsTabProps {
  readonly workspaceId: string;
  readonly rows: readonly AmpVoteRow[];
  readonly search: string;
  readonly busy: boolean;
  readonly runMutation: RunMutation;
}

function AmpPollsTab({ workspaceId, rows, search, busy, runMutation }: AmpPollsTabProps): React.ReactElement {
  const [pollId, setPollId] = useState("");
  const [optionId, setOptionId] = useState("");
  const [voterId, setVoterId] = useState("");
  const [draftOptions, setDraftOptions] = useState<Record<string, string>>({});

  const visible = rows.filter((row) =>
    matchesSearch([row.id, row.pollId, row.optionId, row.voterId], search)
  );

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const ok = await runMutation(
      {
        method: "POST",
        url: TAB_ENDPOINTS["amp-polls"],
        body: { workspaceId, pollId: pollId.trim(), optionId: optionId.trim(), voterId: voterId.trim() },
      },
      "Vote submitted"
    );
    if (ok) {
      setOptionId("");
      setVoterId("");
    }
  }

  return (
    <div>
      <form onSubmit={(event) => void handleSubmit(event)} style={formStyle}>
        <label style={fieldStyle}>
          <span>Poll ID</span>
          <input
            type="text"
            value={pollId}
            onChange={(e) => setPollId(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Option ID</span>
          <input
            type="text"
            value={optionId}
            onChange={(e) => setOptionId(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Voter ID</span>
          <input
            type="text"
            value={voterId}
            onChange={(e) => setVoterId(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <button type="submit" disabled={busy} style={primaryButtonStyle}>
          Submit Vote
        </button>
      </form>
      <table style={tableStyle}>
        <thead>
          <tr>
            <th style={thStyle}>Poll ID</th>
            <th style={thStyle}>Voter ID</th>
            <th style={thStyle}>Option ID</th>
            <th style={thStyle}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {visible.length === 0 ? (
            <tr>
              <td colSpan={4} style={emptyCellStyle}>
                No votes found.
              </td>
            </tr>
          ) : (
            visible.map((row) => (
              <tr key={row.id}>
                <td style={tdStyle}>{row.pollId}</td>
                <td style={tdStyle}>{row.voterId}</td>
                <td style={tdStyle}>
                  <input
                    type="text"
                    aria-label={`Option for vote ${row.id}`}
                    value={draftOptions[row.id] ?? row.optionId}
                    onChange={(e) => setDraftOptions((prev) => ({ ...prev, [row.id]: e.target.value }))}
                    style={inputStyle}
                  />
                </td>
                <td style={actionsCellStyle}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runMutation(
                        {
                          method: "PATCH",
                          url: TAB_ENDPOINTS["amp-polls"],
                          body: {
                            workspaceId,
                            id: row.id,
                            pollId: row.pollId,
                            optionId: (draftOptions[row.id] ?? row.optionId).trim(),
                          },
                        },
                        `Vote ${row.id} updated`
                      )
                    }
                    style={secondaryButtonStyle}>
                    Update Option
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runMutation(
                        {
                          method: "DELETE",
                          url: `${TAB_ENDPOINTS["amp-polls"]}?workspaceId=${encodeURIComponent(
                            workspaceId
                          )}&id=${encodeURIComponent(row.id)}`,
                        },
                        `Vote ${row.id} deleted`
                      )
                    }
                    style={dangerButtonStyle}>
                    Delete
                  </button>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

interface ConsentFormsTabProps {
  readonly workspaceId: string;
  readonly rows: readonly ConsentRow[];
  readonly search: string;
  readonly busy: boolean;
  readonly runMutation: RunMutation;
}

function ConsentFormsTab({
  workspaceId,
  rows,
  search,
  busy,
  runMutation,
}: ConsentFormsTabProps): React.ReactElement {
  const [rawSubjectId, setRawSubjectId] = useState("");
  const [policyVersion, setPolicyVersion] = useState("v1");
  const [status, setStatus] = useState<"granted" | "revoked">("granted");
  const [purpose, setPurpose] = useState("");

  const visible = rows.filter((row) =>
    matchesSearch([row.id, row.subjectToken, row.policyVersion, row.status, row.purpose], search)
  );

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const ok = await runMutation(
      {
        method: "POST",
        url: TAB_ENDPOINTS["consent-forms"],
        body: {
          workspaceId,
          rawSubjectId: rawSubjectId.trim(),
          policyVersion: policyVersion.trim(),
          status,
          purpose: purpose.trim(),
        },
      },
      "Consent record saved"
    );
    if (ok) {
      setRawSubjectId("");
      setPurpose("");
    }
  }

  return (
    <div>
      <form onSubmit={(event) => void handleSubmit(event)} style={formStyle}>
        <label style={fieldStyle}>
          <span>Raw Subject ID</span>
          <input
            type="text"
            value={rawSubjectId}
            onChange={(e) => setRawSubjectId(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Policy Version</span>
          <input
            type="text"
            value={policyVersion}
            onChange={(e) => setPolicyVersion(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Status</span>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value === "revoked" ? "revoked" : "granted")}
            style={inputStyle}>
            <option value="granted">granted</option>
            <option value="revoked">revoked</option>
          </select>
        </label>
        <label style={fieldStyle}>
          <span>Purpose</span>
          <input
            type="text"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <button type="submit" disabled={busy} style={primaryButtonStyle}>
          Record Consent
        </button>
      </form>
      <table style={tableStyle}>
        <thead>
          <tr>
            <th style={thStyle}>Subject Token</th>
            <th style={thStyle}>Policy Version</th>
            <th style={thStyle}>Purpose</th>
            <th style={thStyle}>Status</th>
            <th style={thStyle}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {visible.length === 0 ? (
            <tr>
              <td colSpan={5} style={emptyCellStyle}>
                No consent records found.
              </td>
            </tr>
          ) : (
            visible.map((row) => {
              const nextStatus: "granted" | "revoked" = row.status === "granted" ? "revoked" : "granted";
              const toggleLabel = row.status === "granted" ? "Revoke" : "Grant";
              return (
                <tr key={row.id}>
                  <td style={tdStyle}>{row.subjectToken}</td>
                  <td style={tdStyle}>{row.policyVersion}</td>
                  <td style={tdStyle}>{row.purpose}</td>
                  <td style={tdStyle}>{row.status}</td>
                  <td style={actionsCellStyle}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runMutation(
                          {
                            method: "PATCH",
                            url: TAB_ENDPOINTS["consent-forms"],
                            body: { workspaceId, id: row.id, status: nextStatus },
                          },
                          `Consent ${row.id} set to ${nextStatus}`
                        )
                      }
                      style={secondaryButtonStyle}>
                      {toggleLabel}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runMutation(
                          {
                            method: "DELETE",
                            url: `${TAB_ENDPOINTS["consent-forms"]}?workspaceId=${encodeURIComponent(
                              workspaceId
                            )}&id=${encodeURIComponent(row.id)}`,
                          },
                          `Consent ${row.id} deleted`
                        )
                      }
                      style={dangerButtonStyle}>
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

interface WebhooksTabProps {
  readonly workspaceId: string;
  readonly rows: readonly WebhookRow[];
  readonly search: string;
  readonly busy: boolean;
  readonly runMutation: RunMutation;
}

function WebhooksTab({ workspaceId, rows, search, busy, runMutation }: WebhooksTabProps): React.ReactElement {
  const [targetUrl, setTargetUrl] = useState("");
  const [eventTypesCsv, setEventTypesCsv] = useState("");
  const [signingSecret, setSigningSecret] = useState("");
  const [secretKeyId, setSecretKeyId] = useState("");

  const visible = rows.filter((row) =>
    matchesSearch([row.id, row.targetUrl, row.secretKeyId, row.eventTypes.join(",")], search)
  );

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const eventTypes = eventTypesCsv
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    const ok = await runMutation(
      {
        method: "POST",
        url: TAB_ENDPOINTS.webhooks,
        body: {
          workspaceId,
          targetUrl: targetUrl.trim(),
          eventTypes,
          signingSecret,
          secretKeyId: secretKeyId.trim(),
        },
      },
      "Webhook endpoint registered"
    );
    if (ok) {
      setTargetUrl("");
      setEventTypesCsv("");
      setSigningSecret("");
      setSecretKeyId("");
    }
  }

  return (
    <div>
      <form onSubmit={(event) => void handleSubmit(event)} style={formStyle}>
        <label style={fieldStyle}>
          <span>Target URL (HTTPS only)</span>
          <input
            type="url"
            pattern="https://.*"
            placeholder="https://example.com/hook"
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Event Types (CSV)</span>
          <input
            type="text"
            placeholder="vote.created,consent.updated"
            value={eventTypesCsv}
            onChange={(e) => setEventTypesCsv(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Signing Secret</span>
          <input
            type="password"
            minLength={16}
            value={signingSecret}
            onChange={(e) => setSigningSecret(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Secret Key ID</span>
          <input
            type="text"
            value={secretKeyId}
            onChange={(e) => setSecretKeyId(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <button type="submit" disabled={busy} style={primaryButtonStyle}>
          Register Webhook
        </button>
      </form>
      <table style={tableStyle}>
        <thead>
          <tr>
            <th style={thStyle}>Target URL</th>
            <th style={thStyle}>Event Types</th>
            <th style={thStyle}>Secret Key ID</th>
            <th style={thStyle}>Active</th>
            <th style={thStyle}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {visible.length === 0 ? (
            <tr>
              <td colSpan={5} style={emptyCellStyle}>
                No webhook endpoints found.
              </td>
            </tr>
          ) : (
            visible.map((row) => {
              const toggleLabel = row.active ? "Disable" : "Enable";
              return (
                <tr key={row.id}>
                  <td style={tdStyle}>{row.targetUrl}</td>
                  <td style={tdStyle}>{row.eventTypes.join(", ")}</td>
                  <td style={tdStyle}>{row.secretKeyId}</td>
                  <td style={tdStyle}>{row.active ? "Active" : "Paused"}</td>
                  <td style={actionsCellStyle}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runMutation(
                          {
                            method: "PATCH",
                            url: TAB_ENDPOINTS.webhooks,
                            body: { workspaceId, id: row.id, active: !row.active },
                          },
                          `Webhook ${row.id} toggled`
                        )
                      }
                      style={secondaryButtonStyle}>
                      {toggleLabel}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runMutation(
                          {
                            method: "DELETE",
                            url: `${TAB_ENDPOINTS.webhooks}?workspaceId=${encodeURIComponent(
                              workspaceId
                            )}&id=${encodeURIComponent(row.id)}`,
                          },
                          `Webhook ${row.id} deleted`
                        )
                      }
                      style={dangerButtonStyle}>
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

interface RebacIsolationTabProps {
  readonly workspaceId: string;
  readonly rows: readonly OutboxRow[];
  readonly search: string;
  readonly busy: boolean;
  readonly runMutation: RunMutation;
}

function RebacIsolationTab({
  workspaceId,
  rows,
  search,
  busy,
  runMutation,
}: RebacIsolationTabProps): React.ReactElement {
  const [eventType, setEventType] = useState("");
  const [targetResource, setTargetResource] = useState("");

  const visible = rows.filter((row) =>
    matchesSearch([row.id, row.eventType, row.targetResource, row.status], search)
  );

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const ok = await runMutation(
      {
        method: "POST",
        url: TAB_ENDPOINTS["rebac-isolation"],
        body: {
          workspaceId,
          eventType: eventType.trim(),
          targetResource: targetResource.trim(),
        },
      },
      "Outbox event enqueued"
    );
    if (ok) {
      setEventType("");
      setTargetResource("");
    }
  }

  return (
    <div>
      <form onSubmit={(event) => void handleSubmit(event)} style={formStyle}>
        <label style={fieldStyle}>
          <span>Event Type</span>
          <input
            type="text"
            value={eventType}
            onChange={(e) => setEventType(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Target Resource</span>
          <input
            type="text"
            value={targetResource}
            onChange={(e) => setTargetResource(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <button type="submit" disabled={busy} style={primaryButtonStyle}>
          Enqueue Event
        </button>
      </form>
      <table style={tableStyle}>
        <thead>
          <tr>
            <th style={thStyle}>Event Type</th>
            <th style={thStyle}>Target Resource</th>
            <th style={thStyle}>Status</th>
            <th style={thStyle}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {visible.length === 0 ? (
            <tr>
              <td colSpan={4} style={emptyCellStyle}>
                No outbox events found.
              </td>
            </tr>
          ) : (
            visible.map((row) => (
              <tr key={row.id}>
                <td style={tdStyle}>{row.eventType}</td>
                <td style={tdStyle}>{row.targetResource}</td>
                <td style={tdStyle}>{row.status}</td>
                <td style={actionsCellStyle}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runMutation(
                        {
                          method: "PATCH",
                          url: TAB_ENDPOINTS["rebac-isolation"],
                          body: { workspaceId, id: row.id, status: "dispatched" },
                        },
                        `Event ${row.id} dispatched`
                      )
                    }
                    style={secondaryButtonStyle}>
                    Mark Dispatched
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runMutation(
                        {
                          method: "PATCH",
                          url: TAB_ENDPOINTS["rebac-isolation"],
                          body: { workspaceId, id: row.id, status: "dead-letter" },
                        },
                        `Event ${row.id} dead-lettered`
                      )
                    }
                    style={secondaryButtonStyle}>
                    Dead-Letter
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runMutation(
                        {
                          method: "DELETE",
                          url: `${TAB_ENDPOINTS["rebac-isolation"]}?workspaceId=${encodeURIComponent(
                            workspaceId
                          )}&id=${encodeURIComponent(row.id)}`,
                        },
                        `Event ${row.id} deleted`
                      )
                    }
                    style={dangerButtonStyle}>
                    Delete
                  </button>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

interface AiRouterTabProps {
  readonly workspaceId: string;
  readonly rows: readonly AiTraceRow[];
  readonly search: string;
  readonly busy: boolean;
  readonly runMutation: RunMutation;
}

function AiRouterTab({ workspaceId, rows, search, busy, runMutation }: AiRouterTabProps): React.ReactElement {
  const [prompt, setPrompt] = useState("");
  const [priority, setPriority] = useState<"cost" | "balanced" | "quality">("balanced");

  const visible = rows.filter((row) => matchesSearch([row.id, row.modelId, row.priority], search));

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const ok = await runMutation(
      {
        method: "POST",
        url: TAB_ENDPOINTS["ai-router"],
        body: { workspaceId, prompt: prompt.trim(), priority },
      },
      "Prompt routed"
    );
    if (ok) {
      setPrompt("");
    }
  }

  function handlePriorityChange(value: string): void {
    if (value === "cost" || value === "quality") {
      setPriority(value);
      return;
    }
    setPriority("balanced");
  }

  return (
    <div>
      <form onSubmit={(event) => void handleSubmit(event)} style={formStyle}>
        <label style={{ ...fieldStyle, flex: 2 }}>
          <span>Prompt</span>
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            required
            style={inputStyle}
          />
        </label>
        <label style={fieldStyle}>
          <span>Priority</span>
          <select value={priority} onChange={(e) => handlePriorityChange(e.target.value)} style={inputStyle}>
            <option value="cost">cost</option>
            <option value="balanced">balanced</option>
            <option value="quality">quality</option>
          </select>
        </label>
        <button type="submit" disabled={busy} style={primaryButtonStyle}>
          Route Prompt
        </button>
      </form>
      <table style={tableStyle}>
        <thead>
          <tr>
            <th style={thStyle}>Trace ID</th>
            <th style={thStyle}>Model ID</th>
            <th style={thStyle}>Tokens Used</th>
            <th style={thStyle}>DLP Redactions</th>
            <th style={thStyle}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {visible.length === 0 ? (
            <tr>
              <td colSpan={5} style={emptyCellStyle}>
                No active traces found.
              </td>
            </tr>
          ) : (
            visible.map((row) => (
              <tr key={row.id}>
                <td style={tdStyle}>{row.id}</td>
                <td style={tdStyle}>{row.modelId}</td>
                <td style={tdStyle}>{row.tokensUsed}</td>
                <td style={tdStyle}>{row.dlpRedactions}</td>
                <td style={actionsCellStyle}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runMutation(
                        {
                          method: "DELETE",
                          url: `${TAB_ENDPOINTS["ai-router"]}?workspaceId=${encodeURIComponent(
                            workspaceId
                          )}&traceId=${encodeURIComponent(row.id)}`,
                        },
                        `Trace ${row.id} soft-deleted`
                      )
                    }
                    style={dangerButtonStyle}>
                    Soft Delete
                  </button>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export function Batch2OperationsPanel({ workspaceId }: Batch2OperationsPanelProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<Batch2TabKey>("amp-polls");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastStatus, setLastStatus] = useState("Ready");
  const [data, setData] = useState<TabDataMap>(EMPTY_DATA);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function loadActiveTab(): Promise<void> {
      const endpoint = TAB_ENDPOINTS[activeTab];
      const url = `${endpoint}?workspaceId=${encodeURIComponent(workspaceId)}`;
      try {
        const res = await fetch(url, { method: "GET", credentials: "include" });
        const text = await res.text();
        if (cancelled) return;
        if (!res.ok) {
          const msg = parseErrorMessage(text, res.status);
          setError(msg);
          setLastStatus("Error");
          return;
        }
        const parsed: unknown = text ? JSON.parse(text) : {};
        setError(null);
        setData((prev) => mergeTabData(prev, activeTab, parsed));
        setLastStatus("Synced");
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load records.");
        setLastStatus("Error");
      }
    }

    void loadActiveTab();
    return () => {
      cancelled = true;
    };
  }, [activeTab, workspaceId, reloadTick]);

  const runMutation: RunMutation = async (options, successLabel) => {
    setBusy(true);
    setError(null);
    const headers: Record<string, string> = {};
    if (options.method === "POST") {
      headers["Idempotency-Key"] = crypto.randomUUID();
    }
    if (options.body) {
      headers["Content-Type"] = "application/json";
    }
    try {
      const res = await fetch(options.url, {
        method: options.method,
        credentials: "include",
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
      const text = await res.text();
      if (!res.ok) {
        setError(parseErrorMessage(text, res.status));
        setLastStatus("Error");
        return false;
      }
      setLastStatus(successLabel);
      setReloadTick((tick) => tick + 1);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Operation failed.");
      setLastStatus("Error");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const tabPanels: Record<Batch2TabKey, React.ReactNode> = {
    "amp-polls": (
      <AmpPollsTab
        workspaceId={workspaceId}
        rows={data.votes}
        search={search}
        busy={busy}
        runMutation={runMutation}
      />
    ),
    "consent-forms": (
      <ConsentFormsTab
        workspaceId={workspaceId}
        rows={data.consents}
        search={search}
        busy={busy}
        runMutation={runMutation}
      />
    ),
    webhooks: (
      <WebhooksTab
        workspaceId={workspaceId}
        rows={data.webhooks}
        search={search}
        busy={busy}
        runMutation={runMutation}
      />
    ),
    "rebac-isolation": (
      <RebacIsolationTab
        workspaceId={workspaceId}
        rows={data.outbox}
        search={search}
        busy={busy}
        runMutation={runMutation}
      />
    ),
    "ai-router": (
      <AiRouterTab
        workspaceId={workspaceId}
        rows={data.traces}
        search={search}
        busy={busy}
        runMutation={runMutation}
      />
    ),
  };

  const visibleRecords = getVisibleCount(activeTab, data, search);

  return (
    <section aria-label="Batch 2 Operations Panel" style={containerStyle}>
      <header style={{ marginBottom: "16px" }}>
        <h2 style={{ margin: 0, fontSize: "20px" }}>FmgMake Batch 2 Operations (R22-F06–R22-F10)</h2>
      </header>

      <KpiBar workspaceId={workspaceId} visibleRecords={visibleRecords} lastStatus={lastStatus} />

      <div style={toolbarStyle}>
        <label style={{ ...fieldStyle, flex: 1 }}>
          <span>Search / Filter</span>
          <input
            type="search"
            placeholder="Filter visible records..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={inputStyle}
          />
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={() => setReloadTick((tick) => tick + 1)}
          style={secondaryButtonStyle}>
          Refresh
        </button>
      </div>

      {error ? (
        <div role="alert" style={errorBannerStyle}>
          {error}
        </div>
      ) : null}

      <nav aria-label="Batch 2 Tabs" style={tabNavStyle}>
        {TAB_LIST.map((tab) => {
          const isActive = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              aria-pressed={isActive}
              onClick={() => setActiveTab(tab.key)}
              style={isActive ? activeTabButtonStyle : tabButtonStyle}>
              {tab.label}
            </button>
          );
        })}
      </nav>

      <div style={panelStyle}>{tabPanels[activeTab]}</div>
    </section>
  );
}

const containerStyle: React.CSSProperties = {
  fontFamily: "system-ui, -apple-system, sans-serif",
  padding: "16px",
  maxWidth: "1100px",
  margin: "0 auto",
  color: "#111827",
};

const cardStyle: React.CSSProperties = {
  border: "1px solid #d1d5db",
  borderRadius: "8px",
  padding: "12px",
  backgroundColor: "#f9fafb",
};

const kpiLabelStyle: React.CSSProperties = {
  fontSize: "12px",
  color: "#4b5563",
  marginBottom: "4px",
};

const kpiValueStyle: React.CSSProperties = {
  fontSize: "16px",
  fontWeight: 600,
};

const toolbarStyle: React.CSSProperties = {
  display: "flex",
  gap: "12px",
  alignItems: "flex-end",
  marginBottom: "12px",
};

const tabNavStyle: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "8px",
  marginBottom: "12px",
};

const tabButtonStyle: React.CSSProperties = {
  padding: "8px 12px",
  border: "1px solid #d1d5db",
  borderRadius: "6px",
  backgroundColor: "#ffffff",
  color: "#111827",
  cursor: "pointer",
};

const activeTabButtonStyle: React.CSSProperties = {
  ...tabButtonStyle,
  backgroundColor: "#111827",
  color: "#ffffff",
  borderColor: "#111827",
};

const panelStyle: React.CSSProperties = {
  border: "1px solid #d1d5db",
  borderRadius: "8px",
  padding: "16px",
  backgroundColor: "#ffffff",
};

const formStyle: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "12px",
  alignItems: "flex-end",
  marginBottom: "16px",
};

const fieldStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "4px",
  fontSize: "13px",
  minWidth: "160px",
};

const inputStyle: React.CSSProperties = {
  padding: "6px 8px",
  border: "1px solid #9ca3af",
  borderRadius: "6px",
  fontSize: "14px",
};

const primaryButtonStyle: React.CSSProperties = {
  padding: "8px 14px",
  border: "1px solid #1d4ed8",
  borderRadius: "6px",
  backgroundColor: "#1d4ed8",
  color: "#ffffff",
  cursor: "pointer",
};

const secondaryButtonStyle: React.CSSProperties = {
  padding: "6px 10px",
  border: "1px solid #6b7280",
  borderRadius: "6px",
  backgroundColor: "#ffffff",
  color: "#111827",
  cursor: "pointer",
};

const dangerButtonStyle: React.CSSProperties = {
  padding: "6px 10px",
  border: "1px solid #b91c1c",
  borderRadius: "6px",
  backgroundColor: "#fee2e2",
  color: "#991b1b",
  cursor: "pointer",
};

const errorBannerStyle: React.CSSProperties = {
  border: "1px solid #fca5a5",
  backgroundColor: "#fef2f2",
  color: "#991b1b",
  padding: "10px 12px",
  borderRadius: "6px",
  marginBottom: "12px",
};

const tableStyle: React.CSSProperties = {
  width: "100%",
  borderCollapse: "collapse",
  fontSize: "14px",
};

const thStyle: React.CSSProperties = {
  textAlign: "left",
  padding: "8px",
  borderBottom: "2px solid #e5e7eb",
  fontWeight: 600,
};

const tdStyle: React.CSSProperties = {
  padding: "8px",
  borderBottom: "1px solid #e5e7eb",
};

const actionsCellStyle: React.CSSProperties = {
  ...tdStyle,
  display: "flex",
  gap: "6px",
  flexWrap: "wrap",
};

const emptyCellStyle: React.CSSProperties = {
  padding: "16px",
  textAlign: "center",
  color: "#6b7280",
};
