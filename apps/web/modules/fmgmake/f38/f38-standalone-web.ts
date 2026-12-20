import { sha256Hex } from "../crypto";
import type { F38StandaloneWebRecord, F38StandaloneWebRepository } from "./prisma-repositories";
import { BATCH8_CONTRACTS, type CloudEventEnvelope, type F38StandaloneWebInput } from "./schemas";

export interface F38StandaloneWebResult {
  readonly record: F38StandaloneWebRecord;
  readonly zeroP1DependencyVerified: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly workspaceSlug: string;
    readonly onboardingCompletedPct: number;
    readonly standaloneModeOnly: boolean;
  }>;
}

export async function processStandaloneWebWorkspace(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F38StandaloneWebInput;
  readonly repository: F38StandaloneWebRepository;
}): Promise<F38StandaloneWebResult> {
  const onboardingCompletedPct = Math.round((params.input.onboardingStepsCompleted / 5) * 100);
  const sortedRoutes = Array.from(new Set(params.input.enabledRoutes)).sort();
  const configDigestHex = await sha256Hex(
    `${params.tenantId}|${params.input.workspaceSlug}|${sortedRoutes.join(",")}|${String(onboardingCompletedPct)}`
  );
  const cloudEventId = `evt_f38_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    workspaceSlug: params.input.workspaceSlug,
    enabledRoutesJson: sortedRoutes,
    onboardingCompletedPct,
    commandPaletteCount: params.input.commandPaletteActions.length,
    standaloneModeOnly: params.input.standaloneModeOnly,
    configDigestHex,
    status: onboardingCompletedPct === 100 ? "ready_onboarded" : "onboarding_in_progress",
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly workspaceSlug: string;
    readonly onboardingCompletedPct: number;
    readonly standaloneModeOnly: boolean;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH8_CONTRACTS.f38.routeSlug}`,
    type: BATCH8_CONTRACTS.f38.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      workspaceSlug: record.workspaceSlug,
      onboardingCompletedPct: record.onboardingCompletedPct,
      standaloneModeOnly: record.standaloneModeOnly,
    },
  };

  return {
    record,
    zeroP1DependencyVerified: record.standaloneModeOnly,
    cloudEvent,
  };
}

export async function getStandaloneWebWorkspaceById(
  tenantId: string,
  id: string,
  repository: F38StandaloneWebRepository
): Promise<F38StandaloneWebRecord | null> {
  const records = await repository.listByTenant(tenantId, 1000);
  const match = records.find((record) => record.id === id && record.tenantId === tenantId);
  return match ?? null;
}
