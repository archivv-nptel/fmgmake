import {
  CONTRACT_NAMESPACE,
  FROZEN_CONTRACT_VERSION,
  STORAGE_MODEL,
  buildSdkEntryPoint,
  buildSdkPackageName,
  computeSha256Hex,
} from "./frozen_v1_0_openapi_grpc_typed_client_sdks_schema";
import type {
  ApiKeyGrantRecord,
  FrozenContractManifest,
  FrozenSdkCloudEvent,
  SdkArtifactDescriptor,
  SdkLanguage,
} from "./frozen_v1_0_openapi_grpc_typed_client_sdks_schema";

export const OPENAPI_V1_CONTRACT_ID = "internal.core.v1.openapi" as const;
export const GRPC_V1_CONTRACT_ID = "internal.core.v1.grpc" as const;
export const SDK_GENERATOR_VERSION = "meridian-sdkgen-1.0.0" as const;

const CANONICAL_OPENAPI_V1_SCHEMA = JSON.stringify({
  openapi: "3.1.0",
  info: {
    title: "Meridian Core Frozen Contract API",
    version: FROZEN_CONTRACT_VERSION,
    "x-contract-namespace": CONTRACT_NAMESPACE,
    "x-frozen-immutability": true,
  },
  paths: {
    "/api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks": {
      get: { operationId: "getFrozenContractRegistryOverview" },
      post: { operationId: "executeFrozenContractAction" },
    },
  },
});

const CANONICAL_GRPC_V1_SCHEMA = [
  'syntax = "proto3";',
  "package internal.core.v1;",
  "service FrozenContractGateway {",
  "  rpc VerifyManifest (VerifyManifestRequest) returns (VerifyManifestResponse);",
  "  rpc GenerateSdkDescriptor (GenerateSdkRequest) returns (SdkArtifactDescriptor);",
  "  rpc ValidateApiKeyGrant (ValidateGrantRequest) returns (ValidateGrantResponse);",
  "}",
].join("\n");

export function createCanonicalFrozenManifests(): readonly FrozenContractManifest[] {
  return [
    {
      contractId: OPENAPI_V1_CONTRACT_ID,
      version: FROZEN_CONTRACT_VERSION,
      protocol: "openapi",
      namespace: CONTRACT_NAMESPACE,
      schemaPayload: CANONICAL_OPENAPI_V1_SCHEMA,
      sha256Digest: computeSha256Hex(CANONICAL_OPENAPI_V1_SCHEMA),
      frozenAt: "2026-01-01T00:00:00.000Z",
      immutable: true,
      endpoints: [
        "GET /api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks",
        "POST /api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks",
      ],
    },
    {
      contractId: GRPC_V1_CONTRACT_ID,
      version: FROZEN_CONTRACT_VERSION,
      protocol: "grpc",
      namespace: CONTRACT_NAMESPACE,
      schemaPayload: CANONICAL_GRPC_V1_SCHEMA,
      sha256Digest: computeSha256Hex(CANONICAL_GRPC_V1_SCHEMA),
      frozenAt: "2026-01-01T00:00:00.000Z",
      immutable: true,
      endpoints: [
        "internal.core.v1.FrozenContractGateway/VerifyManifest",
        "internal.core.v1.FrozenContractGateway/GenerateSdkDescriptor",
        "internal.core.v1.FrozenContractGateway/ValidateApiKeyGrant",
      ],
    },
  ];
}

export interface FrozenContractRegistryAdapter {
  listManifests(): Promise<readonly FrozenContractManifest[]>;
  getManifest(contractId: string): Promise<FrozenContractManifest | null>;
  generateSdkDescriptor(
    manifest: FrozenContractManifest,
    language: SdkLanguage,
    nowIso: string
  ): Promise<SdkArtifactDescriptor>;
}

export interface ApiKeyGrantStoreAdapter {
  readonly tableName: typeof STORAGE_MODEL;
  putGrant(record: ApiKeyGrantRecord): Promise<ApiKeyGrantRecord>;
  getGrantById(grantId: string): Promise<ApiKeyGrantRecord | null>;
  findGrantByKeyHash(keyHashSha256: string): Promise<ApiKeyGrantRecord | null>;
  listGrantsByTenant(tenantId: string): Promise<readonly ApiKeyGrantRecord[]>;
}

export interface CloudEventPublisherAdapter {
  publish(event: FrozenSdkCloudEvent): Promise<void>;
}

export function buildDeterministicSdkDescriptor(
  manifest: FrozenContractManifest,
  language: SdkLanguage,
  nowIso: string,
  degradedMode: boolean,
  fallbackReason: string | null
): SdkArtifactDescriptor {
  const packageName = buildSdkPackageName(language, manifest.namespace);
  const entryPoint = buildSdkEntryPoint(language);
  const artifactSeed = [
    manifest.contractId,
    manifest.version,
    manifest.sha256Digest,
    language,
    packageName,
    SDK_GENERATOR_VERSION,
  ].join("|");
  const artifactSha256 = computeSha256Hex(artifactSeed);

  return {
    artifactId: `sdk_${language}_${manifest.protocol}_${artifactSha256.slice(0, 12)}`,
    contractId: manifest.contractId,
    contractVersion: manifest.version,
    language,
    packageName,
    generatorVersion: SDK_GENERATOR_VERSION,
    schemaSha256: manifest.sha256Digest,
    artifactSha256,
    entryPoint,
    generatedAt: nowIso,
    degradedMode,
    fallbackReason,
  };
}

export class InMemoryFrozenContractRegistryAdapter implements FrozenContractRegistryAdapter {
  private readonly manifests: ReadonlyMap<string, FrozenContractManifest>;
  private backendAvailable = true;

  public constructor(initialManifests: readonly FrozenContractManifest[] = createCanonicalFrozenManifests()) {
    const entries: Array<[string, FrozenContractManifest]> = initialManifests.map((manifest) => [
      manifest.contractId,
      { ...manifest, endpoints: [...manifest.endpoints] },
    ]);
    this.manifests = new Map(entries);
  }

  public setBackendAvailable(available: boolean): void {
    this.backendAvailable = available;
  }

  public isBackendAvailable(): boolean {
    return this.backendAvailable;
  }

  public async listManifests(): Promise<readonly FrozenContractManifest[]> {
    if (!this.backendAvailable) {
      throw new Error("Frozen contract registry backend is unavailable.");
    }
    return Array.from(this.manifests.values()).map((manifest) => ({
      ...manifest,
      endpoints: [...manifest.endpoints],
    }));
  }

  public async getManifest(contractId: string): Promise<FrozenContractManifest | null> {
    if (!this.backendAvailable) {
      throw new Error("Frozen contract registry backend is unavailable.");
    }
    const found = this.manifests.get(contractId);
    if (!found) {
      return null;
    }
    return { ...found, endpoints: [...found.endpoints] };
  }

  public async generateSdkDescriptor(
    manifest: FrozenContractManifest,
    language: SdkLanguage,
    nowIso: string
  ): Promise<SdkArtifactDescriptor> {
    if (!this.backendAvailable) {
      throw new Error("SDK descriptor generator backend is unavailable.");
    }
    return buildDeterministicSdkDescriptor(manifest, language, nowIso, false, null);
  }
}

export class InMemoryApiKeyGrantStoreAdapter implements ApiKeyGrantStoreAdapter {
  public readonly tableName = STORAGE_MODEL;
  private readonly grantsById = new Map<string, ApiKeyGrantRecord>();
  private readonly grantIdByKeyHash = new Map<string, string>();

  public async putGrant(record: ApiKeyGrantRecord): Promise<ApiKeyGrantRecord> {
    const copy: ApiKeyGrantRecord = {
      ...record,
      scopes: [...record.scopes],
    };
    this.grantsById.set(copy.grantId, copy);
    this.grantIdByKeyHash.set(copy.keyHashSha256, copy.grantId);
    return { ...copy, scopes: [...copy.scopes] };
  }

  public async getGrantById(grantId: string): Promise<ApiKeyGrantRecord | null> {
    const found = this.grantsById.get(grantId);
    if (!found) {
      return null;
    }
    return { ...found, scopes: [...found.scopes] };
  }

  public async findGrantByKeyHash(keyHashSha256: string): Promise<ApiKeyGrantRecord | null> {
    const grantId = this.grantIdByKeyHash.get(keyHashSha256);
    if (!grantId) {
      return null;
    }
    return this.getGrantById(grantId);
  }

  public async listGrantsByTenant(tenantId: string): Promise<readonly ApiKeyGrantRecord[]> {
    const results: ApiKeyGrantRecord[] = [];
    for (const record of this.grantsById.values()) {
      if (record.tenantId === tenantId) {
        results.push({ ...record, scopes: [...record.scopes] });
      }
    }
    return results;
  }
}

export class InMemoryCloudEventPublisher implements CloudEventPublisherAdapter {
  private readonly published: FrozenSdkCloudEvent[] = [];

  public async publish(event: FrozenSdkCloudEvent): Promise<void> {
    this.published.push(event);
  }

  public listEvents(): readonly FrozenSdkCloudEvent[] {
    return [...this.published];
  }

  public clear(): void {
    this.published.length = 0;
  }
}
