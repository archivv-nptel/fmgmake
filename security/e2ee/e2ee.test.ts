import { beforeEach, describe, expect, test } from "vitest";
import {
  E2EE_ADAPTER_MODE,
  E2EE_API_ROUTE,
  E2EE_AUDIT_TABLE,
  E2EE_CLOUDEVENT_TYPE,
  E2EE_OWNERSHIP_ID,
  E2EE_REBAC_CONTRACT,
  E2eeVaultRepository,
  GENESIS_AUDIT_HASH,
  REBAC_CACHED_SLA_MS,
  type StoreVaultEnvelopeInput,
  type WrappedDekMetadata,
  ZeroKnowledgeE2eeVaultService,
} from "./index";

function createValidEnvelope(overrides: Partial<WrappedDekMetadata> = {}): WrappedDekMetadata {
  return {
    kekKeyId: "kms-org-alpha-kek-v1",
    wrappedDekCiphertext: "d3JhcHBlZC1kZWstY2lwaGVydGV4dC12MS16ZXJvLWtub3dsZWRnZQ==",
    keyVersion: 1,
    cipherSuite: "AES-256-GCM",
    ivHex: "a1b2c3d4e5f60718293a4b5c",
    authTagHex: "0123456789abcdef0123456789abcdef",
    ciphertextSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    ciphertextByteLength: 4096,
    ...overrides,
  };
}

describe("ZeroKnowledgeE2eeVaultService (R22-F18)", () => {
  let repository: E2eeVaultRepository;
  let currentTimeMs: number;
  let service: ZeroKnowledgeE2eeVaultService;

  beforeEach(() => {
    repository = new E2eeVaultRepository();
    currentTimeMs = Date.parse("2026-12-17T18:00:00.000Z");
    service = new ZeroKnowledgeE2eeVaultService(repository, {
      rebacCacheTtlMs: 5_000,
      now: () => currentTimeMs,
    });
  });

  test("exposes R22-F18 adapter ownership, ReBAC contract, audit table, and CloudEvent metadata", () => {
    const meta = service.getAdapterMetadata();
    expect(meta.ownershipId).toBe(E2EE_OWNERSHIP_ID);
    expect(meta.contract).toBe(E2EE_REBAC_CONTRACT);
    expect(meta.adapterMode).toBe(E2EE_ADAPTER_MODE);
    expect(meta.auditTable).toBe(E2EE_AUDIT_TABLE);
    expect(meta.cloudEventType).toBe(E2EE_CLOUDEVENT_TYPE);
    expect(meta.apiRoute).toBe(E2EE_API_ROUTE);
    expect(meta.rebacCachedSlaMs).toBe(REBAC_CACHED_SLA_MS);
  });

  test("stores a client-wrapped zero-knowledge vault envelope, emits CloudEvent, and appends audit ledger", () => {
    const result = service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-001",
      actorId: "user-owner",
      resourceName: "patient-records-vault",
      envelope: createValidEnvelope(),
    });

    expect(result.ok).toBe(true);
    expect(result.code).toBe("OK");
    expect(result.data?.vaultId).toBe("vault-001");
    expect(result.data?.status).toBe("ACTIVE");
    expect(result.data?.envelope.keyVersion).toBe(1);
    expect(result.cloudEvent?.type).toBe(E2EE_CLOUDEVENT_TYPE);
    expect(result.cloudEvent?.source).toBe(E2EE_API_ROUTE);
    expect(result.auditEntry?.tableName).toBe(E2EE_AUDIT_TABLE);
    expect(result.auditEntry?.previousHash).toBe(GENESIS_AUDIT_HASH);
    expect(result.auditEntry?.sequence).toBe(1);
  });

  test("rejects payloads containing forbidden plaintext fields and records audit entry", () => {
    const poisonedEnvelope: WrappedDekMetadata & { plaintextKey: string } = {
      ...createValidEnvelope(),
      plaintextKey: "SUPER_SECRET_RAW_AES_KEY",
    };
    const poisonedPayload: StoreVaultEnvelopeInput = {
      organizationId: "org-alpha",
      vaultId: "vault-plaintext",
      actorId: "user-owner",
      resourceName: "bad-vault",
      envelope: poisonedEnvelope,
    };

    const result = service.storeVaultEnvelope(poisonedPayload);

    expect(result.ok).toBe(false);
    expect(result.code).toBe("PLAINTEXT_REJECTED");
    expect(result.auditEntry?.action).toBe("PLAINTEXT_REJECTED");
    expect(result.auditEntry?.outcome).toBe("DENIED");
    expect(service.listVaults("org-alpha")).toHaveLength(0);
  });

  test("rejects malformed wrapped DEK metadata", () => {
    const result = service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-bad-meta",
      actorId: "user-owner",
      resourceName: "malformed-vault",
      envelope: createValidEnvelope({ ivHex: "short", authTagHex: "bad" }),
    });

    expect(result.ok).toBe(false);
    expect(result.code).toBe("INVALID_INPUT");
  });

  test("prevents duplicate vault creation in the same organization", () => {
    const first = service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-dup",
      actorId: "user-owner",
      resourceName: "first",
      envelope: createValidEnvelope(),
    });
    const second = service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-dup",
      actorId: "user-owner",
      resourceName: "second",
      envelope: createValidEnvelope(),
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(second.code).toBe("CONFLICT");
  });

  test("enforces strict organizationId tenant isolation across vaults and ReBAC", () => {
    service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-shared-id",
      actorId: "alice",
      resourceName: "alpha-vault",
      envelope: createValidEnvelope({ kekKeyId: "kek-alpha" }),
    });
    service.storeVaultEnvelope({
      organizationId: "org-beta",
      vaultId: "vault-shared-id",
      actorId: "bob",
      resourceName: "beta-vault",
      envelope: createValidEnvelope({ kekKeyId: "kek-beta" }),
    });

    const alphaAccessByBob = service.accessVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-shared-id",
      actorId: "bob",
    });
    const betaAccessByBob = service.accessVaultEnvelope({
      organizationId: "org-beta",
      vaultId: "vault-shared-id",
      actorId: "bob",
    });

    expect(alphaAccessByBob.ok).toBe(false);
    expect(alphaAccessByBob.code).toBe("FORBIDDEN");
    expect(betaAccessByBob.ok).toBe(true);
    expect(betaAccessByBob.data?.envelope.kekKeyId).toBe("kek-beta");
    expect(service.listVaults("org-alpha")).toHaveLength(1);
    expect(service.listVaults("org-beta")).toHaveLength(1);
  });

  test("fails closed when organizationId, vaultId, or subjectId is missing", () => {
    const check = service.checkPermission({
      organizationId: "",
      vaultId: "vault-001",
      subjectId: "alice",
      permission: "vault:decrypt_metadata",
    });

    expect(check.allowed).toBe(false);
    expect(check.contract).toBe(E2EE_REBAC_CONTRACT);
  });

  test("evaluates Zanzibar ReBAC relation hierarchy accurately", () => {
    service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-hierarchy",
      actorId: "owner-1",
      resourceName: "hierarchy-vault",
      envelope: createValidEnvelope(),
      initialRelations: [
        { subjectId: "viewer-1", relation: "viewer" },
        { subjectId: "decryptor-1", relation: "decryptor" },
      ],
    });

    const viewerRead = service.checkPermission({
      organizationId: "org-alpha",
      vaultId: "vault-hierarchy",
      subjectId: "viewer-1",
      permission: "vault:read_envelope",
    });
    const viewerDecrypt = service.checkPermission({
      organizationId: "org-alpha",
      vaultId: "vault-hierarchy",
      subjectId: "viewer-1",
      permission: "vault:decrypt_metadata",
    });
    const decryptorDecrypt = service.checkPermission({
      organizationId: "org-alpha",
      vaultId: "vault-hierarchy",
      subjectId: "decryptor-1",
      permission: "vault:decrypt_metadata",
    });
    const decryptorRotate = service.checkPermission({
      organizationId: "org-alpha",
      vaultId: "vault-hierarchy",
      subjectId: "decryptor-1",
      permission: "vault:rotate_key",
    });

    expect(viewerRead.allowed).toBe(true);
    expect(viewerRead.matchedRelation).toBe("viewer");
    expect(viewerDecrypt.allowed).toBe(false);
    expect(decryptorDecrypt.allowed).toBe(true);
    expect(decryptorRotate.allowed).toBe(false);
  });

  test("serves cached ReBAC checks within < 6ms SLA and expires after TTL", () => {
    service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-cache",
      actorId: "owner-1",
      resourceName: "cache-vault",
      envelope: createValidEnvelope(),
    });

    const first = service.checkPermission({
      organizationId: "org-alpha",
      vaultId: "vault-cache",
      subjectId: "owner-1",
      permission: "vault:decrypt_metadata",
    });
    const second = service.checkPermission({
      organizationId: "org-alpha",
      vaultId: "vault-cache",
      subjectId: "owner-1",
      permission: "vault:decrypt_metadata",
    });

    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(true);
    expect(second.withinSla).toBe(true);
    expect(second.latencyMs).toBeLessThan(REBAC_CACHED_SLA_MS);

    currentTimeMs += 6_000;
    const afterTtl = service.checkPermission({
      organizationId: "org-alpha",
      vaultId: "vault-cache",
      subjectId: "owner-1",
      permission: "vault:decrypt_metadata",
    });
    expect(afterTtl.cacheHit).toBe(false);
    expect(afterTtl.allowed).toBe(true);
  });

  test("invalidates ReBAC cache immediately upon relation grant and revocation", () => {
    service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-rel-invalidation",
      actorId: "owner-1",
      resourceName: "invalidation-vault",
      envelope: createValidEnvelope(),
    });

    const beforeGrant = service.checkPermission({
      organizationId: "org-alpha",
      vaultId: "vault-rel-invalidation",
      subjectId: "user-2",
      permission: "vault:decrypt_metadata",
    });
    expect(beforeGrant.allowed).toBe(false);

    const granted = service.grantRelation({
      organizationId: "org-alpha",
      vaultId: "vault-rel-invalidation",
      actorId: "owner-1",
      subjectId: "user-2",
      relation: "decryptor",
    });
    expect(granted.ok).toBe(true);

    const afterGrant = service.checkPermission({
      organizationId: "org-alpha",
      vaultId: "vault-rel-invalidation",
      subjectId: "user-2",
      permission: "vault:decrypt_metadata",
    });
    expect(afterGrant.allowed).toBe(true);
    expect(afterGrant.cacheHit).toBe(false);

    const revoked = service.revokeRelation({
      organizationId: "org-alpha",
      vaultId: "vault-rel-invalidation",
      actorId: "owner-1",
      subjectId: "user-2",
      relation: "decryptor",
    });
    expect(revoked.ok).toBe(true);
    expect(revoked.data?.removed).toBe(true);

    const afterRevoke = service.checkPermission({
      organizationId: "org-alpha",
      vaultId: "vault-rel-invalidation",
      subjectId: "user-2",
      permission: "vault:decrypt_metadata",
    });
    expect(afterRevoke.allowed).toBe(false);
    expect(afterRevoke.cacheHit).toBe(false);
  });

  test("rotates wrapped DEK key version with ReBAC enforcement and rotation history", () => {
    service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-rot",
      actorId: "owner-1",
      resourceName: "rotatable-vault",
      envelope: createValidEnvelope(),
      initialRelations: [{ subjectId: "viewer-1", relation: "viewer" }],
    });

    const deniedRotation = service.rotateVaultKey({
      organizationId: "org-alpha",
      vaultId: "vault-rot",
      actorId: "viewer-1",
      newKekKeyId: "kms-org-alpha-kek-v2",
      newWrappedDekCiphertext: "cm90YXRlZC1kZWstY2lwaGVydGV4dC12Mi1zZWN1cmU=",
      newIvHex: "11223344556677889900aabb",
      newAuthTagHex: "fedcba9876543210fedcba9876543210",
      newCiphertextSha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      reason: "unauthorized attempt",
    });
    expect(deniedRotation.ok).toBe(false);
    expect(deniedRotation.code).toBe("FORBIDDEN");

    const allowedRotation = service.rotateVaultKey({
      organizationId: "org-alpha",
      vaultId: "vault-rot",
      actorId: "owner-1",
      newKekKeyId: "kms-org-alpha-kek-v2",
      newWrappedDekCiphertext: "cm90YXRlZC1kZWstY2lwaGVydGV4dC12Mi1zZWN1cmU=",
      newIvHex: "11223344556677889900aabb",
      newAuthTagHex: "fedcba9876543210fedcba9876543210",
      newCiphertextSha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      reason: "quarterly compliance rotation",
    });

    expect(allowedRotation.ok).toBe(true);
    expect(allowedRotation.data?.envelope.keyVersion).toBe(2);
    expect(allowedRotation.data?.envelope.kekKeyId).toBe("kms-org-alpha-kek-v2");
    expect(allowedRotation.data?.rotationHistory).toHaveLength(1);
    expect(allowedRotation.cloudEvent?.type).toBe(E2EE_CLOUDEVENT_TYPE);
  });

  test("revokes vault, invalidates cache, and blocks all subsequent access and key rotation", () => {
    service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-revoke",
      actorId: "owner-1",
      resourceName: "revocable-vault",
      envelope: createValidEnvelope(),
    });

    const warmAccess = service.accessVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-revoke",
      actorId: "owner-1",
    });
    expect(warmAccess.ok).toBe(true);

    const revoked = service.revokeVault({
      organizationId: "org-alpha",
      vaultId: "vault-revoke",
      actorId: "owner-1",
      reason: "incident containment",
    });
    expect(revoked.ok).toBe(true);
    expect(revoked.data?.status).toBe("REVOKED");
    expect(revoked.cloudEvent?.type).toBe(E2EE_CLOUDEVENT_TYPE);

    const postRevokeAccess = service.accessVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-revoke",
      actorId: "owner-1",
    });
    expect(postRevokeAccess.ok).toBe(false);
    expect(postRevokeAccess.code).toBe("VAULT_REVOKED");

    const postRevokeRotate = service.rotateVaultKey({
      organizationId: "org-alpha",
      vaultId: "vault-revoke",
      actorId: "owner-1",
      newKekKeyId: "kms-v2",
      newWrappedDekCiphertext: "cm90YXRlZC1kZWstY2lwaGVydGV4dC12Mi1zZWN1cmU=",
      newIvHex: "11223344556677889900aabb",
      newAuthTagHex: "fedcba9876543210fedcba9876543210",
      newCiphertextSha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      reason: "should fail",
    });
    expect(postRevokeRotate.ok).toBe(false);
    expect(postRevokeRotate.code).toBe("VAULT_REVOKED");
  });

  test("maintains valid immutable hash-chained security audit ledger across operations", () => {
    service.storeVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-chain",
      actorId: "owner-1",
      resourceName: "audited-vault",
      envelope: createValidEnvelope(),
    });
    service.accessVaultEnvelope({
      organizationId: "org-alpha",
      vaultId: "vault-chain",
      actorId: "owner-1",
    });
    service.revokeVault({
      organizationId: "org-alpha",
      vaultId: "vault-chain",
      actorId: "owner-1",
      reason: "end of lifecycle",
    });

    const entries = service.getAuditLedger("org-alpha", "vault-chain");
    expect(entries).toHaveLength(3);

    const first = entries[0];
    const second = entries[1];
    const third = entries[2];
    expect(first?.previousHash).toBe(GENESIS_AUDIT_HASH);
    expect(second?.previousHash).toBe(first?.entryHash);
    expect(third?.previousHash).toBe(second?.entryHash);

    const verification = service.verifyAuditLedger("org-alpha");
    expect(verification.valid).toBe(true);
    expect(verification.checkedEntries).toBe(3);
    expect(verification.tableName).toBe(E2EE_AUDIT_TABLE);
    expect(verification.headHash).toBe(third?.entryHash);
  });

  test("detects audit ledger hash tampering in fmgmake_security_audit_ledger_f18", () => {
    service.storeVaultEnvelope({
      organizationId: "org-tamper",
      vaultId: "vault-tamper",
      actorId: "owner-1",
      resourceName: "tamper-test",
      envelope: createValidEnvelope(),
    });
    service.accessVaultEnvelope({
      organizationId: "org-tamper",
      vaultId: "vault-tamper",
      actorId: "owner-1",
    });

    const internalMap: unknown = Reflect.get(repository, "auditLedgers");
    if (internalMap instanceof Map) {
      const orgEntries: unknown = internalMap.get("org-tamper");
      if (
        Array.isArray(orgEntries) &&
        orgEntries.length > 0 &&
        typeof orgEntries[0] === "object" &&
        orgEntries[0] !== null
      ) {
        Reflect.set(orgEntries[0], "actorId", "tampered-actor");
      }
    }

    const verification = service.verifyAuditLedger("org-tamper");
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtSequence).toBe(1);
  });
});
