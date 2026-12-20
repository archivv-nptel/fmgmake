import { derivePurposeKeyHex, sha256Hex, signHmacSha256 } from "../crypto";
import type { F32InstalledExtensionRecord, F32InstalledExtensionRepository } from "./prisma-repositories";
import { BATCH7_CONTRACTS, type CloudEventEnvelope, type F32PluginRuntimeInput } from "./schemas";

const ALLOWED_PLUGIN_CAPABILITIES = new Set<string>([
  "form:read",
  "response:read",
  "response:transform",
  "ui:panel",
  "webhook:emit",
]);

export class F32DomainError extends Error {
  public constructor(
    public readonly statusCode: 400 | 403,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "F32DomainError";
  }
}

export interface F32PluginRuntimeResult {
  readonly record: F32InstalledExtensionRecord;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly pluginId: string;
    readonly hookPoint: string;
    readonly status: string;
  }>;
}

export async function getPluginExtensionById(
  tenantId: string,
  id: string,
  repository: F32InstalledExtensionRepository
): Promise<F32InstalledExtensionRecord | null> {
  const records = await repository.listByTenant(tenantId, 100);
  return records.find((record) => record.id === id && record.tenantId === tenantId) ?? null;
}

export async function processSandboxedPluginHook(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F32PluginRuntimeInput;
  readonly signingSecret: string;
  readonly repository: F32InstalledExtensionRepository;
}): Promise<F32PluginRuntimeResult> {
  const startedAt = Date.now();
  const forbidden = params.input.requestedCapabilities.filter((cap) => !ALLOWED_PLUGIN_CAPABILITIES.has(cap));
  if (forbidden.length > 0) {
    throw new F32DomainError(
      403,
      "FORBIDDEN_CAPABILITY",
      `Plugin requested disallowed sandbox capabilities: ${forbidden.join(", ")}`
    );
  }

  const degraded = Boolean(params.input.simulateSandboxDegraded);
  const sortedCaps = [...params.input.requestedCapabilities].sort();
  const signingKey = await derivePurposeKeyHex(params.signingSecret, "hmac-signing");
  const manifestSignatureHex = await signHmacSha256(
    signingKey,
    `${params.tenantId}|${params.input.pluginId}|${params.input.pluginVersion}|${sortedCaps.join(",")}`
  );
  const executionReceiptHash = await sha256Hex(
    `${manifestSignatureHex}|${params.input.hookPoint}|${JSON.stringify(params.input.hookPayloadJson)}`
  );
  const sandboxColdStartMs = Math.max(1, Date.now() - startedAt);
  const status = degraded ? "bypassed_sandbox_degraded" : "executed_sandboxed";
  const cloudEventId = `evt_f32_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    pluginId: params.input.pluginId,
    pluginVersion: params.input.pluginVersion,
    hookPoint: params.input.hookPoint,
    grantedCapabilities: sortedCaps,
    manifestSignatureHex,
    sandboxColdStartMs,
    executionReceiptHash,
    status,
    degradedFallback: degraded,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly pluginId: string;
    readonly hookPoint: string;
    readonly status: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH7_CONTRACTS.f32.routeSlug}`,
    type: BATCH7_CONTRACTS.f32.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      pluginId: record.pluginId,
      hookPoint: record.hookPoint,
      status: record.status,
    },
  };

  return { record, degraded, cloudEvent };
}
