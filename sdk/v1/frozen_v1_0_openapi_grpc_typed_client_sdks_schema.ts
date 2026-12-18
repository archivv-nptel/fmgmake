export const FEATURE_ID = "R22-F16" as const;
export const FEATURE_SLUG = "frozen-v1-0-openapi-grpc-typed-client-sdks" as const;
export const CONTRACT_NAMESPACE = "internal.core.v1" as const;
export const CONTRACT_TIER = "Core-Unique" as const;
export const API_TIER = "L1" as const;
export const STORAGE_MODEL = "fmgmake_api_key_grants_f16" as const;
export const CLOUDEVENT_TYPE = "com.meridian.r22.frozen_v1_0_openapi_grpc_typed_client_sdks.v1" as const;
export const CLOUDEVENT_SOURCE = "/fmgmake/r22/frozen-v1-0-openapi-grpc-typed-client-sdks" as const;
export const CLOUDEVENT_SPEC_VERSION = "1.0" as const;
export const FROZEN_CONTRACT_VERSION = "1.0.0" as const;
export const GATEWAY_AUTH_SLA_MS = 15 as const;

export const SDK_LANGUAGES = ["typescript", "python", "go"] as const;
export type SdkLanguage = (typeof SDK_LANGUAGES)[number];

export const CONTRACT_PROTOCOLS = ["openapi", "grpc"] as const;
export type ContractProtocol = (typeof CONTRACT_PROTOCOLS)[number];

export const API_KEY_SCOPES = [
  "contracts:read",
  "sdk:generate",
  "sdk:download",
  "grants:manage",
  "telemetry:read",
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const GRANT_STATUSES = ["active", "revoked", "expired"] as const;
export type GrantStatus = (typeof GRANT_STATUSES)[number];

export interface FrozenContractManifest {
  readonly contractId: string;
  readonly version: typeof FROZEN_CONTRACT_VERSION;
  readonly protocol: ContractProtocol;
  readonly namespace: typeof CONTRACT_NAMESPACE;
  readonly schemaPayload: string;
  readonly sha256Digest: string;
  readonly frozenAt: string;
  readonly immutable: true;
  readonly endpoints: readonly string[];
}

export interface SdkArtifactDescriptor {
  readonly artifactId: string;
  readonly contractId: string;
  readonly contractVersion: typeof FROZEN_CONTRACT_VERSION;
  readonly language: SdkLanguage;
  readonly packageName: string;
  readonly generatorVersion: string;
  readonly schemaSha256: string;
  readonly artifactSha256: string;
  readonly entryPoint: string;
  readonly generatedAt: string;
  readonly degradedMode: boolean;
  readonly fallbackReason: string | null;
}

export interface ApiKeyGrantRecord {
  readonly grantId: string;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly tenantId: string;
  readonly principalId: string;
  readonly keyPrefix: string;
  readonly keyHashSha256: string;
  readonly scopes: readonly ApiKeyScope[];
  readonly status: GrantStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly revokedBy: string | null;
  readonly revokeReason: string | null;
}

export interface GatewaySlaTelemetry {
  readonly evaluatedAt: string;
  readonly authLatencyMs: number;
  readonly validationLatencyMs: number;
  readonly totalLatencyMs: number;
  readonly slaBudgetMs: typeof GATEWAY_AUTH_SLA_MS;
  readonly withinSla: boolean;
  readonly contractVersion: typeof FROZEN_CONTRACT_VERSION;
}

export type CloudEventKind =
  | "contract.verified"
  | "contract.integrity_mismatch"
  | "sdk.descriptor_generated"
  | "api_key_grant.issued"
  | "api_key_grant.revoked"
  | "gateway_key.validated";

export interface FrozenSdkCloudEventData {
  readonly featureId: typeof FEATURE_ID;
  readonly eventKind: CloudEventKind;
  readonly tenantId: string;
  readonly actorPrincipalId: string;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly contractNamespace: typeof CONTRACT_NAMESPACE;
  readonly degradedMode: boolean;
  readonly details: Readonly<Record<string, string | number | boolean | null>>;
}

export interface FrozenSdkCloudEvent {
  readonly specversion: typeof CLOUDEVENT_SPEC_VERSION;
  readonly id: string;
  readonly source: typeof CLOUDEVENT_SOURCE;
  readonly type: typeof CLOUDEVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly data: FrozenSdkCloudEventData;
}

export interface RebacActorContext {
  readonly tenantId: string;
  readonly principalId: string;
  readonly roles: readonly string[];
}

export interface VerifyContractRequest {
  readonly action: "verify_contract";
  readonly tenantId: string;
  readonly contractId: string;
  readonly expectedSha256?: string;
}

export interface GenerateSdkDescriptorRequest {
  readonly action: "generate_sdk_descriptor";
  readonly tenantId: string;
  readonly contractId: string;
  readonly language: SdkLanguage;
}

export interface IssueApiKeyGrantRequest {
  readonly action: "issue_api_key_grant";
  readonly tenantId: string;
  readonly principalId: string;
  readonly scopes: readonly ApiKeyScope[];
  readonly ttlSeconds?: number;
}

export interface RevokeApiKeyGrantRequest {
  readonly action: "revoke_api_key_grant";
  readonly tenantId: string;
  readonly grantId: string;
  readonly reason?: string;
}

export interface ValidateGatewayKeyRequest {
  readonly action: "validate_gateway_key";
  readonly tenantId: string;
  readonly apiKey: string;
  readonly requiredScope: ApiKeyScope;
}

export type FrozenSdkActionRequest =
  | VerifyContractRequest
  | GenerateSdkDescriptorRequest
  | IssueApiKeyGrantRequest
  | RevokeApiKeyGrantRequest
  | ValidateGatewayKeyRequest;

export interface ManifestVerificationResult {
  readonly valid: boolean;
  readonly computedSha256: string;
  readonly expectedSha256: string;
}

export type ParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isSdkLanguage(value: unknown): value is SdkLanguage {
  return typeof value === "string" && (SDK_LANGUAGES as readonly string[]).includes(value);
}

export function isContractProtocol(value: unknown): value is ContractProtocol {
  return typeof value === "string" && (CONTRACT_PROTOCOLS as readonly string[]).includes(value);
}

export function isApiKeyScope(value: unknown): value is ApiKeyScope {
  return typeof value === "string" && (API_KEY_SCOPES as readonly string[]).includes(value);
}

const SHA256_K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
];

function rotr32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function computeSha256Hex(payload: string): string {
  const bytes = new TextEncoder().encode(payload);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + w[i]) >>> 0;
      const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((word) => word.toString(16).padStart(8, "0")).join("");
}

export function verifyManifestDigest(
  manifest: FrozenContractManifest,
  expectedSha256?: string
): ManifestVerificationResult {
  const computedSha256 = computeSha256Hex(manifest.schemaPayload);
  const targetDigest = expectedSha256 ?? manifest.sha256Digest;
  const valid = computedSha256 === manifest.sha256Digest && computedSha256 === targetDigest;
  return {
    valid,
    computedSha256,
    expectedSha256: targetDigest,
  };
}

export function buildSdkPackageName(language: SdkLanguage, namespace: string = CONTRACT_NAMESPACE): string {
  const normalized = namespace.replace(/\./g, "-").toLowerCase();
  switch (language) {
    case "typescript":
      return `@meridian/${normalized}-sdk`;
    case "python":
      return `meridian_${normalized.replace(/-/g, "_")}_sdk`;
    case "go":
      return `github.com/meridian/fmgmake/sdk/go/${normalized.replace(/-/g, "/")}`;
    default: {
      const unreachable: never = language;
      throw new Error(`Unsupported SDK language: ${String(unreachable)}`);
    }
  }
}

export function buildSdkEntryPoint(language: SdkLanguage): string {
  switch (language) {
    case "typescript":
      return "dist/index.d.ts";
    case "python":
      return "meridian_internal_core_v1_sdk/__init__.py";
    case "go":
      return "client.go";
    default: {
      const unreachable: never = language;
      throw new Error(`Unsupported SDK language: ${String(unreachable)}`);
    }
  }
}

export function parseActionRequest(raw: unknown): ParseResult<FrozenSdkActionRequest> {
  if (!isRecord(raw)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const action = raw["action"];
  const tenantId = raw["tenantId"];

  if (!isNonEmptyString(action)) {
    return { ok: false, error: "Field 'action' must be a non-empty string." };
  }
  if (!isNonEmptyString(tenantId)) {
    return { ok: false, error: "Field 'tenantId' must be a non-empty string." };
  }

  switch (action) {
    case "verify_contract": {
      const contractId = raw["contractId"];
      const expectedSha256 = raw["expectedSha256"];
      if (!isNonEmptyString(contractId)) {
        return {
          ok: false,
          error: "Field 'contractId' must be a non-empty string.",
        };
      }
      if (expectedSha256 !== undefined && !isNonEmptyString(expectedSha256)) {
        return {
          ok: false,
          error: "Field 'expectedSha256' must be a non-empty string when provided.",
        };
      }
      return {
        ok: true,
        value: {
          action: "verify_contract",
          tenantId,
          contractId,
          ...(expectedSha256 !== undefined ? { expectedSha256 } : {}),
        },
      };
    }
    case "generate_sdk_descriptor": {
      const contractId = raw["contractId"];
      const language = raw["language"];
      if (!isNonEmptyString(contractId)) {
        return {
          ok: false,
          error: "Field 'contractId' must be a non-empty string.",
        };
      }
      if (!isSdkLanguage(language)) {
        return {
          ok: false,
          error: `Field 'language' must be one of: ${SDK_LANGUAGES.join(", ")}.`,
        };
      }
      return {
        ok: true,
        value: {
          action: "generate_sdk_descriptor",
          tenantId,
          contractId,
          language,
        },
      };
    }
    case "issue_api_key_grant": {
      const principalId = raw["principalId"];
      const rawScopes = raw["scopes"];
      const ttlSeconds = raw["ttlSeconds"];
      if (!isNonEmptyString(principalId)) {
        return {
          ok: false,
          error: "Field 'principalId' must be a non-empty string.",
        };
      }
      if (!Array.isArray(rawScopes) || rawScopes.length === 0) {
        return {
          ok: false,
          error: "Field 'scopes' must be a non-empty array of valid API key scopes.",
        };
      }
      const scopes: ApiKeyScope[] = [];
      for (const item of rawScopes) {
        if (!isApiKeyScope(item)) {
          return {
            ok: false,
            error: `Unsupported scope '${String(item)}'. Allowed scopes: ${API_KEY_SCOPES.join(", ")}.`,
          };
        }
        if (!scopes.includes(item)) {
          scopes.push(item);
        }
      }
      if (ttlSeconds !== undefined) {
        if (
          typeof ttlSeconds !== "number" ||
          !Number.isFinite(ttlSeconds) ||
          ttlSeconds < 60 ||
          ttlSeconds > 31_536_000
        ) {
          return {
            ok: false,
            error: "Field 'ttlSeconds' must be a finite number between 60 and 31536000.",
          };
        }
      }
      return {
        ok: true,
        value: {
          action: "issue_api_key_grant",
          tenantId,
          principalId,
          scopes,
          ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
        },
      };
    }
    case "revoke_api_key_grant": {
      const grantId = raw["grantId"];
      const reason = raw["reason"];
      if (!isNonEmptyString(grantId)) {
        return {
          ok: false,
          error: "Field 'grantId' must be a non-empty string.",
        };
      }
      if (reason !== undefined && !isNonEmptyString(reason)) {
        return {
          ok: false,
          error: "Field 'reason' must be a non-empty string when provided.",
        };
      }
      return {
        ok: true,
        value: {
          action: "revoke_api_key_grant",
          tenantId,
          grantId,
          ...(reason !== undefined ? { reason } : {}),
        },
      };
    }
    case "validate_gateway_key": {
      const apiKey = raw["apiKey"];
      const requiredScope = raw["requiredScope"];
      if (!isNonEmptyString(apiKey)) {
        return {
          ok: false,
          error: "Field 'apiKey' must be a non-empty string.",
        };
      }
      if (!isApiKeyScope(requiredScope)) {
        return {
          ok: false,
          error: `Field 'requiredScope' must be one of: ${API_KEY_SCOPES.join(", ")}.`,
        };
      }
      return {
        ok: true,
        value: {
          action: "validate_gateway_key",
          tenantId,
          apiKey,
          requiredScope,
        },
      };
    }
    default:
      return {
        ok: false,
        error: `Unsupported action '${action}'.`,
      };
  }
}
