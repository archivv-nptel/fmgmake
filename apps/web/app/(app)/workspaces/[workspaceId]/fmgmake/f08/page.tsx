import React from "react";
import {
  type Batch2ModuleStatus,
  Batch2OperationsPanel,
} from "../../../../../modules/fmgmake/f08/Batch2OperationsPanel";

interface Batch2WorkspacePageProps {
  readonly params: Promise<{ workspaceId: string }>;
}

const BATCH2_MODULES: readonly Batch2ModuleStatus[] = [
  {
    featureId: "R22-F06",
    tab: "amp-polls",
    title: "AMP-for-Email Polls",
    endpoint: "/api/v2/fmgmake/amp-polls",
    summary: "HMAC-SHA256 vote tokens, AMP CORS origin validation, and idempotent voting.",
    healthy: true,
  },
  {
    featureId: "R22-F07",
    tab: "consent-forms",
    title: "HIPAA/GDPR Consent Forms",
    endpoint: "/api/v2/fmgmake/consent-forms",
    summary: "AES-256-GCM encrypted zero-PII consent vault with HMAC-SHA256 audit checksums.",
    healthy: true,
  },
  {
    featureId: "R22-F08",
    tab: "webhooks",
    title: "Webhook & R03 Automation",
    endpoint: "/api/v2/fmgmake/webhooks",
    summary: "Encrypted secrets at rest (zero plaintext leak), HMAC-SHA256 signing, per-tenant isolation.",
    healthy: true,
  },
  {
    featureId: "R22-F09",
    tab: "rebac-isolation",
    title: "ReBAC Tenant Isolation",
    endpoint: "/api/v2/fmgmake/rebac-isolation",
    summary: "Per-tenant sliding-window circuit breakers, rate limits, and transactional outbox replay.",
    healthy: true,
  },
  {
    featureId: "R22-F10",
    tab: "ai-router",
    title: "R38 AI Router & DLP",
    endpoint: "/api/v2/fmgmake/ai-router",
    summary: "PII DLP redaction, Pareto routing, and immutable token-budget accounting on DELETE.",
    healthy: true,
  },
];

export default async function FmgMakeBatch2Page({
  params,
}: Batch2WorkspacePageProps): Promise<React.ReactElement> {
  const { workspaceId } = await params;
  return (
    <main>
      <Batch2OperationsPanel tenantId={workspaceId} modules={BATCH2_MODULES} />
    </main>
  );
}
