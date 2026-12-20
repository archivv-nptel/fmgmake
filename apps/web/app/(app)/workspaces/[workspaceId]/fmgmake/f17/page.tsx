import React from "react";
import {
  type Batch4ModuleStatus,
  Batch4OperationsPanel,
} from "../../../../../modules/fmgmake/f17/Batch4OperationsPanel";

interface Batch4WorkspacePageProps {
  readonly params: Promise<{ workspaceId: string }>;
}

const BATCH4_MODULES: readonly Batch4ModuleStatus[] = [
  {
    featureId: "R22-F16",
    tab: "sdk-grants",
    title: "Frozen v1.0 OpenAPI/gRPC & SDKs",
    endpoint: "/api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks",
    summary: "SHA-256 hashed scoped API key grants, revocation, and frozen v1.0 typed SDK manifests.",
    healthy: true,
  },
  {
    featureId: "R22-F17",
    tab: "storage-partition",
    title: "Postgres/Object-Store Partitioning",
    endpoint: "/api/v2/fmgmake/postgres-object-store-partitioning-backup",
    summary: "Deterministic tenant-hash + time-range partitioning and HMAC-SHA256 backup catalog.",
    healthy: true,
  },
  {
    featureId: "R22-F18",
    tab: "e2ee-vault",
    title: "R08 Zero-Knowledge E2EE Vault",
    endpoint: "/api/v2/fmgmake/r08-zero-knowledge-e2ee-sensitive-vault-mode",
    summary: "AES-256-GCM encrypted vault with Zanzibar relation checks and chained HMAC audit ledger.",
    healthy: true,
  },
  {
    featureId: "R22-F19",
    tab: "onboarding",
    title: "Zero-Friction Importer & Templates",
    endpoint: "/api/v2/fmgmake/zero-friction-importer-interactive-templates",
    summary: "Progressive disclosure onboarding state machine, Typeform/Google Forms/CSV normalization.",
    healthy: true,
  },
  {
    featureId: "R22-F20",
    tab: "billing",
    title: "Stripe Usage Metering & Billing",
    endpoint: "/api/v2/fmgmake/stripe-usage-metering-self-serve-billing",
    summary: "Windowed usage metering, HMAC-SHA256 Stripe webhook verification, and plan entitlements.",
    healthy: true,
  },
];

export default async function FmgMakeBatch4Page({
  params,
}: Batch4WorkspacePageProps): Promise<React.ReactElement> {
  const { workspaceId } = await params;
  return (
    <main>
      <Batch4OperationsPanel tenantId={workspaceId} modules={BATCH4_MODULES} />
    </main>
  );
}
