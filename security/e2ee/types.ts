export const E2EE_OWNERSHIP_ID = "OWN-19" as const;
export const E2EE_REBAC_CONTRACT = "contracts.auth.rebac.grpc.v1" as const;
export const E2EE_ADAPTER_MODE = "THIN-ADAPTER" as const;
export const E2EE_AUDIT_TABLE = "fmgmake_security_audit_ledger_f18" as const;
export const E2EE_CLOUDEVENT_TYPE =
  "com.meridian.r22.r08_zero_knowledge_e2ee_sensitive_vault_mode.v1" as const;
export const E2EE_API_ROUTE = "/api/v2/fmgmake/r08-zero-knowledge-e2ee-sensitive-vault-mode" as const;
export const REBAC_CACHED_SLA_MS = 6 as const;
export const GENESIS_AUDIT_HASH = "0".repeat(64);

export type CipherSuite = "AES-256-GCM" | "XCHACHA20-POLY1305";

export type VaultStatus = "ACTIVE" | "ROTATING" | "REVOKED";

export type RebacRelation = "owner" | "vault_admin" | "editor" | "decryptor" | "viewer";

export type RebacPermission =
  | "vault:read_envelope"
  | "vault:decrypt_metadata"
  | "vault:write_envelope"
  | "vault:rotate_key"
  | "vault:revoke";

export type AuditAction =
  | "VAULT_ENVELOPE_STORED"
  | "VAULT_ENVELOPE_ACCESSED"
  | "VAULT_ACCESS_DENIED"
  | "VAULT_KEY_ROTATED"
  | "VAULT_REVOKED"
  | "REBAC_TUPLE_GRANTED"
  | "REBAC_TUPLE_REVOKED"
  | "PLAINTEXT_REJECTED";

export type AuditOutcome = "ALLOWED" | "DENIED" | "ROTATED" | "REVOKED";

export interface WrappedDekMetadata {
  readonly kekKeyId: string;
  readonly wrappedDekCiphertext: string;
  readonly keyVersion: number;
  readonly cipherSuite: CipherSuite;
  readonly ivHex: string;
  readonly authTagHex: string;
  readonly ciphertextSha256: string;
  readonly ciphertextByteLength: number;
}

export interface KeyRotationRecord {
  readonly previousKeyVersion: number;
  readonly newKeyVersion: number;
  readonly previousKekKeyId: string;
  readonly newKekKeyId: string;
  readonly rotatedBy: string;
  readonly rotatedAt: string;
  readonly reason: string;
}

export interface VaultEnvelopeRecord {
  readonly vaultId: string;
  readonly organizationId: string;
  readonly resourceName: string;
  readonly status: VaultStatus;
  readonly envelope: WrappedDekMetadata;
  readonly rotationHistory: readonly KeyRotationRecord[];
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revokedAt?: string;
  readonly revokedBy?: string;
  readonly revocationReason?: string;
}

export interface RebacTuple {
  readonly tupleId: string;
  readonly organizationId: string;
  readonly resourceType: "vault";
  readonly resourceId: string;
  readonly relation: RebacRelation;
  readonly subjectId: string;
  readonly createdAt: string;
}

export interface RebacCheckRequest {
  readonly organizationId: string;
  readonly vaultId: string;
  readonly subjectId: string;
  readonly permission: RebacPermission;
}

export interface RebacCheckResult {
  readonly allowed: boolean;
  readonly organizationId: string;
  readonly vaultId: string;
  readonly subjectId: string;
  readonly permission: RebacPermission;
  readonly matchedRelation?: RebacRelation;
  readonly cacheHit: boolean;
  readonly latencyMs: number;
  readonly slaTargetMs: number;
  readonly withinSla: boolean;
  readonly contract: typeof E2EE_REBAC_CONTRACT;
  readonly reason: string;
}

export interface SecurityAuditLedgerEntry {
  readonly entryId: string;
  readonly sequence: number;
  readonly tableName: typeof E2EE_AUDIT_TABLE;
  readonly organizationId: string;
  readonly vaultId: string;
  readonly actorId: string;
  readonly action: AuditAction;
  readonly outcome: AuditOutcome;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
  readonly previousHash: string;
  readonly entryHash: string;
  readonly occurredAt: string;
}

export interface AuditChainVerificationResult {
  readonly organizationId: string;
  readonly tableName: typeof E2EE_AUDIT_TABLE;
  readonly valid: boolean;
  readonly checkedEntries: number;
  readonly headHash: string;
  readonly brokenAtSequence?: number;
  readonly reason?: string;
}

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof E2EE_CLOUDEVENT_TYPE;
  readonly source: typeof E2EE_API_ROUTE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: TData;
}

export interface StoreVaultEnvelopeInput {
  readonly organizationId: string;
  readonly vaultId: string;
  readonly actorId: string;
  readonly resourceName: string;
  readonly envelope: WrappedDekMetadata;
  readonly initialRelations?: ReadonlyArray<{
    readonly subjectId: string;
    readonly relation: RebacRelation;
  }>;
}

export interface AccessVaultEnvelopeInput {
  readonly organizationId: string;
  readonly vaultId: string;
  readonly actorId: string;
  readonly permission?: RebacPermission;
}

export interface RotateVaultKeyInput {
  readonly organizationId: string;
  readonly vaultId: string;
  readonly actorId: string;
  readonly newKekKeyId: string;
  readonly newWrappedDekCiphertext: string;
  readonly newIvHex: string;
  readonly newAuthTagHex: string;
  readonly newCiphertextSha256: string;
  readonly reason: string;
}

export interface RevokeVaultInput {
  readonly organizationId: string;
  readonly vaultId: string;
  readonly actorId: string;
  readonly reason: string;
}

export interface GrantRelationInput {
  readonly organizationId: string;
  readonly vaultId: string;
  readonly actorId: string;
  readonly subjectId: string;
  readonly relation: RebacRelation;
}

export interface RevokeRelationInput {
  readonly organizationId: string;
  readonly vaultId: string;
  readonly actorId: string;
  readonly subjectId: string;
  readonly relation: RebacRelation;
}

export interface VaultOperationResult<TData> {
  readonly ok: boolean;
  readonly code:
    | "OK"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "VAULT_REVOKED"
    | "INVALID_INPUT"
    | "PLAINTEXT_REJECTED"
    | "CONFLICT";
  readonly message: string;
  readonly data?: TData;
  readonly rebac?: RebacCheckResult;
  readonly auditEntry?: SecurityAuditLedgerEntry;
  readonly cloudEvent?: CloudEventEnvelope<Readonly<Record<string, unknown>>>;
}

export interface E2eeServiceOptions {
  readonly rebacCacheTtlMs?: number;
  readonly now?: () => number;
}
