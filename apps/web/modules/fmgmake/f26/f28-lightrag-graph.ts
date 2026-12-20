import { sha256Hex } from "../crypto";
import type {
  F28GraphEntityNeighbor,
  F28GraphSyncEntityRecord,
  F28GraphSyncEntityRepository,
} from "./prisma-repositories";
import { BATCH6_CONTRACTS, type CloudEventEnvelope, type F28LightRagInput } from "./schemas";

export interface F28LightRagResult {
  readonly record: F28GraphSyncEntityRecord;
  readonly enrichedHopEntities: readonly string[];
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly entityKey: string;
    readonly retrievalMode: string;
    readonly enrichedCount: number;
  }>;
}

function collectTwoHopNeighbors(
  directEdges: readonly F28GraphEntityNeighbor[],
  existingEntities: readonly F28GraphSyncEntityRecord[],
  hopDepth: number
): readonly string[] {
  const directKeys = new Set(directEdges.map((edge) => edge.targetEntityKey));
  if (hopDepth < 2) {
    return Array.from(directKeys);
  }
  const secondHop = new Set<string>(directKeys);
  for (const entity of existingEntities) {
    if (!directKeys.has(entity.entityKey)) {
      continue;
    }
    for (const neighbor of entity.neighborsJson) {
      secondHop.add(neighbor.targetEntityKey);
    }
  }
  return Array.from(secondHop);
}

export async function processLightRagEnrichment(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F28LightRagInput;
  readonly repository: F28GraphSyncEntityRepository;
}): Promise<F28LightRagResult> {
  const startedAt = Date.now();
  const degraded = Boolean(params.input.simulateGraphDegraded);
  const existing = degraded ? [] : await params.repository.listByTenant(params.tenantId, 50);

  const enrichedHopEntities = degraded
    ? params.input.edges.map((edge) => edge.targetEntityKey)
    : collectTwoHopNeighbors(params.input.edges, existing, params.input.hopDepth);

  const retrievalMode = degraded ? "lexical_degraded_fallback" : "hybrid_2hop_graph";
  const contextDigestHex = await sha256Hex(
    `${params.tenantId}|${params.input.entityKey}|${params.input.queryText}|${enrichedHopEntities.join(",")}`
  );
  const queryLatencyMs = Math.max(1, Date.now() - startedAt);
  const cloudEventId = `evt_f28_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    sourceDocumentId: params.input.sourceDocumentId,
    entityKey: params.input.entityKey,
    entityType: params.input.entityType,
    neighborsJson: params.input.edges,
    hopDepth: degraded ? 1 : params.input.hopDepth,
    retrievalMode,
    queryLatencyMs,
    contextDigestHex,
    degradedFallback: degraded,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly entityKey: string;
    readonly retrievalMode: string;
    readonly enrichedCount: number;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH6_CONTRACTS.f28.routeSlug}`,
    type: BATCH6_CONTRACTS.f28.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      entityKey: record.entityKey,
      retrievalMode: record.retrievalMode,
      enrichedCount: enrichedHopEntities.length,
    },
  };

  return { record, enrichedHopEntities, degraded, cloudEvent };
}

export async function getGraphSyncEntityById(
  tenantId: string,
  id: string,
  repository: F28GraphSyncEntityRepository
): Promise<F28GraphSyncEntityRecord | null> {
  if (!tenantId || !id) {
    return null;
  }
  const records = await repository.listByTenant(tenantId, 200);
  return records.find((record) => record.id === id && record.tenantId === tenantId) ?? null;
}
