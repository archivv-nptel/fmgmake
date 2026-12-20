import { derivePurposeKeyHex, sha256Hex, signHmacSha256, verifyHmacSha256 } from "../crypto";

export interface AmpPollVoteRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly pollId: string;
  readonly optionId: string;
  readonly voterHash: string;
  readonly idempotencyKey: string;
  readonly auditChecksum: string;
}

export interface AmpPollRepository {
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<AmpPollVoteRecord | null>;
  createVote(record: AmpPollVoteRecord): Promise<AmpPollVoteRecord>;
  listVotesByPoll(tenantId: string, pollId: string): Promise<readonly AmpPollVoteRecord[]>;
  findById(tenantId: string, id: string): Promise<AmpPollVoteRecord | null>;
  listVotesPaginated(
    tenantId: string,
    opts?: { pollId?: string; limit?: number; cursor?: string }
  ): Promise<{ items: readonly AmpPollVoteRecord[]; nextCursor: string | null }>;
  updateVoteOption(
    tenantId: string,
    id: string,
    optionId: string,
    auditChecksum: string
  ): Promise<AmpPollVoteRecord | null>;
  deleteVote(tenantId: string, id: string): Promise<boolean>;
}

const ALLOWED_AMP_ORIGINS = new Set<string>([
  "https://mail.google.com",
  "https://amp.gmail.dev",
  "https://outlook.office.com",
]);

export function buildAmpCorsHeaders(sourceOrigin: string | null): Record<string, string> {
  if (!sourceOrigin || !ALLOWED_AMP_ORIGINS.has(sourceOrigin)) {
    return {};
  }
  return {
    "AMP-Access-Control-Allow-Source-Origin": sourceOrigin,
    "Access-Control-Expose-Headers": "AMP-Access-Control-Allow-Source-Origin",
  };
}

/**
 * R22-F06 (PR #47 Production Upgrade):
 * Real WebCrypto HMAC-SHA256 vote tokens (zero FNV-1a), AMP-for-Email CORS header validation,
 * and tenant-scoped Idempotency-Key vote deduplication.
 */
export class ProductionAmpPollService {
  constructor(
    private readonly repo: AmpPollRepository,
    private readonly signingSecret: string
  ) {}

  private async getHmacKey(): Promise<string> {
    return derivePurposeKeyHex(this.signingSecret, "hmac-signing");
  }

  private async signAuditChecksum(
    hmacKey: string,
    params: {
      tenantId: string;
      pollId: string;
      optionId: string;
      voterHash: string;
      idempotencyKey: string;
    }
  ): Promise<string> {
    const payload = `${params.tenantId}:${params.pollId}:${params.optionId}:${params.voterHash}:${params.idempotencyKey}`;
    return signHmacSha256(hmacKey, payload);
  }

  async createVoteToken(tenantId: string, pollId: string, voterId: string): Promise<string> {
    const hmacKey = await this.getHmacKey();
    return signHmacSha256(hmacKey, `${tenantId}:${pollId}:${voterId}`);
  }

  async submitVote(params: {
    id: string;
    tenantId: string;
    pollId: string;
    optionId: string;
    voterId: string;
    voteToken: string;
    idempotencyKey: string;
  }): Promise<{ vote: AmpPollVoteRecord; deduplicated: boolean }> {
    const hmacKey = await this.getHmacKey();
    const valid = await verifyHmacSha256(
      hmacKey,
      `${params.tenantId}:${params.pollId}:${params.voterId}`,
      params.voteToken
    );
    if (!valid) {
      throw new Error("Invalid AMP vote signature.");
    }

    const existing = await this.repo.findByIdempotencyKey(params.tenantId, params.idempotencyKey);
    if (existing) {
      return { vote: existing, deduplicated: true };
    }

    const voterHash = await sha256Hex(`${params.tenantId}:${params.voterId}`);
    const auditChecksum = await this.signAuditChecksum(hmacKey, {
      tenantId: params.tenantId,
      pollId: params.pollId,
      optionId: params.optionId,
      voterHash,
      idempotencyKey: params.idempotencyKey,
    });

    const saved = await this.repo.createVote({
      id: params.id,
      tenantId: params.tenantId,
      pollId: params.pollId,
      optionId: params.optionId,
      voterHash,
      idempotencyKey: params.idempotencyKey,
      auditChecksum,
    });
    return { vote: saved, deduplicated: false };
  }

  async getTally(tenantId: string, pollId: string): Promise<Record<string, number>> {
    const votes = await this.repo.listVotesByPoll(tenantId, pollId);
    const counts: Record<string, number> = {};
    for (const v of votes) {
      counts[v.optionId] = (counts[v.optionId] ?? 0) + 1;
    }
    return counts;
  }

  async getVoteById(tenantId: string, id: string): Promise<AmpPollVoteRecord | null> {
    return this.repo.findById(tenantId, id);
  }

  async listVotes(
    tenantId: string,
    opts?: { pollId?: string; limit?: number; cursor?: string }
  ): Promise<{ items: readonly AmpPollVoteRecord[]; nextCursor: string | null }> {
    return this.repo.listVotesPaginated(tenantId, opts);
  }

  async updateVoteOption(tenantId: string, id: string, optionId: string): Promise<AmpPollVoteRecord | null> {
    const existing = await this.repo.findById(tenantId, id);
    if (!existing) {
      return null;
    }

    const hmacKey = await this.getHmacKey();
    const auditChecksum = await this.signAuditChecksum(hmacKey, {
      tenantId: existing.tenantId,
      pollId: existing.pollId,
      optionId,
      voterHash: existing.voterHash,
      idempotencyKey: existing.idempotencyKey,
    });

    return this.repo.updateVoteOption(tenantId, id, optionId, auditChecksum);
  }

  async deleteVote(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteVote(tenantId, id);
  }
}
