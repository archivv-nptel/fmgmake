import {
  decryptAes256Gcm,
  derivePurposeKeyHex,
  encryptAes256Gcm,
  sha256Hex,
  signHmacSha256,
} from "../crypto";

export interface ConsentRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly subjectToken: string;
  readonly policyVersion: string;
  readonly status: "granted" | "revoked";
  readonly encryptedBlob: string;
  readonly ivHex: string;
  readonly idempotencyKey: string;
  readonly auditChecksum: string;
}

export interface ConsentRepository {
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<ConsentRecord | null>;
  saveConsent(record: ConsentRecord): Promise<ConsentRecord>;
  listBySubjectToken(tenantId: string, subjectToken: string): Promise<readonly ConsentRecord[]>;
  findById(tenantId: string, id: string): Promise<ConsentRecord | null>;
  listByTenantPaginated(
    tenantId: string,
    opts?: { subjectToken?: string; limit?: number; cursor?: string }
  ): Promise<{ items: readonly ConsentRecord[]; nextCursor: string | null }>;
  updateStatus(
    tenantId: string,
    id: string,
    status: "granted" | "revoked",
    auditChecksum: string
  ): Promise<ConsentRecord | null>;
  deleteConsent(tenantId: string, id: string): Promise<boolean>;
}

/**
 * R22-F07 (PR #48 Production Upgrade):
 * Zero-PII HIPAA/GDPR consent vault using real WebCrypto AES-256-GCM encryption,
 * pseudonymized SHA-256 subject tokens, and HMAC-SHA256 immutable audit checksums (zero FNV-1a).
 */
export class ProductionConsentService {
  constructor(
    private readonly repo: ConsentRepository,
    private readonly encryptionSecret: string
  ) {}

  private async getAesKey(): Promise<string> {
    return derivePurposeKeyHex(this.encryptionSecret, "aes-encryption");
  }

  private async getHmacKey(): Promise<string> {
    return derivePurposeKeyHex(this.encryptionSecret, "hmac-signing");
  }

  private async signAuditChecksum(
    hmacKey: string,
    params: {
      tenantId: string;
      subjectToken: string;
      policyVersion: string;
      status: "granted" | "revoked";
      encryptedBlob: string;
    }
  ): Promise<string> {
    const payload = `${params.tenantId}:${params.subjectToken}:${params.policyVersion}:${params.status}:${params.encryptedBlob}`;
    return signHmacSha256(hmacKey, payload);
  }

  async pseudonymizeSubject(tenantId: string, rawSubjectId: string): Promise<string> {
    return sha256Hex(`consent:${tenantId}:${rawSubjectId}`);
  }

  async recordConsent(params: {
    id: string;
    tenantId: string;
    rawSubjectId: string;
    policyVersion: string;
    status: "granted" | "revoked";
    metadata: Record<string, string>;
    idempotencyKey: string;
  }): Promise<{ record: ConsentRecord; deduplicated: boolean }> {
    const existing = await this.repo.findByIdempotencyKey(params.tenantId, params.idempotencyKey);
    if (existing) {
      return { record: existing, deduplicated: true };
    }

    const subjectToken = await this.pseudonymizeSubject(params.tenantId, params.rawSubjectId);
    const aesKey = await this.getAesKey();
    const hmacKey = await this.getHmacKey();
    const { cipherHex, ivHex } = await encryptAes256Gcm(aesKey, JSON.stringify(params.metadata));
    const auditChecksum = await this.signAuditChecksum(hmacKey, {
      tenantId: params.tenantId,
      subjectToken,
      policyVersion: params.policyVersion,
      status: params.status,
      encryptedBlob: cipherHex,
    });

    const saved = await this.repo.saveConsent({
      id: params.id,
      tenantId: params.tenantId,
      subjectToken,
      policyVersion: params.policyVersion,
      status: params.status,
      encryptedBlob: cipherHex,
      ivHex,
      idempotencyKey: params.idempotencyKey,
      auditChecksum,
    });
    return { record: saved, deduplicated: false };
  }

  async decryptMetadata(record: ConsentRecord): Promise<Record<string, string>> {
    const aesKey = await this.getAesKey();
    const raw = await decryptAes256Gcm(aesKey, record.encryptedBlob, record.ivHex);
    return JSON.parse(raw) as Record<string, string>;
  }

  async listSubjectConsents(tenantId: string, rawSubjectId: string): Promise<readonly ConsentRecord[]> {
    const subjectToken = await this.pseudonymizeSubject(tenantId, rawSubjectId);
    return this.repo.listBySubjectToken(tenantId, subjectToken);
  }

  async getConsentById(tenantId: string, id: string): Promise<ConsentRecord | null> {
    return this.repo.findById(tenantId, id);
  }

  async listConsents(
    tenantId: string,
    opts?: { subjectToken?: string; limit?: number; cursor?: string }
  ): Promise<{ items: readonly ConsentRecord[]; nextCursor: string | null }> {
    return this.repo.listByTenantPaginated(tenantId, opts);
  }

  async updateConsentStatus(
    tenantId: string,
    id: string,
    status: "granted" | "revoked"
  ): Promise<ConsentRecord | null> {
    const existing = await this.repo.findById(tenantId, id);
    if (!existing) {
      return null;
    }

    const hmacKey = await this.getHmacKey();
    const auditChecksum = await this.signAuditChecksum(hmacKey, {
      tenantId: existing.tenantId,
      subjectToken: existing.subjectToken,
      policyVersion: existing.policyVersion,
      status,
      encryptedBlob: existing.encryptedBlob,
    });

    return this.repo.updateStatus(tenantId, id, status, auditChecksum);
  }

  async deleteConsent(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteConsent(tenantId, id);
  }
}
