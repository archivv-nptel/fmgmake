import { createHash, randomUUID } from "node:crypto";
import {
  type AuditAction,
  type AuditChainVerificationResult,
  type AuditOutcome,
  E2EE_AUDIT_TABLE,
  GENESIS_AUDIT_HASH,
  type RebacRelation,
  type RebacTuple,
  type SecurityAuditLedgerEntry,
  type VaultEnvelopeRecord,
} from "./types";

function computeAuditHash(payload: {
  readonly sequence: number;
  readonly organizationId: string;
  readonly vaultId: string;
  readonly actorId: string;
  readonly action: AuditAction;
  readonly outcome: AuditOutcome;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
  readonly previousHash: string;
  readonly occurredAt: string;
}): string {
  const sortedMetadataKeys = Object.keys(payload.metadata).toSorted();
  const canonicalMetadata: Record<string, string | number | boolean> = {};
  for (const key of sortedMetadataKeys) {
    const val = payload.metadata[key];
    if (val !== undefined) {
      canonicalMetadata[key] = val;
    }
  }
  const canonical = JSON.stringify({
    tableName: E2EE_AUDIT_TABLE,
    sequence: payload.sequence,
    organizationId: payload.organizationId,
    vaultId: payload.vaultId,
    actorId: payload.actorId,
    action: payload.action,
    outcome: payload.outcome,
    metadata: canonicalMetadata,
    previousHash: payload.previousHash,
    occurredAt: payload.occurredAt,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function vaultCompositeKey(organizationId: string, vaultId: string): string {
  return `${organizationId}::${vaultId}`;
}

function tupleCompositeKey(
  organizationId: string,
  vaultId: string,
  subjectId: string,
  relation: RebacRelation
): string {
  return `${organizationId}::vault::${vaultId}::${relation}::${subjectId}`;
}

export class E2eeVaultRepository {
  private readonly vaults = new Map<string, VaultEnvelopeRecord>();
  private readonly tuples = new Map<string, RebacTuple>();
  private readonly auditLedgers = new Map<string, SecurityAuditLedgerEntry[]>();

  public saveVault(record: VaultEnvelopeRecord): VaultEnvelopeRecord {
    const key = vaultCompositeKey(record.organizationId, record.vaultId);
    this.vaults.set(key, record);
    return record;
  }

  public getVault(organizationId: string, vaultId: string): VaultEnvelopeRecord | undefined {
    if (!organizationId || !vaultId) {
      return undefined;
    }
    return this.vaults.get(vaultCompositeKey(organizationId, vaultId));
  }

  public listVaultsByOrganization(organizationId: string): readonly VaultEnvelopeRecord[] {
    if (!organizationId) {
      return [];
    }
    const results: VaultEnvelopeRecord[] = [];
    for (const record of this.vaults.values()) {
      if (record.organizationId === organizationId) {
        results.push(record);
      }
    }
    return results;
  }

  public upsertTuple(params: {
    readonly organizationId: string;
    readonly vaultId: string;
    readonly subjectId: string;
    readonly relation: RebacRelation;
    readonly createdAt: string;
  }): RebacTuple {
    const key = tupleCompositeKey(params.organizationId, params.vaultId, params.subjectId, params.relation);
    const existing = this.tuples.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const tuple: RebacTuple = {
      tupleId: randomUUID(),
      organizationId: params.organizationId,
      resourceType: "vault",
      resourceId: params.vaultId,
      relation: params.relation,
      subjectId: params.subjectId,
      createdAt: params.createdAt,
    };
    this.tuples.set(key, tuple);
    return tuple;
  }

  public deleteTuple(params: {
    readonly organizationId: string;
    readonly vaultId: string;
    readonly subjectId: string;
    readonly relation: RebacRelation;
  }): boolean {
    const key = tupleCompositeKey(params.organizationId, params.vaultId, params.subjectId, params.relation);
    return this.tuples.delete(key);
  }

  public listSubjectRelations(
    organizationId: string,
    vaultId: string,
    subjectId: string
  ): readonly RebacRelation[] {
    if (!organizationId || !vaultId || !subjectId) {
      return [];
    }
    const relations: RebacRelation[] = [];
    for (const tuple of this.tuples.values()) {
      if (
        tuple.organizationId === organizationId &&
        tuple.resourceId === vaultId &&
        tuple.subjectId === subjectId
      ) {
        relations.push(tuple.relation);
      }
    }
    return relations;
  }

  public appendAuditEntry(params: {
    readonly organizationId: string;
    readonly vaultId: string;
    readonly actorId: string;
    readonly action: AuditAction;
    readonly outcome: AuditOutcome;
    readonly metadata: Readonly<Record<string, string | number | boolean>>;
    readonly occurredAt: string;
  }): SecurityAuditLedgerEntry {
    const ledger = this.auditLedgers.get(params.organizationId) ?? [];
    const lastEntry = ledger.at(-1);
    const sequence = lastEntry !== undefined ? lastEntry.sequence + 1 : 1;
    const previousHash = lastEntry !== undefined ? lastEntry.entryHash : GENESIS_AUDIT_HASH;

    const entryHash = computeAuditHash({
      sequence,
      organizationId: params.organizationId,
      vaultId: params.vaultId,
      actorId: params.actorId,
      action: params.action,
      outcome: params.outcome,
      metadata: params.metadata,
      previousHash,
      occurredAt: params.occurredAt,
    });

    const entry: SecurityAuditLedgerEntry = {
      entryId: randomUUID(),
      sequence,
      tableName: E2EE_AUDIT_TABLE,
      organizationId: params.organizationId,
      vaultId: params.vaultId,
      actorId: params.actorId,
      action: params.action,
      outcome: params.outcome,
      metadata: { ...params.metadata },
      previousHash,
      entryHash,
      occurredAt: params.occurredAt,
    };

    ledger.push(entry);
    this.auditLedgers.set(params.organizationId, ledger);
    return entry;
  }

  public listAuditEntries(organizationId: string, vaultId?: string): readonly SecurityAuditLedgerEntry[] {
    if (!organizationId) {
      return [];
    }
    const ledger = this.auditLedgers.get(organizationId) ?? [];
    if (vaultId !== undefined && vaultId.length > 0) {
      return ledger.filter((entry) => entry.vaultId === vaultId);
    }
    return [...ledger];
  }

  public verifyAuditChain(organizationId: string): AuditChainVerificationResult {
    const ledger = this.auditLedgers.get(organizationId) ?? [];
    let expectedPreviousHash = GENESIS_AUDIT_HASH;
    let expectedSequence = 1;

    for (const entry of ledger) {
      if (entry.sequence !== expectedSequence) {
        return {
          organizationId,
          tableName: E2EE_AUDIT_TABLE,
          valid: false,
          checkedEntries: expectedSequence - 1,
          headHash: expectedPreviousHash,
          brokenAtSequence: entry.sequence,
          reason: `Sequence gap detected: expected ${expectedSequence}, found ${entry.sequence}`,
        };
      }
      if (entry.previousHash !== expectedPreviousHash) {
        return {
          organizationId,
          tableName: E2EE_AUDIT_TABLE,
          valid: false,
          checkedEntries: expectedSequence - 1,
          headHash: expectedPreviousHash,
          brokenAtSequence: entry.sequence,
          reason: "Previous hash mismatch in immutable audit chain",
        };
      }
      const recomputedHash = computeAuditHash({
        sequence: entry.sequence,
        organizationId: entry.organizationId,
        vaultId: entry.vaultId,
        actorId: entry.actorId,
        action: entry.action,
        outcome: entry.outcome,
        metadata: entry.metadata,
        previousHash: entry.previousHash,
        occurredAt: entry.occurredAt,
      });
      if (recomputedHash !== entry.entryHash) {
        return {
          organizationId,
          tableName: E2EE_AUDIT_TABLE,
          valid: false,
          checkedEntries: expectedSequence - 1,
          headHash: expectedPreviousHash,
          brokenAtSequence: entry.sequence,
          reason: "Entry hash verification failed (tampering detected)",
        };
      }
      expectedPreviousHash = entry.entryHash;
      expectedSequence += 1;
    }

    return {
      organizationId,
      tableName: E2EE_AUDIT_TABLE,
      valid: true,
      checkedEntries: ledger.length,
      headHash: expectedPreviousHash,
    };
  }

  public clear(): void {
    this.vaults.clear();
    this.tuples.clear();
    this.auditLedgers.clear();
  }
}
