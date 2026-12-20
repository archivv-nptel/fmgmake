import { decryptAes256Gcm, derivePurposeKeyHex, encryptAes256Gcm, signHmacSha256 } from "../crypto";
import { type E2eeVaultSealInput, type E2eeVaultUnsealInput } from "./schemas";

export const F18_CLOUDEVENT_TYPE = "com.meridian.r22.r08_zero_knowledge_e2ee_sensitive_vault_mode.v1";

export interface SecurityAuditLedgerRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly vaultItemKey: string;
  readonly actorId: string;
  readonly relation: string;
  readonly cipherHex: string;
  readonly ivHex: string;
  readonly previousChain: string;
  readonly entryHmac: string;
  readonly action: string;
  readonly allowed: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface SecurityAuditLedgerRepository {
  append(data: Omit<SecurityAuditLedgerRecord, "id" | "createdAt">): Promise<SecurityAuditLedgerRecord>;
  list(tenantId: string, vaultItemKey?: string, limit?: number): Promise<SecurityAuditLedgerRecord[]>;
}

export class E2eeVaultError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export class ProductionE2eeVaultService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: SecurityAuditLedgerRepository,
    private readonly masterSecret: string
  ) {}

  setDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  private async latestChainHash(tenantId: string, vaultItemKey: string): Promise<string> {
    const existing = await this.repo.list(tenantId, vaultItemKey, 1);
    return existing[0]?.entryHmac ?? "GENESIS";
  }

  async sealSecret(
    tenantId: string,
    actorId: string,
    input: E2eeVaultSealInput
  ): Promise<{ ledgerEntry: SecurityAuditLedgerRecord; cloudEvent: Record<string, unknown> }> {
    if (input.relation !== "owner") {
      throw new E2eeVaultError(403, "REBAC_RELATION_DENIED", "Only 'owner' relation may seal vault items");
    }

    const encryptionKey = await derivePurposeKeyHex(this.masterSecret, "aes-encryption");
    const signingKey = await derivePurposeKeyHex(this.masterSecret, "hmac-signing");
    const encrypted = await encryptAes256Gcm(`${encryptionKey}:${tenantId}`, input.sensitivePayload);
    const previousChain = await this.latestChainHash(tenantId, input.vaultItemKey);
    const entryHmac = await signHmacSha256(
      signingKey,
      `${tenantId}:${input.vaultItemKey}:${actorId}:seal:${encrypted.cipherHex}:${previousChain}`
    );
    const cloudEventId = `ce-f18-${entryHmac.slice(0, 16)}`;

    const ledgerEntry = await this.repo.append({
      tenantId,
      vaultItemKey: input.vaultItemKey,
      actorId,
      relation: input.relation,
      cipherHex: encrypted.cipherHex,
      ivHex: encrypted.ivHex,
      previousChain,
      entryHmac,
      action: "seal",
      allowed: true,
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:r08-e2ee-vault",
      type: F18_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${input.vaultItemKey}`,
      time: ledgerEntry.createdAt.toISOString(),
      data: { tenantId, vaultItemKey: input.vaultItemKey, action: "seal", entryHmac },
    };

    return { ledgerEntry, cloudEvent };
  }

  async unsealSecret(
    tenantId: string,
    actorId: string,
    input: E2eeVaultUnsealInput
  ): Promise<{ plaintext: string; auditEntry: SecurityAuditLedgerRecord }> {
    if (this.isDegraded(tenantId)) {
      throw new E2eeVaultError(
        503,
        "VAULT_DEGRADED_LOCKED",
        "Vault decryption is locked while tenant is degraded"
      );
    }

    const history = await this.repo.list(tenantId, input.vaultItemKey, 25);
    const sealed = history.find((item) => item.action === "seal");
    if (!sealed) {
      throw new E2eeVaultError(404, "VAULT_ITEM_NOT_FOUND", "Encrypted vault item not found for tenant");
    }

    const canDecrypt = input.relation === "owner" || input.relation === "decryptor";
    const signingKey = await derivePurposeKeyHex(this.masterSecret, "hmac-signing");
    const previousChain = history[0]?.entryHmac ?? "GENESIS";
    const entryHmac = await signHmacSha256(
      signingKey,
      `${tenantId}:${input.vaultItemKey}:${actorId}:unseal:${canDecrypt}:${previousChain}`
    );

    const auditEntry = await this.repo.append({
      tenantId,
      vaultItemKey: input.vaultItemKey,
      actorId,
      relation: input.relation,
      cipherHex: sealed.cipherHex,
      ivHex: sealed.ivHex,
      previousChain,
      entryHmac,
      action: "unseal",
      allowed: canDecrypt,
      cloudEventId: `ce-f18-${entryHmac.slice(0, 16)}`,
    });

    if (!canDecrypt) {
      throw new E2eeVaultError(
        403,
        "REBAC_DECRYPT_DENIED",
        `Relation '${input.relation}' cannot decrypt vault item`
      );
    }

    const encryptionKey = await derivePurposeKeyHex(this.masterSecret, "aes-encryption");
    const plaintext = await decryptAes256Gcm(`${encryptionKey}:${tenantId}`, sealed.cipherHex, sealed.ivHex);
    return { plaintext, auditEntry };
  }

  async getAuditEntryById(tenantId: string, id: string): Promise<SecurityAuditLedgerRecord | null> {
    const entries = await this.repo.list(tenantId, undefined, 100);
    const match = entries.find((entry) => entry.id === id && entry.tenantId === tenantId);
    return match ?? null;
  }

  async listAuditLedger(
    tenantId: string,
    vaultItemKey?: string
  ): Promise<{ degraded: boolean; entries: SecurityAuditLedgerRecord[] }> {
    const entries = await this.repo.list(tenantId, vaultItemKey, 100);
    return { degraded: this.isDegraded(tenantId), entries };
  }
}
