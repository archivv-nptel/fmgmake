import React from "react";
import {
  type Batch1ModuleStatus,
  Batch1OperationsPanel,
} from "../../../../../modules/fmgmake/f01/Batch1OperationsPanel";

interface Batch1WorkspacePageProps {
  readonly params: Promise<{ workspaceId: string }>;
}

const BATCH1_MODULES: readonly Batch1ModuleStatus[] = [
  {
    featureId: "R22-F01",
    tab: "rebac",
    title: "ReBAC Authorization",
    endpoint: "/api/v2/fmgmake/rebac",
    summary: "Prisma-backed relation tuples with WebCrypto HMAC-SHA256 ZedTokens.",
    healthy: true,
    activeCount: 1,
  },
  {
    featureId: "R22-F02",
    tab: "micro-surveys",
    title: "Micro-Surveys Engine",
    endpoint: "/api/v2/fmgmake/micro-surveys",
    summary: "Wildcard route targeting with persistent exposure cooldowns.",
    healthy: true,
    activeCount: 1,
  },
  {
    featureId: "R22-F03",
    tab: "probing",
    title: "AI Probing Sessions",
    endpoint: "/api/v2/fmgmake/probing",
    summary: "Per-tenant degraded mode isolation with 409 optimistic version locking.",
    healthy: true,
    activeCount: 1,
  },
  {
    featureId: "R22-F04",
    tab: "sentiment",
    title: "Sentiment Clustering",
    endpoint: "/api/v2/fmgmake/sentiment",
    summary: "Cascading response purge on cluster deletion with server-measured latency.",
    healthy: true,
    activeCount: 1,
  },
  {
    featureId: "R22-F05",
    tab: "branching",
    title: "Branching DAGs",
    endpoint: "/api/v2/fmgmake/branching",
    summary: "Kahn cycle rejection, composite tenant keys, and HMAC-SHA256 hidden fields.",
    healthy: true,
    activeCount: 1,
  },
];

export default async function FmgMakeBatch1Page({
  params,
}: Batch1WorkspacePageProps): Promise<React.ReactElement> {
  const { workspaceId } = await params;
  return (
    <main>
      <Batch1OperationsPanel tenantId={workspaceId} modules={BATCH1_MODULES} />
    </main>
  );
}
