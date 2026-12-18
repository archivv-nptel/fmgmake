import { randomUUID } from "node:crypto";
import { E2eeVaultRepository } from "./repository";
import {
  type AccessVaultEnvelopeInput,
  type AuditChainVerificationResult,
  type CloudEventEnvelope,
  E2EE_ADAPTER_MODE,
  E2EE_API_ROUTE,
  E2EE_AUDIT_TABLE,
  E2EE_CLOUDEVENT_TYPE,
  E2EE_OWNERSHIP_ID,
  E2EE_REBAC_CONTRACT,
  type E2eeServiceOptions,
  type GrantRelationInput,
  type KeyRotationRecord,
  REBAC_CACHED_SLA_MS,
  type RebacCheckRequest,
  type RebacCheckResult,
  type RebacPermission,
  type RebacRelation,
  type RevokeRelationInput,
  type RevokeVaultInput,
  type RotateVaultKeyInput,
  type SecurityAuditLedgerEntry,
  type StoreVaultEnvelopeInput,
  type VaultEnvelopeRecord,
  type VaultOperationResult,
  type WrappedDekMetadata,
} from "./types";

const FORBIDDEN_PLAINTEXT_KEYS = new Set([
  "plaintext",
  "plaintextKey",
  "plaintextDek",
  "rawKey",
  "rawDek",
  "decryptedPayload",
  "secretPayload",
  "unencryptedData",
]);

const HEX_PATTERN = /^[0-9a-fA-F]+$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/=_-]{16,}$/;

const PERMISSION_ALLOWED_RELATIONS: Readonly<Record<RebacPermission, readonly RebacRelation[]>> = {
  "vault:read_envelope": ["owner", "vault_admin", "editor", "decryptor", "viewer"],
  "vault:decrypt_metadata": ["owner", "vault_admin", "editor", "decryptor"],
  "vault:write_envelope": ["owner", "vault_admin", "editor"],
  "vault:rotate_key": ["owner", "vault_admin"],
  "vault:revoke": ["owner", "vault_admin"],
};

interface CachedRebacDecision {
  readonly allowed: boolean;
  readonly matchedRelation?: RebacRelation;
  readonly expiresAt: number;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function hasForbiddenPlaintextFields(value: unknown): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_PLAINTEXT_KEYS.has(key)) {
      return true;
    }
    if (typeof nested === "object" && nested !== null) {
      if (hasForbiddenPlaintextFields(nested)) {
        return true;
      }
    }
  }
  return false;
}

function validateWrappedDekMetadata(envelope: WrappedDekMetadata): string | undefined {
  if (!isNonEmptyString(envelope.kekKeyId)) {
    return "kekKeyId is required";
  }
  if (
    !isNonEmptyString(envelope.wrappedDekCiphertext) ||
    !BASE64_PATTERN.test(envelope.wrappedDekCiphertext)
  ) {
    return "wrappedDekCiphertext must be a valid client-wrapped encoded ciphertext (min 16 chars)";
  }
  if (!Number.isInteger(envelope.keyVersion) || envelope.keyVersion < 1) {
    return "keyVersion must be a positive integer";
  }
  if (envelope.cipherSuite !== "AES-256-GCM" && envelope.cipherSuite !== "XCHACHA20-POLY1305") {
    return "Unsupported cipherSuite";
  }
  if (!HEX_PATTERN.test(envelope.ivHex) || envelope.ivHex.length < 24) {
    return "ivHex must be a valid hex nonce of at least 96 bits (24 hex chars)";
  }
  if (!HEX_PATTERN.test(envelope.authTagHex) || envelope.authTagHex.length !== 32) {
    return "authTagHex must be a 128-bit hex authentication tag (32 hex chars)";
  }
  if (!HEX_PATTERN.test(envelope.ciphertextSha256) || envelope.ciphertextSha256.length !== 64) {
    return "ciphertextSha256 must be a 64-char SHA-256 hex digest";
  }
  if (!Number.isInteger(envelope.ciphertextByteLength) || envelope.ciphertextByteLength <= 0) {
    return "ciphertextByteLength must be a positive integer";
  }
  return undefined;
}

export class ZeroKnowledgeE2eeVaultService {
  private readonly repository: E2eeVaultRepository;
  private readonly rebacCache = new Map<string, CachedRebacDecision>();
  private readonly rebacCacheTtlMs: number;
  private readonly now: () => number;

  public constructor(
    repository: E2eeVaultRepository = new E2eeVaultRepository(),
    options: E2eeServiceOptions = {}
  ) {
    this.repository = repository;
    this.rebacCacheTtlMs = options.rebacCacheTtlMs ?? 5_000;
    this.now = options.now ?? (() => Date.now());
  }

  public getAdapterMetadata(): Readonly<{
    ownershipId: typeof E2EE_OWNERSHIP_ID;
    contract: typeof E2EE_REBAC_CONTRACT;
    adapterMode: typeof E2EE_ADAPTER_MODE;
    auditTable: typeof E2EE_AUDIT_TABLE;
    cloudEventType: typeof E2EE_CLOUDEVENT_TYPE;
    apiRoute: typeof E2EE_API_ROUTE;
    rebacCachedSlaMs: typeof REBAC_CACHED_SLA_MS;
  }> {
    return {
      ownershipId: E2EE_OWNERSHIP_ID,
      contract: E2EE_REBAC_CONTRACT,
      adapterMode: E2EE_ADAPTER_MODE,
      auditTable: E2EE_AUDIT_TABLE,
      cloudEventType: E2EE_CLOUDEVENT_TYPE,
      apiRoute: E2EE_API_ROUTE,
      rebacCachedSlaMs: REBAC_CACHED_SLA_MS,
    };
  }

  private buildCloudEvent(
    subject: string,
    data: Readonly<Record<string, unknown>>
  ): CloudEventEnvelope<Readonly<Record<string, unknown>>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      type: E2EE_CLOUDEVENT_TYPE,
      source: E2EE_API_ROUTE,
      subject,
      time: new Date(this.now()).toISOString(),
      datacontenttype: "application/json",
      data,
    };
  }

  private cacheKey(request: RebacCheckRequest): string {
    return `${request.organizationId}::${request.vaultId}::${request.subjectId}::${request.permission}`;
  }

  private invalidateVaultCache(organizationId: string, vaultId: string): void {
    const prefix = `${organizationId}::${vaultId}::`;
    for (const key of this.rebacCache.keys()) {
      if (key.startsWith(prefix)) {
        this.rebacCache.delete(key);
      }
    }
  }

  public checkPermission(request: RebacCheckRequest): RebacCheckResult {
    const startMs = performance.now();

    if (
      !isNonEmptyString(request.organizationId) ||
      !isNonEmptyString(request.vaultId) ||
      !isNonEmptyString(request.subjectId)
    ) {
      const latencyMs = Number((performance.now() - startMs).toFixed(4));
      return {
        allowed: false,
        organizationId: request.organizationId,
        vaultId: request.vaultId,
        subjectId: request.subjectId,
        permission: request.permission,
        cacheHit: false,
        latencyMs,
        slaTargetMs: REBAC_CACHED_SLA_MS,
        withinSla: latencyMs < REBAC_CACHED_SLA_MS,
        contract: E2EE_REBAC_CONTRACT,
        reason: "Fail-closed: missing organizationId, vaultId, or subjectId",
      };
    }

    const vault = this.repository.getVault(request.organizationId, request.vaultId);
    if (vault === undefined) {
      const latencyMs = Number((performance.now() - startMs).toFixed(4));
      return {
        allowed: false,
        organizationId: request.organizationId,
        vaultId: request.vaultId,
        subjectId: request.subjectId,
        permission: request.permission,
        cacheHit: false,
        latencyMs,
        slaTargetMs: REBAC_CACHED_SLA_MS,
        withinSla: latencyMs < REBAC_CACHED_SLA_MS,
        contract: E2EE_REBAC_CONTRACT,
        reason: "Fail-closed: vault not found in tenant scope",
      };
    }

    if (vault.status === "REVOKED") {
      const latencyMs = Number((performance.now() - startMs).toFixed(4));
      return {
        allowed: false,
        organizationId: request.organizationId,
        vaultId: request.vaultId,
        subjectId: request.subjectId,
        permission: request.permission,
        cacheHit: false,
        latencyMs,
        slaTargetMs: REBAC_CACHED_SLA_MS,
        withinSla: latencyMs < REBAC_CACHED_SLA_MS,
        contract: E2EE_REBAC_CONTRACT,
        reason: "Fail-closed: vault has been revoked",
      };
    }

    const key = this.cacheKey(request);
    const currentNow = this.now();
    const cached = this.rebacCache.get(key);
    if (cached !== undefined && cached.expiresAt > currentNow) {
      const latencyMs = Number((performance.now() - startMs).toFixed(4));
      const baseResult: RebacCheckResult = {
        allowed: cached.allowed,
        organizationId: request.organizationId,
        vaultId: request.vaultId,
        subjectId: request.subjectId,
        permission: request.permission,
        cacheHit: true,
        latencyMs,
        slaTargetMs: REBAC_CACHED_SLA_MS,
        withinSla: latencyMs < REBAC_CACHED_SLA_MS,
        contract: E2EE_REBAC_CONTRACT,
        reason: cached.allowed
          ? "Allowed via cached Zanzibar ReBAC evaluation"
          : "Denied via cached Zanzibar ReBAC evaluation",
      };
      if (cached.matchedRelation !== undefined) {
        return { ...baseResult, matchedRelation: cached.matchedRelation };
      }
      return baseResult;
    }

    const relations = this.repository.listSubjectRelations(
      request.organizationId,
      request.vaultId,
      request.subjectId
    );
    const allowedRelations = PERMISSION_ALLOWED_RELATIONS[request.permission];
    const matchedRelation = relations.find((rel) => allowedRelations.includes(rel));
    const allowed = matchedRelation !== undefined;

    const decisionToCache: CachedRebacDecision =
      matchedRelation !== undefined
        ? {
            allowed,
            matchedRelation,
            expiresAt: currentNow + this.rebacCacheTtlMs,
          }
        : {
            allowed,
            expiresAt: currentNow + this.rebacCacheTtlMs,
          };
    this.rebacCache.set(key, decisionToCache);

    const latencyMs = Number((performance.now() - startMs).toFixed(4));
    const result: RebacCheckResult = {
      allowed,
      organizationId: request.organizationId,
      vaultId: request.vaultId,
      subjectId: request.subjectId,
      permission: request.permission,
      cacheHit: false,
      latencyMs,
      slaTargetMs: REBAC_CACHED_SLA_MS,
      withinSla: latencyMs < REBAC_CACHED_SLA_MS,
      contract: E2EE_REBAC_CONTRACT,
      reason: allowed
        ? `Allowed via Zanzibar ReBAC relation '${matchedRelation}'`
        : "Fail-closed: no qualifying ReBAC tuple found",
    };
    if (matchedRelation !== undefined) {
      return { ...result, matchedRelation };
    }
    return result;
  }

  public storeVaultEnvelope(input: StoreVaultEnvelopeInput): VaultOperationResult<VaultEnvelopeRecord> {
    if (hasForbiddenPlaintextFields(input)) {
      const occurredAt = new Date(this.now()).toISOString();
      const auditEntry = isNonEmptyString(input.organizationId)
        ? this.repository.appendAuditEntry({
            organizationId: input.organizationId,
            vaultId: isNonEmptyString(input.vaultId) ? input.vaultId : "unknown",
            actorId: isNonEmptyString(input.actorId) ? input.actorId : "unknown",
            action: "PLAINTEXT_REJECTED",
            outcome: "DENIED",
            metadata: {
              reason: "zero_knowledge_violation_plaintext_field_detected",
            },
            occurredAt,
          })
        : undefined;

      const base: VaultOperationResult<VaultEnvelopeRecord> = {
        ok: false,
        code: "PLAINTEXT_REJECTED",
        message: "Zero-knowledge violation: plaintext keys or payloads are strictly prohibited",
      };
      return auditEntry !== undefined ? { ...base, auditEntry } : base;
    }

    if (
      !isNonEmptyString(input.organizationId) ||
      !isNonEmptyString(input.vaultId) ||
      !isNonEmptyString(input.actorId) ||
      !isNonEmptyString(input.resourceName)
    ) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "organizationId, vaultId, actorId, and resourceName are required",
      };
    }

    const envelopeError = validateWrappedDekMetadata(input.envelope);
    if (envelopeError !== undefined) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: envelopeError,
      };
    }

    const existing = this.repository.getVault(input.organizationId, input.vaultId);
    if (existing !== undefined) {
      return {
        ok: false,
        code: "CONFLICT",
        message: `Vault '${input.vaultId}' already exists in organization '${input.organizationId}'`,
      };
    }

    const occurredAt = new Date(this.now()).toISOString();
    const record: VaultEnvelopeRecord = {
      vaultId: input.vaultId,
      organizationId: input.organizationId,
      resourceName: input.resourceName,
      status: "ACTIVE",
      envelope: { ...input.envelope },
      rotationHistory: [],
      createdBy: input.actorId,
      createdAt: occurredAt,
      updatedAt: occurredAt,
    };

    this.repository.saveVault(record);
    this.repository.upsertTuple({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      subjectId: input.actorId,
      relation: "owner",
      createdAt: occurredAt,
    });

    if (input.initialRelations !== undefined) {
      for (const rel of input.initialRelations) {
        if (isNonEmptyString(rel.subjectId)) {
          this.repository.upsertTuple({
            organizationId: input.organizationId,
            vaultId: input.vaultId,
            subjectId: rel.subjectId,
            relation: rel.relation,
            createdAt: occurredAt,
          });
        }
      }
    }

    const auditEntry = this.repository.appendAuditEntry({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      actorId: input.actorId,
      action: "VAULT_ENVELOPE_STORED",
      outcome: "ALLOWED",
      metadata: {
        kekKeyId: input.envelope.kekKeyId,
        keyVersion: input.envelope.keyVersion,
        cipherSuite: input.envelope.cipherSuite,
        ciphertextByteLength: input.envelope.ciphertextByteLength,
      },
      occurredAt,
    });

    const cloudEvent = this.buildCloudEvent(`vault/${input.organizationId}/${input.vaultId}`, {
      action: "VAULT_ENVELOPE_STORED",
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      actorId: input.actorId,
      kekKeyId: input.envelope.kekKeyId,
      keyVersion: input.envelope.keyVersion,
      auditEntryId: auditEntry.entryId,
    });

    return {
      ok: true,
      code: "OK",
      message: "Zero-knowledge vault envelope stored",
      data: record,
      auditEntry,
      cloudEvent,
    };
  }

  public accessVaultEnvelope(input: AccessVaultEnvelopeInput): VaultOperationResult<VaultEnvelopeRecord> {
    if (
      !isNonEmptyString(input.organizationId) ||
      !isNonEmptyString(input.vaultId) ||
      !isNonEmptyString(input.actorId)
    ) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "organizationId, vaultId, and actorId are required",
      };
    }

    const permission: RebacPermission = input.permission ?? "vault:decrypt_metadata";
    const vault = this.repository.getVault(input.organizationId, input.vaultId);
    const occurredAt = new Date(this.now()).toISOString();

    if (vault === undefined) {
      const auditEntry = this.repository.appendAuditEntry({
        organizationId: input.organizationId,
        vaultId: input.vaultId,
        actorId: input.actorId,
        action: "VAULT_ACCESS_DENIED",
        outcome: "DENIED",
        metadata: {
          permission,
          reason: "vault_not_found_in_tenant",
        },
        occurredAt,
      });
      return {
        ok: false,
        code: "NOT_FOUND",
        message: "Vault not found in organization scope",
        auditEntry,
      };
    }

    if (vault.status === "REVOKED") {
      const rebac = this.checkPermission({
        organizationId: input.organizationId,
        vaultId: input.vaultId,
        subjectId: input.actorId,
        permission,
      });
      const auditEntry = this.repository.appendAuditEntry({
        organizationId: input.organizationId,
        vaultId: input.vaultId,
        actorId: input.actorId,
        action: "VAULT_ACCESS_DENIED",
        outcome: "DENIED",
        metadata: {
          permission,
          reason: "vault_revoked",
        },
        occurredAt,
      });
      return {
        ok: false,
        code: "VAULT_REVOKED",
        message: "Vault is revoked; access denied",
        rebac,
        auditEntry,
      };
    }

    const rebac = this.checkPermission({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      subjectId: input.actorId,
      permission,
    });

    if (!rebac.allowed) {
      const auditEntry = this.repository.appendAuditEntry({
        organizationId: input.organizationId,
        vaultId: input.vaultId,
        actorId: input.actorId,
        action: "VAULT_ACCESS_DENIED",
        outcome: "DENIED",
        metadata: {
          permission,
          cacheHit: rebac.cacheHit,
          reason: rebac.reason,
        },
        occurredAt,
      });
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "Fail-closed ReBAC denied vault access",
        rebac,
        auditEntry,
      };
    }

    const auditEntry = this.repository.appendAuditEntry({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      actorId: input.actorId,
      action: "VAULT_ENVELOPE_ACCESSED",
      outcome: "ALLOWED",
      metadata: {
        permission,
        cacheHit: rebac.cacheHit,
        keyVersion: vault.envelope.keyVersion,
      },
      occurredAt,
    });

    return {
      ok: true,
      code: "OK",
      message: "Vault envelope metadata retrieved",
      data: vault,
      rebac,
      auditEntry,
    };
  }

  public grantRelation(
    input: GrantRelationInput
  ): VaultOperationResult<{ readonly subjectId: string; readonly relation: RebacRelation }> {
    if (
      !isNonEmptyString(input.organizationId) ||
      !isNonEmptyString(input.vaultId) ||
      !isNonEmptyString(input.actorId) ||
      !isNonEmptyString(input.subjectId)
    ) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "organizationId, vaultId, actorId, and subjectId are required",
      };
    }

    const rebac = this.checkPermission({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      subjectId: input.actorId,
      permission: "vault:revoke",
    });

    const occurredAt = new Date(this.now()).toISOString();
    if (!rebac.allowed) {
      const auditEntry = this.repository.appendAuditEntry({
        organizationId: input.organizationId,
        vaultId: input.vaultId,
        actorId: input.actorId,
        action: "VAULT_ACCESS_DENIED",
        outcome: "DENIED",
        metadata: {
          operation: "grant_relation",
          targetSubjectId: input.subjectId,
          relation: input.relation,
        },
        occurredAt,
      });
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "Only vault owner or vault_admin may grant relations",
        rebac,
        auditEntry,
      };
    }

    this.repository.upsertTuple({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      subjectId: input.subjectId,
      relation: input.relation,
      createdAt: occurredAt,
    });
    this.invalidateVaultCache(input.organizationId, input.vaultId);

    const auditEntry = this.repository.appendAuditEntry({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      actorId: input.actorId,
      action: "REBAC_TUPLE_GRANTED",
      outcome: "ALLOWED",
      metadata: {
        targetSubjectId: input.subjectId,
        relation: input.relation,
      },
      occurredAt,
    });

    return {
      ok: true,
      code: "OK",
      message: "ReBAC relation granted",
      data: { subjectId: input.subjectId, relation: input.relation },
      rebac,
      auditEntry,
    };
  }

  public revokeRelation(input: RevokeRelationInput): VaultOperationResult<{ readonly removed: boolean }> {
    if (
      !isNonEmptyString(input.organizationId) ||
      !isNonEmptyString(input.vaultId) ||
      !isNonEmptyString(input.actorId) ||
      !isNonEmptyString(input.subjectId)
    ) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "organizationId, vaultId, actorId, and subjectId are required",
      };
    }

    const rebac = this.checkPermission({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      subjectId: input.actorId,
      permission: "vault:revoke",
    });

    const occurredAt = new Date(this.now()).toISOString();
    if (!rebac.allowed) {
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "Only vault owner or vault_admin may revoke relations",
        rebac,
      };
    }

    const removed = this.repository.deleteTuple({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      subjectId: input.subjectId,
      relation: input.relation,
    });
    this.invalidateVaultCache(input.organizationId, input.vaultId);

    const auditEntry = this.repository.appendAuditEntry({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      actorId: input.actorId,
      action: "REBAC_TUPLE_REVOKED",
      outcome: "REVOKED",
      metadata: {
        targetSubjectId: input.subjectId,
        relation: input.relation,
        removed,
      },
      occurredAt,
    });

    return {
      ok: true,
      code: "OK",
      message: removed ? "ReBAC relation revoked" : "Relation was not present",
      data: { removed },
      rebac,
      auditEntry,
    };
  }

  public rotateVaultKey(input: RotateVaultKeyInput): VaultOperationResult<VaultEnvelopeRecord> {
    if (hasForbiddenPlaintextFields(input)) {
      return {
        ok: false,
        code: "PLAINTEXT_REJECTED",
        message: "Zero-knowledge violation: plaintext keys or payloads are strictly prohibited",
      };
    }

    if (
      !isNonEmptyString(input.organizationId) ||
      !isNonEmptyString(input.vaultId) ||
      !isNonEmptyString(input.actorId) ||
      !isNonEmptyString(input.reason)
    ) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "organizationId, vaultId, actorId, and reason are required",
      };
    }

    const vault = this.repository.getVault(input.organizationId, input.vaultId);
    if (vault === undefined) {
      return {
        ok: false,
        code: "NOT_FOUND",
        message: "Vault not found in organization scope",
      };
    }

    if (vault.status === "REVOKED") {
      return {
        ok: false,
        code: "VAULT_REVOKED",
        message: "Cannot rotate key on a revoked vault",
      };
    }

    const rebac = this.checkPermission({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      subjectId: input.actorId,
      permission: "vault:rotate_key",
    });

    const occurredAt = new Date(this.now()).toISOString();
    if (!rebac.allowed) {
      const auditEntry = this.repository.appendAuditEntry({
        organizationId: input.organizationId,
        vaultId: input.vaultId,
        actorId: input.actorId,
        action: "VAULT_ACCESS_DENIED",
        outcome: "DENIED",
        metadata: {
          permission: "vault:rotate_key",
          reason: rebac.reason,
        },
        occurredAt,
      });
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "Actor lacks vault:rotate_key permission",
        rebac,
        auditEntry,
      };
    }

    const nextEnvelope: WrappedDekMetadata = {
      kekKeyId: input.newKekKeyId,
      wrappedDekCiphertext: input.newWrappedDekCiphertext,
      keyVersion: vault.envelope.keyVersion + 1,
      cipherSuite: vault.envelope.cipherSuite,
      ivHex: input.newIvHex,
      authTagHex: input.newAuthTagHex,
      ciphertextSha256: input.newCiphertextSha256,
      ciphertextByteLength: vault.envelope.ciphertextByteLength,
    };

    const validationError = validateWrappedDekMetadata(nextEnvelope);
    if (validationError !== undefined) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: validationError,
      };
    }

    const rotationRecord: KeyRotationRecord = {
      previousKeyVersion: vault.envelope.keyVersion,
      newKeyVersion: nextEnvelope.keyVersion,
      previousKekKeyId: vault.envelope.kekKeyId,
      newKekKeyId: nextEnvelope.kekKeyId,
      rotatedBy: input.actorId,
      rotatedAt: occurredAt,
      reason: input.reason,
    };

    const updatedVault: VaultEnvelopeRecord = {
      ...vault,
      status: "ACTIVE",
      envelope: nextEnvelope,
      rotationHistory: [...vault.rotationHistory, rotationRecord],
      updatedAt: occurredAt,
    };

    this.repository.saveVault(updatedVault);

    const auditEntry = this.repository.appendAuditEntry({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      actorId: input.actorId,
      action: "VAULT_KEY_ROTATED",
      outcome: "ROTATED",
      metadata: {
        previousKeyVersion: rotationRecord.previousKeyVersion,
        newKeyVersion: rotationRecord.newKeyVersion,
        newKekKeyId: rotationRecord.newKekKeyId,
        reason: input.reason,
      },
      occurredAt,
    });

    const cloudEvent = this.buildCloudEvent(`vault/${input.organizationId}/${input.vaultId}`, {
      action: "VAULT_KEY_ROTATED",
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      actorId: input.actorId,
      previousKeyVersion: rotationRecord.previousKeyVersion,
      newKeyVersion: rotationRecord.newKeyVersion,
      auditEntryId: auditEntry.entryId,
    });

    return {
      ok: true,
      code: "OK",
      message: "Vault DEK metadata rotated",
      data: updatedVault,
      rebac,
      auditEntry,
      cloudEvent,
    };
  }

  public revokeVault(input: RevokeVaultInput): VaultOperationResult<VaultEnvelopeRecord> {
    if (
      !isNonEmptyString(input.organizationId) ||
      !isNonEmptyString(input.vaultId) ||
      !isNonEmptyString(input.actorId) ||
      !isNonEmptyString(input.reason)
    ) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "organizationId, vaultId, actorId, and reason are required",
      };
    }

    const vault = this.repository.getVault(input.organizationId, input.vaultId);
    if (vault === undefined) {
      return {
        ok: false,
        code: "NOT_FOUND",
        message: "Vault not found in organization scope",
      };
    }

    if (vault.status === "REVOKED") {
      return {
        ok: false,
        code: "VAULT_REVOKED",
        message: "Vault is already revoked",
      };
    }

    const rebac = this.checkPermission({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      subjectId: input.actorId,
      permission: "vault:revoke",
    });

    const occurredAt = new Date(this.now()).toISOString();
    if (!rebac.allowed) {
      const auditEntry = this.repository.appendAuditEntry({
        organizationId: input.organizationId,
        vaultId: input.vaultId,
        actorId: input.actorId,
        action: "VAULT_ACCESS_DENIED",
        outcome: "DENIED",
        metadata: {
          permission: "vault:revoke",
          reason: rebac.reason,
        },
        occurredAt,
      });
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "Actor lacks vault:revoke permission",
        rebac,
        auditEntry,
      };
    }

    const revokedVault: VaultEnvelopeRecord = {
      ...vault,
      status: "REVOKED",
      updatedAt: occurredAt,
      revokedAt: occurredAt,
      revokedBy: input.actorId,
      revocationReason: input.reason,
    };

    this.repository.saveVault(revokedVault);
    this.invalidateVaultCache(input.organizationId, input.vaultId);

    const auditEntry = this.repository.appendAuditEntry({
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      actorId: input.actorId,
      action: "VAULT_REVOKED",
      outcome: "REVOKED",
      metadata: {
        reason: input.reason,
        keyVersionAtRevocation: vault.envelope.keyVersion,
      },
      occurredAt,
    });

    const cloudEvent = this.buildCloudEvent(`vault/${input.organizationId}/${input.vaultId}`, {
      action: "VAULT_REVOKED",
      organizationId: input.organizationId,
      vaultId: input.vaultId,
      actorId: input.actorId,
      reason: input.reason,
      auditEntryId: auditEntry.entryId,
    });

    return {
      ok: true,
      code: "OK",
      message: "Vault revoked and ReBAC cache invalidated",
      data: revokedVault,
      rebac,
      auditEntry,
      cloudEvent,
    };
  }

  public listVaults(organizationId: string): readonly VaultEnvelopeRecord[] {
    if (!isNonEmptyString(organizationId)) {
      return [];
    }
    return this.repository.listVaultsByOrganization(organizationId);
  }

  public getAuditLedger(organizationId: string, vaultId?: string): readonly SecurityAuditLedgerEntry[] {
    if (!isNonEmptyString(organizationId)) {
      return [];
    }
    return this.repository.listAuditEntries(organizationId, vaultId);
  }

  public verifyAuditLedger(organizationId: string): AuditChainVerificationResult {
    return this.repository.verifyAuditChain(organizationId);
  }

  public reset(): void {
    this.repository.clear();
    this.rebacCache.clear();
  }
}
