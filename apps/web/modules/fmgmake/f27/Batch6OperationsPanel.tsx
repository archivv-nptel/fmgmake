"use client";

import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { BATCH6_CONTRACTS } from "./schemas";

export interface Batch6OperationsPanelProps {
  readonly workspaceId: string;
}

type FeatureTabKey = "f26" | "f27" | "f28" | "f29" | "f30";

interface FeatureTabMeta {
  readonly key: FeatureTabKey;
  readonly code: string;
  readonly label: string;
  readonly description: string;
  readonly slug: string;
  readonly slaMs: number;
}

interface F26Record {
  readonly id: string;
  readonly direction: string;
  readonly senderDomain: string;
  readonly recipientEmail: string;
  readonly subject: string;
  readonly mtaStsPolicyMode: string;
  readonly replyCorrelationId: string;
  readonly enqueueLatencyMs: number;
  readonly status: string;
  readonly createdAt: string;
}

interface F27Record {
  readonly id: string;
  readonly protocol: string;
  readonly scimGroupId: string;
  readonly rebacObjectRef: string;
  readonly rebacRelation: string;
  readonly subjectExternalId: string;
  readonly auditEntryHashHex: string;
  readonly propagationMs: number;
  readonly status: string;
  readonly createdAt: string;
}

interface F28EdgeDraft {
  readonly id: string;
  readonly targetEntityKey: string;
  readonly relation: string;
  readonly weight: string;
}

interface F28Record {
  readonly id: string;
  readonly sourceDocumentId: string;
  readonly entityKey: string;
  readonly entityType: string;
  readonly hopDepth: number;
  readonly retrievalMode: string;
  readonly queryLatencyMs: number;
  readonly degradedFallback: boolean;
  readonly neighborsJson: ReadonlyArray<{
    readonly targetEntityKey: string;
    readonly relation: string;
    readonly weight: number;
  }>;
  readonly createdAt: string;
}

interface F29Record {
  readonly id: string;
  readonly mode: string;
  readonly languageCode: string;
  readonly voiceProfile: string;
  readonly codec: string;
  readonly vadEndpointMs: number;
  readonly ttfaLatencyMs: number;
  readonly chunkCount: number;
  readonly commandIntent: string | null;
  readonly status: string;
  readonly createdAt: string;
}

interface F30LineDraft {
  readonly id: string;
  readonly text: string;
}

interface F30Record {
  readonly id: string;
  readonly attachmentName: string;
  readonly mimeType: string;
  readonly payloadBytes: number;
  readonly pageCount: number;
  readonly ocrEngineTier: string;
  readonly confidenceScore: number;
  readonly perPageLatencyMs: number;
  readonly status: string;
  readonly createdAt: string;
}

interface ListApiResponse<T> {
  readonly count?: number;
  readonly items?: readonly T[];
  readonly error?: string;
}

interface KpiCardData {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
}

interface F26FormState {
  readonly direction: "outbound_dkim" | "inbound_reply";
  readonly senderDomain: string;
  readonly recipientEmail: string;
  readonly subject: string;
  readonly bodyText: string;
  readonly mtaStsPolicyMode: "enforce" | "testing";
  readonly replyCorrelationId: string;
  readonly inboundDkimSignatureHex: string;
  readonly simulateRelayDegraded: boolean;
}

interface F27FormState {
  readonly protocol: "saml2" | "oidc" | "scim2";
  readonly scimGroupId: string;
  readonly rebacObjectRef: string;
  readonly rebacRelation: "viewer" | "analyst" | "editor" | "admin" | "owner";
  readonly subjectExternalId: string;
  readonly assertionPayload: string;
  readonly assertionSignatureHex: string;
  readonly requireSignedAssertion: boolean;
}

interface F28FormState {
  readonly sourceDocumentId: string;
  readonly entityKey: string;
  readonly entityType: "organization" | "workflow" | "form" | "person" | "concept" | "policy";
  readonly queryText: string;
  readonly hopDepth: "1" | "2";
  readonly edges: readonly F28EdgeDraft[];
  readonly simulateGraphDegraded: boolean;
}

interface F29FormState {
  readonly mode: "multilingual_tts" | "voice_command";
  readonly languageCode: string;
  readonly voiceProfile: string;
  readonly codec: "opus_24k" | "pcm_16k";
  readonly transcriptOrText: string;
  readonly vadSilenceThresholdMs: string;
  readonly simulateEngineDegraded: boolean;
}

interface F30FormState {
  readonly attachmentName: string;
  readonly mimeType: "application/pdf" | "image/png" | "image/jpeg" | "image/webp";
  readonly payloadBase64: string;
  readonly pageCount: string;
  readonly extractedLines: readonly F30LineDraft[];
  readonly initialConfidence: string;
  readonly simulateGpuDegraded: boolean;
}

const FEATURE_TABS: readonly FeatureTabMeta[] = [
  {
    key: "f26",
    code: BATCH6_CONTRACTS.f26.featureId,
    label: "Branded Email Edge",
    description: "Outbound DKIM dispatch, MTA-STS policy mode, and inbound reply correlation.",
    slug: BATCH6_CONTRACTS.f26.routeSlug,
    slaMs: BATCH6_CONTRACTS.f26.slaMs,
  },
  {
    key: "f27",
    code: BATCH6_CONTRACTS.f27.featureId,
    label: "SSO / SCIM & Audit",
    description: "Enterprise SAML2/OIDC/SCIM2 provisioning with hash-chained audit logs.",
    slug: BATCH6_CONTRACTS.f27.routeSlug,
    slaMs: BATCH6_CONTRACTS.f27.slaMs,
  },
  {
    key: "f28",
    code: BATCH6_CONTRACTS.f28.featureId,
    label: "LightRAG Graph",
    description: "Multi-hop entity enrichment with weighted neighbor edges and fallback visibility.",
    slug: BATCH6_CONTRACTS.f28.routeSlug,
    slaMs: BATCH6_CONTRACTS.f28.slaMs,
  },
  {
    key: "f29",
    code: BATCH6_CONTRACTS.f29.featureId,
    label: "Multilingual TTS & Voice",
    description: "Neural speech synthesis and voice command intent sessions with VAD control.",
    slug: BATCH6_CONTRACTS.f29.routeSlug,
    slaMs: BATCH6_CONTRACTS.f29.slaMs,
  },
  {
    key: "f30",
    code: BATCH6_CONTRACTS.f30.featureId,
    label: "Neural OCR & Ingestion",
    description: "Attachment ingestion with page-level confidence scoring and engine tiering.",
    slug: BATCH6_CONTRACTS.f30.routeSlug,
    slaMs: BATCH6_CONTRACTS.f30.slaMs,
  },
];

const INITIAL_F26_FORM: F26FormState = {
  direction: "outbound_dkim",
  senderDomain: "mail.example.org",
  recipientEmail: "ops@example.org",
  subject: "Batch 6 Branded Dispatch",
  bodyText: "Verified DKIM relay test payload",
  mtaStsPolicyMode: "enforce",
  replyCorrelationId: "",
  inboundDkimSignatureHex: "",
  simulateRelayDegraded: false,
};

const INITIAL_F27_FORM: F27FormState = {
  protocol: "scim2",
  scimGroupId: "grp_enterprise_admins",
  rebacObjectRef: "workspace:default",
  rebacRelation: "admin",
  subjectExternalId: "usr_ext_42",
  assertionPayload: "scim-group-sync-v2",
  assertionSignatureHex: "",
  requireSignedAssertion: false,
};

const INITIAL_F28_FORM: F28FormState = {
  sourceDocumentId: "doc_policy_01",
  entityKey: "entity:onboarding_flow",
  entityType: "workflow",
  queryText: "trace approval escalation neighbors",
  hopDepth: "2",
  edges: [
    {
      id: "edge-1",
      targetEntityKey: "entity:compliance_team",
      relation: "reviewed_by",
      weight: "0.9",
    },
  ],
  simulateGraphDegraded: false,
};

const INITIAL_F29_FORM: F29FormState = {
  mode: "voice_command",
  languageCode: "en-US",
  voiceProfile: "neural-warm-v1",
  codec: "opus_24k",
  transcriptOrText: "continue to next step",
  vadSilenceThresholdMs: "350",
  simulateEngineDegraded: false,
};

const INITIAL_F30_FORM: F30FormState = {
  attachmentName: "invoice-001.pdf",
  mimeType: "application/pdf",
  payloadBase64: "JVBERi0xLjQKJUZNR01BS0U=",
  pageCount: "1",
  extractedLines: [
    { id: "line-1", text: "Invoice #001" },
    { id: "line-2", text: "Total: 1200 USD" },
  ],
  initialConfidence: "0.92",
  simulateGpuDegraded: false,
};

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900";
const LABEL_CLASS = "block text-xs font-medium text-slate-700";

function getTabMeta(key: FeatureTabKey): FeatureTabMeta {
  return FEATURE_TABS.find((tab) => tab.key === key) ?? FEATURE_TABS[0];
}

function buildRequestHeaders(workspaceId: string, includeJson: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  if (workspaceId.trim().length > 0) {
    headers["x-workspace-org-id"] = workspaceId.trim();
  }
  return headers;
}

function getStatusBadgeClass(status: string): string {
  const normalized = status.toLowerCase();
  if (
    normalized.includes("ok") ||
    normalized.includes("delivered") ||
    normalized.includes("synced") ||
    normalized.includes("verified") ||
    normalized.includes("completed") ||
    normalized.includes("active")
  ) {
    return "bg-emerald-50 text-emerald-700 ring-emerald-200";
  }
  if (normalized.includes("degrad") || normalized.includes("fallback") || normalized.includes("warn")) {
    return "bg-amber-50 text-amber-800 ring-amber-200";
  }
  if (normalized.includes("fail") || normalized.includes("reject") || normalized.includes("error")) {
    return "bg-rose-50 text-rose-700 ring-rose-200";
  }
  return "bg-slate-100 text-slate-700 ring-slate-200";
}

function formatTimestamp(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return raw;
  }
  return date.toLocaleString();
}

function computeAverage(values: readonly number[]): string {
  if (values.length === 0) {
    return "0 ms";
  }
  const sum = values.reduce((acc, value) => acc + value, 0);
  return `${Math.round(sum / values.length)} ms`;
}

function matchesSearch(fields: readonly string[], query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  return fields.some((field) => field.toLowerCase().includes(needle));
}

function extractErrorMessage(data: unknown, fallback: string): string {
  if (typeof data === "object" && data !== null && "error" in data) {
    const err = (data as { error?: unknown }).error;
    if (typeof err === "string" && err.length > 0) {
      return err;
    }
  }
  return fallback;
}

function readRecords<T>(data: unknown): readonly T[] {
  if (typeof data !== "object" || data === null) {
    return [];
  }
  const maybeItems = (data as ListApiResponse<T>).items;
  return Array.isArray(maybeItems) ? maybeItems : [];
}

function StatusPill(props: { readonly value: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${getStatusBadgeClass(props.value)}`}>
      {props.value}
    </span>
  );
}

function KpiGrid(props: { readonly cards: readonly KpiCardData[] }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {props.cards.map((card) => (
        <article key={card.label} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">{card.label}</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">{card.value}</p>
          <p className="mt-1 text-xs text-slate-500">{card.hint}</p>
        </article>
      ))}
    </div>
  );
}

function F26Form(props: {
  readonly form: F26FormState;
  readonly busy: boolean;
  readonly onChange: (next: F26FormState) => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const { form, onChange } = props;
  return (
    <form onSubmit={props.onSubmit} className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="f26-direction" className={LABEL_CLASS}>
            Direction
          </label>
          <select
            id="f26-direction"
            value={form.direction}
            onChange={(e) => onChange({ ...form, direction: e.target.value as F26FormState["direction"] })}
            className={INPUT_CLASS}>
            <option value="outbound_dkim">outbound_dkim</option>
            <option value="inbound_reply">inbound_reply</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="f26-mtasts" className={LABEL_CLASS}>
            MTA-STS Policy Mode
          </label>
          <select
            id="f26-mtasts"
            value={form.mtaStsPolicyMode}
            onChange={(e) =>
              onChange({ ...form, mtaStsPolicyMode: e.target.value as F26FormState["mtaStsPolicyMode"] })
            }
            className={INPUT_CLASS}>
            <option value="enforce">enforce</option>
            <option value="testing">testing</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="f26-sender-domain" className={LABEL_CLASS}>
            Sender Domain
          </label>
          <input
            id="f26-sender-domain"
            type="text"
            required
            value={form.senderDomain}
            onChange={(e) => onChange({ ...form, senderDomain: e.target.value })}
            placeholder="mail.example.org"
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f26-recipient-email" className={LABEL_CLASS}>
            Recipient Email
          </label>
          <input
            id="f26-recipient-email"
            type="email"
            required
            value={form.recipientEmail}
            onChange={(e) => onChange({ ...form, recipientEmail: e.target.value })}
            placeholder="ops@example.org"
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <label htmlFor="f26-subject" className={LABEL_CLASS}>
            Subject
          </label>
          <input
            id="f26-subject"
            type="text"
            required
            maxLength={240}
            value={form.subject}
            onChange={(e) => onChange({ ...form, subject: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <label htmlFor="f26-body-text" className={LABEL_CLASS}>
            Message Body
          </label>
          <textarea
            id="f26-body-text"
            rows={3}
            required
            value={form.bodyText}
            onChange={(e) => onChange({ ...form, bodyText: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f26-correlation-id" className={LABEL_CLASS}>
            Reply Correlation ID (optional)
          </label>
          <input
            id="f26-correlation-id"
            type="text"
            value={form.replyCorrelationId}
            onChange={(e) => onChange({ ...form, replyCorrelationId: e.target.value })}
            placeholder="Minimum 4 characters"
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f26-dkim-hex" className={LABEL_CLASS}>
            Inbound DKIM Signature Hex (optional)
          </label>
          <input
            id="f26-dkim-hex"
            type="text"
            value={form.inboundDkimSignatureHex}
            onChange={(e) => onChange({ ...form, inboundDkimSignatureHex: e.target.value })}
            placeholder="64-character hex digest"
            className={INPUT_CLASS}
          />
        </div>
      </div>
      <label className="flex items-center gap-2 text-xs text-slate-700">
        <input
          type="checkbox"
          checked={form.simulateRelayDegraded}
          onChange={(e) => onChange({ ...form, simulateRelayDegraded: e.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Simulate relay degraded state
      </label>
      <button
        type="submit"
        disabled={props.busy}
        className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
        Dispatch Email Edge Event
      </button>
    </form>
  );
}

function F27Form(props: {
  readonly form: F27FormState;
  readonly busy: boolean;
  readonly onChange: (next: F27FormState) => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const { form, onChange } = props;
  return (
    <form onSubmit={props.onSubmit} className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="f27-protocol" className={LABEL_CLASS}>
            Identity Protocol
          </label>
          <select
            id="f27-protocol"
            value={form.protocol}
            onChange={(e) => onChange({ ...form, protocol: e.target.value as F27FormState["protocol"] })}
            className={INPUT_CLASS}>
            <option value="scim2">scim2</option>
            <option value="saml2">saml2</option>
            <option value="oidc">oidc</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="f27-rebac-relation" className={LABEL_CLASS}>
            ReBAC Relation
          </label>
          <select
            id="f27-rebac-relation"
            value={form.rebacRelation}
            onChange={(e) =>
              onChange({ ...form, rebacRelation: e.target.value as F27FormState["rebacRelation"] })
            }
            className={INPUT_CLASS}>
            <option value="viewer">viewer</option>
            <option value="analyst">analyst</option>
            <option value="editor">editor</option>
            <option value="admin">admin</option>
            <option value="owner">owner</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="f27-scim-group" className={LABEL_CLASS}>
            SCIM Group ID
          </label>
          <input
            id="f27-scim-group"
            type="text"
            required
            value={form.scimGroupId}
            onChange={(e) => onChange({ ...form, scimGroupId: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f27-object-ref" className={LABEL_CLASS}>
            ReBAC Object Reference
          </label>
          <input
            id="f27-object-ref"
            type="text"
            required
            value={form.rebacObjectRef}
            onChange={(e) => onChange({ ...form, rebacObjectRef: e.target.value })}
            placeholder="workspace:default"
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f27-subject-ext" className={LABEL_CLASS}>
            Subject External ID
          </label>
          <input
            id="f27-subject-ext"
            type="text"
            required
            value={form.subjectExternalId}
            onChange={(e) => onChange({ ...form, subjectExternalId: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f27-signature-hex" className={LABEL_CLASS}>
            Assertion Signature Hex (optional)
          </label>
          <input
            id="f27-signature-hex"
            type="text"
            value={form.assertionSignatureHex}
            onChange={(e) => onChange({ ...form, assertionSignatureHex: e.target.value })}
            placeholder="64-character hex digest"
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <label htmlFor="f27-assertion" className={LABEL_CLASS}>
            Assertion Token / Payload
          </label>
          <input
            id="f27-assertion"
            type="text"
            required
            value={form.assertionPayload}
            onChange={(e) => onChange({ ...form, assertionPayload: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
      </div>
      <label className="flex items-center gap-2 text-xs text-slate-700">
        <input
          type="checkbox"
          checked={form.requireSignedAssertion}
          onChange={(e) => onChange({ ...form, requireSignedAssertion: e.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Require signed assertion verification
      </label>
      <button
        type="submit"
        disabled={props.busy}
        className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
        Sync Identity &amp; Append Audit Log
      </button>
    </form>
  );
}

function F28EdgeRow(props: {
  readonly edge: F28EdgeDraft;
  readonly canRemove: boolean;
  readonly onUpdate: (edgeId: string, patch: Partial<F28EdgeDraft>) => void;
  readonly onRemove: (edgeId: string) => void;
}) {
  const { edge } = props;
  return (
    <div className="grid grid-cols-1 gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-12">
      <div className="sm:col-span-5">
        <label htmlFor={`${edge.id}-target`} className={LABEL_CLASS}>
          Target Entity Key
        </label>
        <input
          id={`${edge.id}-target`}
          type="text"
          required
          value={edge.targetEntityKey}
          onChange={(e) => props.onUpdate(edge.id, { targetEntityKey: e.target.value })}
          className={INPUT_CLASS}
        />
      </div>
      <div className="sm:col-span-4">
        <label htmlFor={`${edge.id}-relation`} className={LABEL_CLASS}>
          Relation
        </label>
        <input
          id={`${edge.id}-relation`}
          type="text"
          required
          value={edge.relation}
          onChange={(e) => props.onUpdate(edge.id, { relation: e.target.value })}
          className={INPUT_CLASS}
        />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor={`${edge.id}-weight`} className={LABEL_CLASS}>
          Weight
        </label>
        <input
          id={`${edge.id}-weight`}
          type="number"
          min="0"
          max="1"
          step="0.05"
          required
          value={edge.weight}
          onChange={(e) => props.onUpdate(edge.id, { weight: e.target.value })}
          className={INPUT_CLASS}
        />
      </div>
      <div className="flex items-end sm:col-span-1">
        <button
          type="button"
          disabled={!props.canRemove}
          onClick={() => props.onRemove(edge.id)}
          className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 text-xs text-slate-600 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40">
          Remove
        </button>
      </div>
    </div>
  );
}

function F28Form(props: {
  readonly form: F28FormState;
  readonly busy: boolean;
  readonly onChange: (next: F28FormState) => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const { form, onChange } = props;

  const handleAddEdge = () => {
    const nextEdge: F28EdgeDraft = {
      id: `edge-${crypto.randomUUID().slice(0, 8)}`,
      targetEntityKey: "",
      relation: "related_to",
      weight: "0.8",
    };
    onChange({ ...form, edges: [...form.edges, nextEdge] });
  };

  const handleUpdateEdge = (edgeId: string, patch: Partial<F28EdgeDraft>) => {
    const updated = form.edges.map((edge) => (edge.id === edgeId ? { ...edge, ...patch } : edge));
    onChange({ ...form, edges: updated });
  };

  const handleRemoveEdge = (edgeId: string) => {
    if (form.edges.length <= 1) {
      return;
    }
    onChange({ ...form, edges: form.edges.filter((edge) => edge.id !== edgeId) });
  };

  return (
    <form onSubmit={props.onSubmit} className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="f28-source-doc" className={LABEL_CLASS}>
            Source Document ID
          </label>
          <input
            id="f28-source-doc"
            type="text"
            required
            value={form.sourceDocumentId}
            onChange={(e) => onChange({ ...form, sourceDocumentId: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f28-entity-key" className={LABEL_CLASS}>
            Entity Key
          </label>
          <input
            id="f28-entity-key"
            type="text"
            required
            value={form.entityKey}
            onChange={(e) => onChange({ ...form, entityKey: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f28-entity-type" className={LABEL_CLASS}>
            Entity Type
          </label>
          <select
            id="f28-entity-type"
            value={form.entityType}
            onChange={(e) => onChange({ ...form, entityType: e.target.value as F28FormState["entityType"] })}
            className={INPUT_CLASS}>
            <option value="organization">organization</option>
            <option value="workflow">workflow</option>
            <option value="form">form</option>
            <option value="person">person</option>
            <option value="concept">concept</option>
            <option value="policy">policy</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="f28-hop-depth" className={LABEL_CLASS}>
            Hop Depth
          </label>
          <select
            id="f28-hop-depth"
            value={form.hopDepth}
            onChange={(e) => onChange({ ...form, hopDepth: e.target.value as F28FormState["hopDepth"] })}
            className={INPUT_CLASS}>
            <option value="1">1 hop</option>
            <option value="2">2 hops</option>
          </select>
        </div>
        <div className="space-y-1 md:col-span-2">
          <label htmlFor="f28-query-text" className={LABEL_CLASS}>
            Enrichment Query Text
          </label>
          <input
            id="f28-query-text"
            type="text"
            required
            value={form.queryText}
            onChange={(e) => onChange({ ...form, queryText: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className={LABEL_CLASS}>Graph Neighbor Edges ({form.edges.length})</p>
          <button
            type="button"
            onClick={handleAddEdge}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
            Add Edge
          </button>
        </div>
        {form.edges.map((edge) => (
          <F28EdgeRow
            key={edge.id}
            edge={edge}
            canRemove={form.edges.length > 1}
            onUpdate={handleUpdateEdge}
            onRemove={handleRemoveEdge}
          />
        ))}
      </div>

      <label className="flex items-center gap-2 text-xs text-slate-700">
        <input
          type="checkbox"
          checked={form.simulateGraphDegraded}
          onChange={(e) => onChange({ ...form, simulateGraphDegraded: e.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Simulate graph engine degraded fallback
      </label>
      <button
        type="submit"
        disabled={props.busy}
        className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
        Run Multi-Hop Enrichment
      </button>
    </form>
  );
}

function F29Form(props: {
  readonly form: F29FormState;
  readonly busy: boolean;
  readonly onChange: (next: F29FormState) => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const { form, onChange } = props;
  return (
    <form onSubmit={props.onSubmit} className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="f29-mode" className={LABEL_CLASS}>
            Session Mode
          </label>
          <select
            id="f29-mode"
            value={form.mode}
            onChange={(e) => onChange({ ...form, mode: e.target.value as F29FormState["mode"] })}
            className={INPUT_CLASS}>
            <option value="voice_command">voice_command</option>
            <option value="multilingual_tts">multilingual_tts</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="f29-codec" className={LABEL_CLASS}>
            Audio Codec
          </label>
          <select
            id="f29-codec"
            value={form.codec}
            onChange={(e) => onChange({ ...form, codec: e.target.value as F29FormState["codec"] })}
            className={INPUT_CLASS}>
            <option value="opus_24k">opus_24k</option>
            <option value="pcm_16k">pcm_16k</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="f29-lang" className={LABEL_CLASS}>
            Language Code (BCP-47)
          </label>
          <input
            id="f29-lang"
            type="text"
            required
            value={form.languageCode}
            onChange={(e) => onChange({ ...form, languageCode: e.target.value })}
            placeholder="en-US"
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f29-voice" className={LABEL_CLASS}>
            Voice Profile
          </label>
          <input
            id="f29-voice"
            type="text"
            required
            value={form.voiceProfile}
            onChange={(e) => onChange({ ...form, voiceProfile: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f29-vad" className={LABEL_CLASS}>
            VAD Silence Threshold (ms)
          </label>
          <input
            id="f29-vad"
            type="number"
            min="100"
            max="2000"
            required
            value={form.vadSilenceThresholdMs}
            onChange={(e) => onChange({ ...form, vadSilenceThresholdMs: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <label htmlFor="f29-text" className={LABEL_CLASS}>
            Transcript or Speech Text
          </label>
          <textarea
            id="f29-text"
            rows={3}
            required
            value={form.transcriptOrText}
            onChange={(e) => onChange({ ...form, transcriptOrText: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
      </div>
      <label className="flex items-center gap-2 text-xs text-slate-700">
        <input
          type="checkbox"
          checked={form.simulateEngineDegraded}
          onChange={(e) => onChange({ ...form, simulateEngineDegraded: e.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Simulate audio engine degraded state
      </label>
      <button
        type="submit"
        disabled={props.busy}
        className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
        Submit Voice / TTS Session
      </button>
    </form>
  );
}

function F30LineRow(props: {
  readonly line: F30LineDraft;
  readonly index: number;
  readonly canRemove: boolean;
  readonly onUpdate: (lineId: string, text: string) => void;
  readonly onRemove: (lineId: string) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={props.line.id} className="sr-only">
        Extracted line {props.index + 1}
      </label>
      <input
        id={props.line.id}
        type="text"
        required
        value={props.line.text}
        onChange={(e) => props.onUpdate(props.line.id, e.target.value)}
        placeholder={`Line ${props.index + 1}`}
        className={INPUT_CLASS}
      />
      <button
        type="button"
        disabled={!props.canRemove}
        onClick={() => props.onRemove(props.line.id)}
        className="rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-600 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40">
        Remove
      </button>
    </div>
  );
}

function F30Form(props: {
  readonly form: F30FormState;
  readonly busy: boolean;
  readonly onChange: (next: F30FormState) => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const { form, onChange } = props;

  const handleAddLine = () => {
    const nextLine: F30LineDraft = {
      id: `line-${crypto.randomUUID().slice(0, 8)}`,
      text: "",
    };
    onChange({ ...form, extractedLines: [...form.extractedLines, nextLine] });
  };

  const handleUpdateLine = (lineId: string, text: string) => {
    const updated = form.extractedLines.map((line) => (line.id === lineId ? { ...line, text } : line));
    onChange({ ...form, extractedLines: updated });
  };

  const handleRemoveLine = (lineId: string) => {
    if (form.extractedLines.length <= 1) {
      return;
    }
    onChange({ ...form, extractedLines: form.extractedLines.filter((line) => line.id !== lineId) });
  };

  return (
    <form onSubmit={props.onSubmit} className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="f30-name" className={LABEL_CLASS}>
            Attachment Name
          </label>
          <input
            id="f30-name"
            type="text"
            required
            value={form.attachmentName}
            onChange={(e) => onChange({ ...form, attachmentName: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f30-mime" className={LABEL_CLASS}>
            MIME Type
          </label>
          <select
            id="f30-mime"
            value={form.mimeType}
            onChange={(e) => onChange({ ...form, mimeType: e.target.value as F30FormState["mimeType"] })}
            className={INPUT_CLASS}>
            <option value="application/pdf">application/pdf</option>
            <option value="image/png">image/png</option>
            <option value="image/jpeg">image/jpeg</option>
            <option value="image/webp">image/webp</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="f30-pages" className={LABEL_CLASS}>
            Page Count
          </label>
          <input
            id="f30-pages"
            type="number"
            min="1"
            max="100"
            required
            value={form.pageCount}
            onChange={(e) => onChange({ ...form, pageCount: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="f30-confidence" className={LABEL_CLASS}>
            Initial Confidence (0 to 1)
          </label>
          <input
            id="f30-confidence"
            type="number"
            min="0"
            max="1"
            step="0.01"
            required
            value={form.initialConfidence}
            onChange={(e) => onChange({ ...form, initialConfidence: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <label htmlFor="f30-base64" className={LABEL_CLASS}>
            Attachment Payload (Base64)
          </label>
          <input
            id="f30-base64"
            type="text"
            required
            value={form.payloadBase64}
            onChange={(e) => onChange({ ...form, payloadBase64: e.target.value })}
            className={INPUT_CLASS}
          />
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className={LABEL_CLASS}>Extracted Text Lines ({form.extractedLines.length})</p>
          <button
            type="button"
            onClick={handleAddLine}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
            Add Line
          </button>
        </div>
        {form.extractedLines.map((line, index) => (
          <F30LineRow
            key={line.id}
            line={line}
            index={index}
            canRemove={form.extractedLines.length > 1}
            onUpdate={handleUpdateLine}
            onRemove={handleRemoveLine}
          />
        ))}
      </div>

      <label className="flex items-center gap-2 text-xs text-slate-700">
        <input
          type="checkbox"
          checked={form.simulateGpuDegraded}
          onChange={(e) => onChange({ ...form, simulateGpuDegraded: e.target.checked })}
          className="h-4 w-4 rounded border-slate-300"
        />
        Simulate GPU OCR degraded state
      </label>
      <button
        type="submit"
        disabled={props.busy}
        className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
        Ingest Attachment &amp; Run OCR
      </button>
    </form>
  );
}

function buildF26Payload(form: F26FormState): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    direction: form.direction,
    senderDomain: form.senderDomain.trim(),
    recipientEmail: form.recipientEmail.trim(),
    subject: form.subject.trim(),
    bodyText: form.bodyText,
    mtaStsPolicyMode: form.mtaStsPolicyMode,
    simulateRelayDegraded: form.simulateRelayDegraded,
  };
  if (form.replyCorrelationId.trim().length > 0) {
    payload.replyCorrelationId = form.replyCorrelationId.trim();
  }
  if (form.inboundDkimSignatureHex.trim().length > 0) {
    payload.inboundDkimSignatureHex = form.inboundDkimSignatureHex.trim();
  }
  return payload;
}

function buildF27Payload(form: F27FormState): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    protocol: form.protocol,
    scimGroupId: form.scimGroupId.trim(),
    rebacObjectRef: form.rebacObjectRef.trim(),
    rebacRelation: form.rebacRelation,
    subjectExternalId: form.subjectExternalId.trim(),
    assertionPayload: form.assertionPayload,
    requireSignedAssertion: form.requireSignedAssertion,
  };
  if (form.assertionSignatureHex.trim().length > 0) {
    payload.assertionSignatureHex = form.assertionSignatureHex.trim();
  }
  return payload;
}

function buildF28Payload(form: F28FormState): Record<string, unknown> {
  return {
    sourceDocumentId: form.sourceDocumentId.trim(),
    entityKey: form.entityKey.trim(),
    entityType: form.entityType,
    queryText: form.queryText.trim(),
    hopDepth: Number(form.hopDepth),
    edges: form.edges.map((edge) => ({
      targetEntityKey: edge.targetEntityKey.trim(),
      relation: edge.relation.trim(),
      weight: Number(edge.weight),
    })),
    simulateGraphDegraded: form.simulateGraphDegraded,
  };
}

function buildF29Payload(form: F29FormState): Record<string, unknown> {
  return {
    mode: form.mode,
    languageCode: form.languageCode.trim(),
    voiceProfile: form.voiceProfile.trim(),
    codec: form.codec,
    transcriptOrText: form.transcriptOrText,
    vadSilenceThresholdMs: Number(form.vadSilenceThresholdMs),
    simulateEngineDegraded: form.simulateEngineDegraded,
  };
}

function buildF30Payload(form: F30FormState): Record<string, unknown> {
  return {
    attachmentName: form.attachmentName.trim(),
    mimeType: form.mimeType,
    payloadBase64: form.payloadBase64.trim(),
    pageCount: Number(form.pageCount),
    extractedLines: form.extractedLines.map((line) => line.text.trim()).filter((line) => line.length > 0),
    initialConfidence: Number(form.initialConfidence),
    simulateGpuDegraded: form.simulateGpuDegraded,
  };
}

function EmptyRowsState(props: { readonly label: string }) {
  return (
    <div className="rounded-md border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">
      No matching {props.label} records found. Submit a new operation or clear the filter.
    </div>
  );
}

function F26Table(props: { readonly items: readonly F26Record[]; readonly onDismiss: (id: string) => void }) {
  if (props.items.length === 0) {
    return <EmptyRowsState label="email edge" />;
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            <th className="px-3 py-2 font-medium">Subject</th>
            <th className="px-3 py-2 font-medium">Direction</th>
            <th className="px-3 py-2 font-medium">Route</th>
            <th className="px-3 py-2 font-medium">MTA-STS</th>
            <th className="px-3 py-2 font-medium">Latency</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">Created</th>
            <th className="px-3 py-2 text-right font-medium">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">
          {props.items.map((item) => (
            <tr key={item.id}>
              <td className="px-3 py-2 font-medium text-slate-900">{item.subject}</td>
              <td className="px-3 py-2 text-slate-600">{item.direction}</td>
              <td className="px-3 py-2 text-slate-600">
                {item.senderDomain} → {item.recipientEmail}
              </td>
              <td className="px-3 py-2 text-slate-600">{item.mtaStsPolicyMode}</td>
              <td className="px-3 py-2 text-slate-600">{item.enqueueLatencyMs} ms</td>
              <td className="px-3 py-2">
                <StatusPill value={item.status} />
              </td>
              <td className="px-3 py-2 text-slate-500">{formatTimestamp(item.createdAt)}</td>
              <td className="px-3 py-2 text-right">
                <button
                  type="button"
                  onClick={() => props.onDismiss(item.id)}
                  className="text-xs font-medium text-rose-600 hover:text-rose-800">
                  Dismiss
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function F27Table(props: { readonly items: readonly F27Record[]; readonly onDismiss: (id: string) => void }) {
  if (props.items.length === 0) {
    return <EmptyRowsState label="SSO / SCIM audit" />;
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            <th className="px-3 py-2 font-medium">Protocol</th>
            <th className="px-3 py-2 font-medium">Group / Subject</th>
            <th className="px-3 py-2 font-medium">ReBAC Binding</th>
            <th className="px-3 py-2 font-medium">Audit Hash</th>
            <th className="px-3 py-2 font-medium">Latency</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">Created</th>
            <th className="px-3 py-2 text-right font-medium">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">
          {props.items.map((item) => (
            <tr key={item.id}>
              <td className="px-3 py-2 font-medium text-slate-900 uppercase">{item.protocol}</td>
              <td className="px-3 py-2 text-slate-600">
                {item.scimGroupId} / {item.subjectExternalId}
              </td>
              <td className="px-3 py-2 text-slate-600">
                {item.rebacObjectRef} ({item.rebacRelation})
              </td>
              <td className="px-3 py-2 font-mono text-slate-500">{item.auditEntryHashHex.slice(0, 12)}…</td>
              <td className="px-3 py-2 text-slate-600">{item.propagationMs} ms</td>
              <td className="px-3 py-2">
                <StatusPill value={item.status} />
              </td>
              <td className="px-3 py-2 text-slate-500">{formatTimestamp(item.createdAt)}</td>
              <td className="px-3 py-2 text-right">
                <button
                  type="button"
                  onClick={() => props.onDismiss(item.id)}
                  className="text-xs font-medium text-rose-600 hover:text-rose-800">
                  Dismiss
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function F28Table(props: { readonly items: readonly F28Record[]; readonly onDismiss: (id: string) => void }) {
  if (props.items.length === 0) {
    return <EmptyRowsState label="LightRAG graph" />;
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            <th className="px-3 py-2 font-medium">Entity Key</th>
            <th className="px-3 py-2 font-medium">Type</th>
            <th className="px-3 py-2 font-medium">Source Doc</th>
            <th className="px-3 py-2 font-medium">Hops / Edges</th>
            <th className="px-3 py-2 font-medium">Latency</th>
            <th className="px-3 py-2 font-medium">Mode</th>
            <th className="px-3 py-2 font-medium">Created</th>
            <th className="px-3 py-2 text-right font-medium">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">
          {props.items.map((item) => (
            <tr key={item.id}>
              <td className="px-3 py-2 font-medium text-slate-900">{item.entityKey}</td>
              <td className="px-3 py-2 text-slate-600">{item.entityType}</td>
              <td className="px-3 py-2 text-slate-600">{item.sourceDocumentId}</td>
              <td className="px-3 py-2 text-slate-600">
                {item.hopDepth} / {Array.isArray(item.neighborsJson) ? item.neighborsJson.length : 0}
              </td>
              <td className="px-3 py-2 text-slate-600">{item.queryLatencyMs} ms</td>
              <td className="px-3 py-2">
                <StatusPill value={item.degradedFallback ? "degraded_fallback" : item.retrievalMode} />
              </td>
              <td className="px-3 py-2 text-slate-500">{formatTimestamp(item.createdAt)}</td>
              <td className="px-3 py-2 text-right">
                <button
                  type="button"
                  onClick={() => props.onDismiss(item.id)}
                  className="text-xs font-medium text-rose-600 hover:text-rose-800">
                  Dismiss
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function F29Table(props: { readonly items: readonly F29Record[]; readonly onDismiss: (id: string) => void }) {
  if (props.items.length === 0) {
    return <EmptyRowsState label="voice & TTS" />;
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            <th className="px-3 py-2 font-medium">Mode</th>
            <th className="px-3 py-2 font-medium">Language</th>
            <th className="px-3 py-2 font-medium">Voice / Codec</th>
            <th className="px-3 py-2 font-medium">Intent</th>
            <th className="px-3 py-2 font-medium">TTFA</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">Created</th>
            <th className="px-3 py-2 text-right font-medium">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">
          {props.items.map((item) => (
            <tr key={item.id}>
              <td className="px-3 py-2 font-medium text-slate-900">{item.mode}</td>
              <td className="px-3 py-2 text-slate-600">{item.languageCode}</td>
              <td className="px-3 py-2 text-slate-600">
                {item.voiceProfile} ({item.codec})
              </td>
              <td className="px-3 py-2 text-slate-600">{item.commandIntent ?? "—"}</td>
              <td className="px-3 py-2 text-slate-600">{item.ttfaLatencyMs} ms</td>
              <td className="px-3 py-2">
                <StatusPill value={item.status} />
              </td>
              <td className="px-3 py-2 text-slate-500">{formatTimestamp(item.createdAt)}</td>
              <td className="px-3 py-2 text-right">
                <button
                  type="button"
                  onClick={() => props.onDismiss(item.id)}
                  className="text-xs font-medium text-rose-600 hover:text-rose-800">
                  Dismiss
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function F30Table(props: { readonly items: readonly F30Record[]; readonly onDismiss: (id: string) => void }) {
  if (props.items.length === 0) {
    return <EmptyRowsState label="OCR extraction" />;
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            <th className="px-3 py-2 font-medium">Attachment</th>
            <th className="px-3 py-2 font-medium">MIME / Pages</th>
            <th className="px-3 py-2 font-medium">Engine Tier</th>
            <th className="px-3 py-2 font-medium">Confidence</th>
            <th className="px-3 py-2 font-medium">Latency/Page</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">Created</th>
            <th className="px-3 py-2 text-right font-medium">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">
          {props.items.map((item) => (
            <tr key={item.id}>
              <td className="px-3 py-2 font-medium text-slate-900">{item.attachmentName}</td>
              <td className="px-3 py-2 text-slate-600">
                {item.mimeType} ({item.pageCount}p)
              </td>
              <td className="px-3 py-2 text-slate-600">{item.ocrEngineTier}</td>
              <td className="px-3 py-2 text-slate-600">{Math.round(item.confidenceScore * 100)}%</td>
              <td className="px-3 py-2 text-slate-600">{item.perPageLatencyMs} ms</td>
              <td className="px-3 py-2">
                <StatusPill value={item.status} />
              </td>
              <td className="px-3 py-2 text-slate-500">{formatTimestamp(item.createdAt)}</td>
              <td className="px-3 py-2 text-right">
                <button
                  type="button"
                  onClick={() => props.onDismiss(item.id)}
                  className="text-xs font-medium text-rose-600 hover:text-rose-800">
                  Dismiss
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Batch6OperationsPanel(props: Batch6OperationsPanelProps) {
  const { workspaceId } = props;
  const [activeTab, setActiveTab] = useState<FeatureTabKey>("f26");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [statusMessage, setStatusMessage] = useState<string>("Ready");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);

  const [f26Form, setF26Form] = useState<F26FormState>(INITIAL_F26_FORM);
  const [f27Form, setF27Form] = useState<F27FormState>(INITIAL_F27_FORM);
  const [f28Form, setF28Form] = useState<F28FormState>(INITIAL_F28_FORM);
  const [f29Form, setF29Form] = useState<F29FormState>(INITIAL_F29_FORM);
  const [f30Form, setF30Form] = useState<F30FormState>(INITIAL_F30_FORM);

  const [f26Items, setF26Items] = useState<readonly F26Record[]>([]);
  const [f27Items, setF27Items] = useState<readonly F27Record[]>([]);
  const [f28Items, setF28Items] = useState<readonly F28Record[]>([]);
  const [f29Items, setF29Items] = useState<readonly F29Record[]>([]);
  const [f30Items, setF30Items] = useState<readonly F30Record[]>([]);

  const currentTab = getTabMeta(activeTab);

  const storeRecordsForTab = useCallback((tabKey: FeatureTabKey, payload: unknown) => {
    if (tabKey === "f26") {
      setF26Items(readRecords<F26Record>(payload));
      return;
    }
    if (tabKey === "f27") {
      setF27Items(readRecords<F27Record>(payload));
      return;
    }
    if (tabKey === "f28") {
      setF28Items(readRecords<F28Record>(payload));
      return;
    }
    if (tabKey === "f29") {
      setF29Items(readRecords<F29Record>(payload));
      return;
    }
    setF30Items(readRecords<F30Record>(payload));
  }, []);

  const loadTabRecords = useCallback(
    async (tabKey: FeatureTabKey) => {
      const meta = getTabMeta(tabKey);
      setBusy(true);
      setErrorMessage("");
      setStatusMessage(`Loading ${meta.code} records...`);
      try {
        const response = await fetch(`/api/v2/fmgmake/${meta.slug}?limit=25`, {
          method: "GET",
          credentials: "include",
          headers: buildRequestHeaders(workspaceId, false),
        });
        const data: unknown = await response.json();
        if (!response.ok) {
          const message = extractErrorMessage(
            data,
            `GET ${meta.slug} failed (HTTP ${String(response.status)})`
          );
          setErrorMessage(message);
          setStatusMessage(message);
          return;
        }
        storeRecordsForTab(tabKey, data);
        setStatusMessage(`Loaded ${meta.code} records (HTTP ${String(response.status)})`);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to load records";
        setErrorMessage(message);
        setStatusMessage(message);
      } finally {
        setBusy(false);
      }
    },
    [storeRecordsForTab, workspaceId]
  );

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      void loadTabRecords(activeTab);
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [activeTab, loadTabRecords]);

  const submitPayload = useCallback(
    async (tabKey: FeatureTabKey, payload: Record<string, unknown>) => {
      const meta = getTabMeta(tabKey);
      setBusy(true);
      setErrorMessage("");
      setStatusMessage(`Submitting ${meta.code} operation...`);
      try {
        const response = await fetch(`/api/v2/fmgmake/${meta.slug}`, {
          method: "POST",
          credentials: "include",
          headers: buildRequestHeaders(workspaceId, true),
          body: JSON.stringify(payload),
        });
        const data: unknown = await response.json();
        if (!response.ok) {
          const message = extractErrorMessage(
            data,
            `POST ${meta.slug} failed (HTTP ${String(response.status)})`
          );
          setErrorMessage(message);
          setStatusMessage(message);
          return;
        }
        setStatusMessage(`Submitted ${meta.code} successfully (HTTP ${String(response.status)})`);
        await loadTabRecords(tabKey);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Operation request failed";
        setErrorMessage(message);
        setStatusMessage(message);
      } finally {
        setBusy(false);
      }
    },
    [loadTabRecords, workspaceId]
  );

  const handleSelectTab = (nextKey: FeatureTabKey) => {
    setActiveTab(nextKey);
    setSearchQuery("");
    setStatusFilter("all");
    setErrorMessage("");
  };

  const handleDismiss = (tabKey: FeatureTabKey, id: string) => {
    if (tabKey === "f26") {
      setF26Items((prev) => prev.filter((item) => item.id !== id));
    } else if (tabKey === "f27") {
      setF27Items((prev) => prev.filter((item) => item.id !== id));
    } else if (tabKey === "f28") {
      setF28Items((prev) => prev.filter((item) => item.id !== id));
    } else if (tabKey === "f29") {
      setF29Items((prev) => prev.filter((item) => item.id !== id));
    } else {
      setF30Items((prev) => prev.filter((item) => item.id !== id));
    }
    setStatusMessage(`Dismissed record ${id.slice(0, 8)} from current view.`);
  };

  const filteredF26 = useMemo(
    () =>
      f26Items.filter((item) => {
        const statusOk = statusFilter === "all" || item.status.toLowerCase() === statusFilter;
        return (
          statusOk &&
          matchesSearch([item.subject, item.senderDomain, item.recipientEmail, item.direction], searchQuery)
        );
      }),
    [f26Items, searchQuery, statusFilter]
  );

  const filteredF27 = useMemo(
    () =>
      f27Items.filter((item) => {
        const statusOk = statusFilter === "all" || item.status.toLowerCase() === statusFilter;
        return (
          statusOk &&
          matchesSearch(
            [item.protocol, item.scimGroupId, item.subjectExternalId, item.rebacObjectRef],
            searchQuery
          )
        );
      }),
    [f27Items, searchQuery, statusFilter]
  );

  const filteredF28 = useMemo(
    () =>
      f28Items.filter((item) => {
        const modeValue = item.degradedFallback ? "degraded_fallback" : item.retrievalMode;
        const statusOk = statusFilter === "all" || modeValue.toLowerCase() === statusFilter;
        return (
          statusOk &&
          matchesSearch([item.entityKey, item.entityType, item.sourceDocumentId, modeValue], searchQuery)
        );
      }),
    [f28Items, searchQuery, statusFilter]
  );

  const filteredF29 = useMemo(
    () =>
      f29Items.filter((item) => {
        const statusOk = statusFilter === "all" || item.status.toLowerCase() === statusFilter;
        return (
          statusOk &&
          matchesSearch(
            [item.mode, item.languageCode, item.voiceProfile, item.commandIntent ?? ""],
            searchQuery
          )
        );
      }),
    [f29Items, searchQuery, statusFilter]
  );

  const filteredF30 = useMemo(
    () =>
      f30Items.filter((item) => {
        const statusOk = statusFilter === "all" || item.status.toLowerCase() === statusFilter;
        return (
          statusOk &&
          matchesSearch([item.attachmentName, item.mimeType, item.ocrEngineTier, item.status], searchQuery)
        );
      }),
    [f30Items, searchQuery, statusFilter]
  );

  const availableStatuses = useMemo(() => {
    const set = new Set<string>();
    if (activeTab === "f26") {
      f26Items.forEach((item) => set.add(item.status.toLowerCase()));
    } else if (activeTab === "f27") {
      f27Items.forEach((item) => set.add(item.status.toLowerCase()));
    } else if (activeTab === "f28") {
      f28Items.forEach((item) =>
        set.add((item.degradedFallback ? "degraded_fallback" : item.retrievalMode).toLowerCase())
      );
    } else if (activeTab === "f29") {
      f29Items.forEach((item) => set.add(item.status.toLowerCase()));
    } else {
      f30Items.forEach((item) => set.add(item.status.toLowerCase()));
    }
    return Array.from(set).sort();
  }, [activeTab, f26Items, f27Items, f28Items, f29Items, f30Items]);

  const kpiCards = useMemo<readonly KpiCardData[]>(() => {
    const slaHint = `Target SLA: ${currentTab.slaMs} ms`;
    if (activeTab === "f26") {
      const enforceCount = f26Items.filter((item) => item.mtaStsPolicyMode === "enforce").length;
      return [
        { label: "Total Dispatches", value: String(f26Items.length), hint: "Loaded from tenant log" },
        { label: "MTA-STS Enforced", value: String(enforceCount), hint: "Strict transport policy" },
        {
          label: "Avg Enqueue Latency",
          value: computeAverage(f26Items.map((i) => i.enqueueLatencyMs)),
          hint: slaHint,
        },
        { label: "Visible Rows", value: String(filteredF26.length), hint: "After active filters" },
      ];
    }
    if (activeTab === "f27") {
      const scimCount = f27Items.filter((item) => item.protocol === "scim2").length;
      return [
        { label: "Audit Entries", value: String(f27Items.length), hint: "Hash-chained identity log" },
        { label: "SCIM2 Syncs", value: String(scimCount), hint: "Directory provisioning events" },
        {
          label: "Avg Propagation",
          value: computeAverage(f27Items.map((i) => i.propagationMs)),
          hint: slaHint,
        },
        { label: "Visible Rows", value: String(filteredF27.length), hint: "After active filters" },
      ];
    }
    if (activeTab === "f28") {
      const fallbackCount = f28Items.filter((item) => item.degradedFallback).length;
      return [
        { label: "Indexed Entities", value: String(f28Items.length), hint: "Multi-hop graph records" },
        { label: "Degraded Fallbacks", value: String(fallbackCount), hint: "Resilient query fallback" },
        {
          label: "Avg Query Latency",
          value: computeAverage(f28Items.map((i) => i.queryLatencyMs)),
          hint: slaHint,
        },
        { label: "Visible Rows", value: String(filteredF28.length), hint: "After active filters" },
      ];
    }
    if (activeTab === "f29") {
      const intentCount = f29Items.filter((item) => Boolean(item.commandIntent)).length;
      return [
        { label: "Audio Sessions", value: String(f29Items.length), hint: "TTS & voice command runs" },
        { label: "Detected Intents", value: String(intentCount), hint: "Voice command matches" },
        {
          label: "Avg TTFA Latency",
          value: computeAverage(f29Items.map((i) => i.ttfaLatencyMs)),
          hint: slaHint,
        },
        { label: "Visible Rows", value: String(filteredF29.length), hint: "After active filters" },
      ];
    }
    const avgConfidence =
      f30Items.length === 0
        ? "0%"
        : `${Math.round((f30Items.reduce((acc, item) => acc + item.confidenceScore, 0) / f30Items.length) * 100)}%`;
    return [
      { label: "OCR Jobs", value: String(f30Items.length), hint: "Attachment extraction runs" },
      { label: "Avg Confidence", value: avgConfidence, hint: "Mean extraction quality" },
      {
        label: "Avg Latency/Page",
        value: computeAverage(f30Items.map((i) => i.perPageLatencyMs)),
        hint: slaHint,
      },
      { label: "Visible Rows", value: String(filteredF30.length), hint: "After active filters" },
    ];
  }, [
    activeTab,
    currentTab.slaMs,
    f26Items,
    f27Items,
    f28Items,
    f29Items,
    f30Items,
    filteredF26.length,
    filteredF27.length,
    filteredF28.length,
    filteredF29.length,
    filteredF30.length,
  ]);

  const handleF26Submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitPayload("f26", buildF26Payload(f26Form));
  };
  const handleF27Submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitPayload("f27", buildF27Payload(f27Form));
  };
  const handleF28Submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitPayload("f28", buildF28Payload(f28Form));
  };
  const handleF29Submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitPayload("f29", buildF29Payload(f29Form));
  };
  const handleF30Submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitPayload("f30", buildF30Payload(f30Form));
  };

  return (
    <section className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <p className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
            FMGMake Batch 6 · Workspace {workspaceId}
          </p>
          <h1 className="text-2xl font-semibold text-slate-900">
            {currentTab.code}: {currentTab.label}
          </h1>
          <p className="text-sm text-slate-600">{currentTab.description}</p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void loadTabRecords(activeTab)}
          className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 shadow-sm hover:bg-slate-50 disabled:opacity-50">
          {busy ? "Refreshing..." : "Refresh"}
        </button>
      </header>

      <div role="tablist" aria-label="Batch 6 Operations" className="flex flex-wrap gap-2">
        {FEATURE_TABS.map((tab) => {
          const isSelected = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => handleSelectTab(tab.key)}
              className={
                isSelected
                  ? "rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white shadow-sm"
                  : "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
              }>
              {tab.code} · {tab.label}
            </button>
          );
        })}
      </div>

      <KpiGrid cards={kpiCards} />

      <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-col gap-1 border-b border-slate-100 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-semibold text-slate-900">Create {currentTab.label} Operation</h2>
          <code className="text-xs text-slate-500">/api/v2/fmgmake/{currentTab.slug}</code>
        </div>

        {activeTab === "f26" && (
          <F26Form form={f26Form} busy={busy} onChange={setF26Form} onSubmit={handleF26Submit} />
        )}
        {activeTab === "f27" && (
          <F27Form form={f27Form} busy={busy} onChange={setF27Form} onSubmit={handleF27Submit} />
        )}
        {activeTab === "f28" && (
          <F28Form form={f28Form} busy={busy} onChange={setF28Form} onSubmit={handleF28Submit} />
        )}
        {activeTab === "f29" && (
          <F29Form form={f29Form} busy={busy} onChange={setF29Form} onSubmit={handleF29Submit} />
        )}
        {activeTab === "f30" && (
          <F30Form form={f30Form} busy={busy} onChange={setF30Form} onSubmit={handleF30Submit} />
        )}

        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
          <output className="text-xs text-slate-600">{statusMessage}</output>
          {errorMessage.length > 0 && (
            <span className="rounded bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">
              {errorMessage}
            </span>
          )}
        </div>
      </div>

      <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-semibold text-slate-900">Recent {currentTab.label} Records</h2>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <label htmlFor="batch6-search" className="sr-only">
              Search records
            </label>
            <input
              id="batch6-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search records..."
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
            <label htmlFor="batch6-status-filter" className="sr-only">
              Filter by status
            </label>
            <select
              id="batch6-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none">
              <option value="all">All statuses</option>
              {availableStatuses.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </div>
        </div>

        {activeTab === "f26" && <F26Table items={filteredF26} onDismiss={(id) => handleDismiss("f26", id)} />}
        {activeTab === "f27" && <F27Table items={filteredF27} onDismiss={(id) => handleDismiss("f27", id)} />}
        {activeTab === "f28" && <F28Table items={filteredF28} onDismiss={(id) => handleDismiss("f28", id)} />}
        {activeTab === "f29" && <F29Table items={filteredF29} onDismiss={(id) => handleDismiss("f29", id)} />}
        {activeTab === "f30" && <F30Table items={filteredF30} onDismiss={(id) => handleDismiss("f30", id)} />}
      </div>
    </section>
  );
}
