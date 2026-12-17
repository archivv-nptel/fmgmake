import { randomBytes, randomUUID } from "node:crypto";
import {
  InMemoryApiKeyGrantStoreAdapter,
  InMemoryCloudEventPublisher,
  InMemoryFrozenContractRegistryAdapter,
  buildDeterministicSdkDescriptor,
  createCanonicalFrozenManifests,
} from "./frozen_v1_0_openapi_grpc_typed_client_sdks_adapter";
import type {
  ApiKeyGrantStoreAdapter,
  CloudEventPublisherAdapter,
  FrozenContractRegistryAdapter,
} from "./frozen_v1_0_openapi_grpc_typed_client_sdks_adapter";
import {
  CLOUDEVENT_SOURCE,
  CLOUDEVENT_SPEC_VERSION,
  CLOUDEVENT_TYPE,
  CONTRACT_NAMESPACE,
  FEATURE_ID,
  FROZEN_CONTRACT_VERSION,
  GATEWAY_AUTH_SLA_MS,
  STORAGE_MODEL,
  computeSha256Hex,
  verifyManifestDigest,
} from "./frozen_v1_0_openapi_grpc_typed_client_sdks_schema";
import type {
  ApiKeyGrantRecord,
  CloudEventKind,
  FrozenContractManifest,
  FrozenSdkCloudEvent,
  GatewaySlaTelemetry,
  GenerateSdkDescriptorRequest,
  IssueApiKeyGrantRequest,
  ManifestVerificationResult,
  RebacActorContext,
  RevokeApiKeyGrantRequest,
  SdkArtifactDescriptor,
  ValidateGatewayKeyRequest,
  VerifyContractRequest,
} from "./frozen_v1_0_openapi_grpc_typed_client_sdks_schema";

export type FrozenSdkErrorCode =
  | "FORBIDDEN_IDOR"
  | "FORBIDDEN_ROLE"
  | "NOT_FOUND"
  | "IMMUTABILITY_VIOLATION"
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED_KEY"
  | "SCOPE_DENIED";

export class FrozenSdkServiceError extends Error {
  public readonly code: FrozenSdkErrorCode;
  public readonly statusCode: number;

  public constructor(code: FrozenSdkErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "FrozenSdkServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface FrozenSdkServiceOptions {
  readonly registry?: FrozenContractRegistryAdapter;
  readonly grantStore?: ApiKeyGrantStoreAdapter;
  readonly eventPublisher?: CloudEventPublisherAdapter;
  readonly clock?: () => Date;
  readonly nowMs?: () => number;
  readonly keyGenerator?: () => string;
}

export interface RegistryOverviewResponse {
  readonly tenantId: string;
  readonly contractVersion: typeof FROZEN_CONTRACT_VERSION;
  readonly contractNamespace: typeof CONTRACT_NAMESPACE;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly manifests: readonly FrozenContractManifest[];
  readonly grants: readonly ApiKeyGrantRecord[];
  readonly degradedMode: boolean;
  readonly fallbackReason: string | null;
  readonly telemetry: GatewaySlaTelemetry;
}

export interface VerifyContractResponse {
  readonly contractId: string;
  readonly manifest: FrozenContractManifest;
  readonly verification: ManifestVerificationResult;
  readonly degradedMode: boolean;
  readonly fallbackReason: string | null;
  readonly telemetry: GatewaySlaTelemetry;
}

export interface GenerateSdkDescriptorResponse {
  readonly descriptor: SdkArtifactDescriptor;
  readonly degradedMode: boolean;
  readonly fallbackReason: string | null;
  readonly telemetry: GatewaySlaTelemetry;
}

export interface IssueApiKeyGrantResponse {
  readonly grant: ApiKeyGrantRecord;
  readonly plaintextKey: string;
  readonly telemetry: GatewaySlaTelemetry;
}

export interface RevokeApiKeyGrantResponse {
  readonly grant: ApiKeyGrantRecord;
  readonly telemetry: GatewaySlaTelemetry;
}

export interface ValidateGatewayKeyResponse {
  readonly authorized: boolean;
  readonly grantId: string | null;
  readonly reason: string | null;
  readonly telemetry: GatewaySlaTelemetry;
}

const DEFAULT_GRANT_TTL_SECONDS = 2_592_000; // 30 days
const GRANT_ADMIN_ROLES: readonly string[] = ["admin", "sdk_admin", "owner"];

function defaultNowMs(): number {
  return Number(process.hrtime.bigint()) / 1_000_000;
}

function defaultKeyGenerator(): string {
  return `fmgk_v1_${randomBytes(18).toString("hex")}`;
}

export class FrozenSdkService {
  private readonly registry: FrozenContractRegistryAdapter;
  private readonly grantStore: ApiKeyGrantStoreAdapter;
  private readonly eventPublisher: CloudEventPublisherAdapter;
  private readonly clock: () => Date;
  private readonly nowMs: () => number;
  private readonly keyGenerator: () => string;
  private readonly fallbackManifests: readonly FrozenContractManifest[];

  public constructor(options: FrozenSdkServiceOptions = {}) {
    this.registry = options.registry ?? new InMemoryFrozenContractRegistryAdapter();
    this.grantStore = options.grantStore ?? new InMemoryApiKeyGrantStoreAdapter();
    this.eventPublisher = options.eventPublisher ?? new InMemoryCloudEventPublisher();
    this.clock = options.clock ?? (() => new Date());
    this.nowMs = options.nowMs ?? defaultNowMs;
    this.keyGenerator = options.keyGenerator ?? defaultKeyGenerator;
    this.fallbackManifests = createCanonicalFrozenManifests();
  }

  private assertTenantIsolation(actor: RebacActorContext, targetTenantId: string): void {
    if (actor.tenantId !== targetTenantId) {
      throw new FrozenSdkServiceError(
        "FORBIDDEN_IDOR",
        403,
        `ReBAC tenant isolation violation: actor tenant '${actor.tenantId}' cannot access tenant '${targetTenantId}'.`
      );
    }
  }

  private assertGrantAdminRole(actor: RebacActorContext): void {
    const hasAdminRole = actor.roles.some((role) => GRANT_ADMIN_ROLES.includes(role));
    if (!hasAdminRole) {
      throw new FrozenSdkServiceError(
        "FORBIDDEN_ROLE",
        403,
        `Principal '${actor.principalId}' lacks required grant management role.`
      );
    }
  }

  private buildTelemetry(authStartMs: number, validationStartMs: number, endMs: number): GatewaySlaTelemetry {
    const authLatencyMs = Math.max(0, Number((validationStartMs - authStartMs).toFixed(3)));
    const validationLatencyMs = Math.max(0, Number((endMs - validationStartMs).toFixed(3)));
    const totalLatencyMs = Math.max(0, Number((endMs - authStartMs).toFixed(3)));
    return {
      evaluatedAt: this.clock().toISOString(),
      authLatencyMs,
      validationLatencyMs,
      totalLatencyMs,
      slaBudgetMs: GATEWAY_AUTH_SLA_MS,
      withinSla: totalLatencyMs < GATEWAY_AUTH_SLA_MS,
      contractVersion: FROZEN_CONTRACT_VERSION,
    };
  }

  private async emitCloudEvent(
    eventKind: CloudEventKind,
    actor: RebacActorContext,
    subject: string,
    degradedMode: boolean,
    details: Readonly<Record<string, string | number | boolean | null>>
  ): Promise<void> {
    const event: FrozenSdkCloudEvent = {
      specversion: CLOUDEVENT_SPEC_VERSION,
      id: randomUUID(),
      source: CLOUDEVENT_SOURCE,
      type: CLOUDEVENT_TYPE,
      time: this.clock().toISOString(),
      datacontenttype: "application/json",
      subject,
      data: {
        featureId: FEATURE_ID,
        eventKind,
        tenantId: actor.tenantId,
        actorPrincipalId: actor.principalId,
        storageModel: STORAGE_MODEL,
        contractNamespace: CONTRACT_NAMESPACE,
        degradedMode,
        details,
      },
    };
    await this.eventPublisher.publish(event);
  }

  private async loadManifestWithFallback(contractId: string): Promise<{
    readonly manifest: FrozenContractManifest | null;
    readonly degradedMode: boolean;
    readonly fallbackReason: string | null;
  }> {
    try {
      const manifest = await this.registry.getManifest(contractId);
      return { manifest, degradedMode: false, fallbackReason: null };
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : "Registry backend unavailable.";
      const fallback = this.fallbackManifests.find((item) => item.contractId === contractId) ?? null;
      return {
        manifest: fallback ? { ...fallback, endpoints: [...fallback.endpoints] } : null,
        degradedMode: true,
        fallbackReason: reason,
      };
    }
  }

  public async getRegistryOverview(
    actor: RebacActorContext,
    targetTenantId: string
  ): Promise<RegistryOverviewResponse> {
    const authStartMs = this.nowMs();
    this.assertTenantIsolation(actor, targetTenantId);
    const validationStartMs = this.nowMs();

    let manifests: readonly FrozenContractManifest[];
    let degradedMode = false;
    let fallbackReason: string | null = null;

    try {
      manifests = await this.registry.listManifests();
    } catch (error: unknown) {
      degradedMode = true;
      fallbackReason = error instanceof Error ? error.message : "Registry backend unavailable.";
      manifests = this.fallbackManifests.map((item) => ({
        ...item,
        endpoints: [...item.endpoints],
      }));
    }

    const grants = await this.grantStore.listGrantsByTenant(targetTenantId);
    const telemetry = this.buildTelemetry(authStartMs, validationStartMs, this.nowMs());

    return {
      tenantId: targetTenantId,
      contractVersion: FROZEN_CONTRACT_VERSION,
      contractNamespace: CONTRACT_NAMESPACE,
      storageModel: STORAGE_MODEL,
      manifests,
      grants,
      degradedMode,
      fallbackReason,
      telemetry,
    };
  }

  public async verifyContract(
    actor: RebacActorContext,
    request: VerifyContractRequest
  ): Promise<VerifyContractResponse> {
    const authStartMs = this.nowMs();
    this.assertTenantIsolation(actor, request.tenantId);
    const validationStartMs = this.nowMs();

    const loaded = await this.loadManifestWithFallback(request.contractId);
    if (!loaded.manifest) {
      throw new FrozenSdkServiceError(
        "NOT_FOUND",
        404,
        `Frozen contract manifest '${request.contractId}' was not found.`
      );
    }

    const verification = verifyManifestDigest(loaded.manifest, request.expectedSha256);
    const telemetry = this.buildTelemetry(authStartMs, validationStartMs, this.nowMs());

    await this.emitCloudEvent(
      verification.valid ? "contract.verified" : "contract.integrity_mismatch",
      actor,
      loaded.manifest.contractId,
      loaded.degradedMode,
      {
        contractId: loaded.manifest.contractId,
        valid: verification.valid,
        computedSha256: verification.computedSha256,
        expectedSha256: verification.expectedSha256,
      }
    );

    return {
      contractId: loaded.manifest.contractId,
      manifest: loaded.manifest,
      verification,
      degradedMode: loaded.degradedMode,
      fallbackReason: loaded.fallbackReason,
      telemetry,
    };
  }

  public async generateSdkDescriptor(
    actor: RebacActorContext,
    request: GenerateSdkDescriptorRequest
  ): Promise<GenerateSdkDescriptorResponse> {
    const authStartMs = this.nowMs();
    this.assertTenantIsolation(actor, request.tenantId);
    const validationStartMs = this.nowMs();

    const loaded = await this.loadManifestWithFallback(request.contractId);
    if (!loaded.manifest) {
      throw new FrozenSdkServiceError(
        "NOT_FOUND",
        404,
        `Frozen contract manifest '${request.contractId}' was not found.`
      );
    }

    const verification = verifyManifestDigest(loaded.manifest);
    if (!verification.valid) {
      throw new FrozenSdkServiceError(
        "IMMUTABILITY_VIOLATION",
        409,
        `Frozen contract '${loaded.manifest.contractId}' failed SHA-256 immutability verification.`
      );
    }

    const nowIso = this.clock().toISOString();
    let descriptor: SdkArtifactDescriptor;
    let degradedMode = loaded.degradedMode;
    let fallbackReason = loaded.fallbackReason;

    if (degradedMode) {
      descriptor = buildDeterministicSdkDescriptor(
        loaded.manifest,
        request.language,
        nowIso,
        true,
        fallbackReason
      );
    } else {
      try {
        descriptor = await this.registry.generateSdkDescriptor(loaded.manifest, request.language, nowIso);
      } catch (error: unknown) {
        degradedMode = true;
        fallbackReason =
          error instanceof Error ? error.message : "SDK descriptor generator backend unavailable.";
        descriptor = buildDeterministicSdkDescriptor(
          loaded.manifest,
          request.language,
          nowIso,
          true,
          fallbackReason
        );
      }
    }

    const telemetry = this.buildTelemetry(authStartMs, validationStartMs, this.nowMs());

    await this.emitCloudEvent("sdk.descriptor_generated", actor, descriptor.artifactId, degradedMode, {
      contractId: descriptor.contractId,
      language: descriptor.language,
      packageName: descriptor.packageName,
      artifactSha256: descriptor.artifactSha256,
      fallbackReason,
    });

    return {
      descriptor,
      degradedMode,
      fallbackReason,
      telemetry,
    };
  }

  public async issueApiKeyGrant(
    actor: RebacActorContext,
    request: IssueApiKeyGrantRequest
  ): Promise<IssueApiKeyGrantResponse> {
    const authStartMs = this.nowMs();
    this.assertTenantIsolation(actor, request.tenantId);
    this.assertGrantAdminRole(actor);
    const validationStartMs = this.nowMs();

    const now = this.clock();
    const ttlSeconds = request.ttlSeconds ?? DEFAULT_GRANT_TTL_SECONDS;
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
    const plaintextKey = this.keyGenerator();
    const keyHashSha256 = computeSha256Hex(plaintextKey);
    const keyPrefix = plaintextKey.slice(0, 14);
    const grantId = `grant_f16_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

    const record: ApiKeyGrantRecord = {
      grantId,
      storageModel: STORAGE_MODEL,
      tenantId: request.tenantId,
      principalId: request.principalId,
      keyPrefix,
      keyHashSha256,
      scopes: [...request.scopes],
      status: "active",
      createdAt: now.toISOString(),
      expiresAt,
      revokedAt: null,
      revokedBy: null,
      revokeReason: null,
    };

    const stored = await this.grantStore.putGrant(record);
    const telemetry = this.buildTelemetry(authStartMs, validationStartMs, this.nowMs());

    await this.emitCloudEvent("api_key_grant.issued", actor, stored.grantId, false, {
      grantId: stored.grantId,
      principalId: stored.principalId,
      keyPrefix: stored.keyPrefix,
      scopeCount: stored.scopes.length,
    });

    return {
      grant: stored,
      plaintextKey,
      telemetry,
    };
  }

  public async revokeApiKeyGrant(
    actor: RebacActorContext,
    request: RevokeApiKeyGrantRequest
  ): Promise<RevokeApiKeyGrantResponse> {
    const authStartMs = this.nowMs();
    this.assertTenantIsolation(actor, request.tenantId);
    this.assertGrantAdminRole(actor);
    const validationStartMs = this.nowMs();

    const existing = await this.grantStore.getGrantById(request.grantId);
    if (!existing) {
      throw new FrozenSdkServiceError("NOT_FOUND", 404, `API key grant '${request.grantId}' was not found.`);
    }

    // Strict [SES-1] object-level IDOR check on stored grant's tenantId
    this.assertTenantIsolation(actor, existing.tenantId);

    const updated: ApiKeyGrantRecord = {
      ...existing,
      status: "revoked",
      revokedAt: this.clock().toISOString(),
      revokedBy: actor.principalId,
      revokeReason: request.reason ?? "revoked_by_tenant_admin",
    };

    const stored = await this.grantStore.putGrant(updated);
    const telemetry = this.buildTelemetry(authStartMs, validationStartMs, this.nowMs());

    await this.emitCloudEvent("api_key_grant.revoked", actor, stored.grantId, false, {
      grantId: stored.grantId,
      revokeReason: stored.revokeReason,
    });

    return {
      grant: stored,
      telemetry,
    };
  }

  public async validateGatewayKey(
    actor: RebacActorContext,
    request: ValidateGatewayKeyRequest
  ): Promise<ValidateGatewayKeyResponse> {
    const authStartMs = this.nowMs();
    this.assertTenantIsolation(actor, request.tenantId);
    const validationStartMs = this.nowMs();

    const keyHashSha256 = computeSha256Hex(request.apiKey);
    const grant = await this.grantStore.findGrantByKeyHash(keyHashSha256);

    if (!grant) {
      const telemetry = this.buildTelemetry(authStartMs, validationStartMs, this.nowMs());
      await this.emitCloudEvent("gateway_key.validated", actor, "unknown-key", false, {
        authorized: false,
        reason: "unknown_api_key",
        withinSla: telemetry.withinSla,
      });
      return {
        authorized: false,
        grantId: null,
        reason: "unknown_api_key",
        telemetry,
      };
    }

    // Strict [SES-1] cross-tenant API key IDOR protection
    this.assertTenantIsolation(actor, grant.tenantId);

    const nowMs = this.clock().getTime();
    const expiresMs = Date.parse(grant.expiresAt);
    let authorized = true;
    let reason: string | null = null;

    if (grant.status !== "active") {
      authorized = false;
      reason = `grant_${grant.status}`;
    } else if (Number.isFinite(expiresMs) && nowMs >= expiresMs) {
      authorized = false;
      reason = "grant_expired";
    } else if (!grant.scopes.includes(request.requiredScope)) {
      authorized = false;
      reason = `missing_scope:${request.requiredScope}`;
    }

    const telemetry = this.buildTelemetry(authStartMs, validationStartMs, this.nowMs());

    await this.emitCloudEvent("gateway_key.validated", actor, grant.grantId, false, {
      grantId: grant.grantId,
      authorized,
      reason,
      requiredScope: request.requiredScope,
      withinSla: telemetry.withinSla,
    });

    return {
      authorized,
      grantId: grant.grantId,
      reason,
      telemetry,
    };
  }
}
