import { decryptAes256Gcm, derivePurposeKeyHex, encryptAes256Gcm, signHmacSha256 } from "../crypto";

export interface StoredWebhookEndpoint {
  readonly id: string;
  readonly tenantId: string;
  readonly targetUrl: string;
  readonly eventTypes: readonly string[];
  readonly secretCipher: string;
  readonly secretIvHex: string;
  readonly secretKeyId: string;
  readonly active: boolean;
}

/** Public API view strictly omits plaintext signingSecret and encrypted cipher material. */
export interface PublicWebhookEndpoint {
  readonly id: string;
  readonly tenantId: string;
  readonly targetUrl: string;
  readonly eventTypes: readonly string[];
  readonly secretKeyId: string;
  readonly active: boolean;
}

export interface WebhookDeliveryRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly endpointId: string;
  readonly eventType: string;
  readonly status: "signed" | "delivered" | "failed";
  readonly signatureHeader: string;
  readonly createdAtIso: string;
}

export interface WebhookRepository {
  saveEndpoint(record: StoredWebhookEndpoint): Promise<StoredWebhookEndpoint>;
  getEndpoint(tenantId: string, id: string): Promise<StoredWebhookEndpoint | null>;
  listEndpoints(tenantId: string): Promise<readonly StoredWebhookEndpoint[]>;
  listEndpointsPaginated(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly StoredWebhookEndpoint[]; nextCursor: string | null }>;
  updateEndpoint(
    tenantId: string,
    id: string,
    patch: Partial<Pick<StoredWebhookEndpoint, "targetUrl" | "eventTypes" | "active">>
  ): Promise<StoredWebhookEndpoint | null>;
  deleteEndpoint(tenantId: string, id: string): Promise<boolean>;
  recordDelivery(record: WebhookDeliveryRecord): Promise<WebhookDeliveryRecord>;
  listDeliveries(tenantId: string, endpointId?: string): Promise<readonly WebhookDeliveryRecord[]>;
}

const SSRF_BLOCKED_MSG = "SSRF_BLOCKED: Webhook targetUrl points to a restricted or non-HTTPS host.";

const RESTRICTED_HOSTNAMES = new Set(["localhost", "0.0.0.0", "::1", "metadata.google.internal"]);

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) {
    return false;
  }
  const first = Number(parts[0]);
  const second = Number(parts[1]);
  if (first === 10 || first === 127) return true;
  if (first === 169 && second === 254) return true;
  if (first === 192 && second === 168) return true;
  return first === 172 && second >= 16 && second <= 31;
}

function isPrivateIpv6(host: string): boolean {
  if (!host.includes(":")) return false;
  return host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80");
}

function isPrivateOrRestrictedHost(hostname: string): boolean {
  const normalized = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (RESTRICTED_HOSTNAMES.has(normalized)) return true;
  if (normalized.endsWith(".local") || normalized.endsWith(".internal")) return true;
  return isPrivateIpv4(normalized) || isPrivateIpv6(normalized);
}

export function assertSafeWebhookUrl(targetUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new Error(SSRF_BLOCKED_MSG);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(SSRF_BLOCKED_MSG);
  }
  if (isPrivateOrRestrictedHost(parsed.hostname)) {
    throw new Error(SSRF_BLOCKED_MSG);
  }
  return parsed;
}

function toPublicView(stored: StoredWebhookEndpoint): PublicWebhookEndpoint {
  return {
    id: stored.id,
    tenantId: stored.tenantId,
    targetUrl: stored.targetUrl,
    eventTypes: stored.eventTypes,
    secretKeyId: stored.secretKeyId,
    active: stored.active,
  };
}

/**
 * R22-F08 (PR #49 Production Upgrade):
 * Fixes INC-03 plaintext signingSecret leak in API responses, replaces FNV-1a with real
 * WebCrypto HMAC-SHA256 payload signatures + AES-256-GCM secret-at-rest encryption using
 * purpose-derived keys, enforces SSRF URL validation, records deliveries, and scopes
 * degradedMode strictly per tenant.
 */
export class ProductionWebhookService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: WebhookRepository,
    private readonly masterKey: string
  ) {}

  setTenantDegradedMode(tenantId: string, degraded: boolean): void {
    if (degraded) this.degradedTenants.add(tenantId);
    else this.degradedTenants.delete(tenantId);
  }

  isTenantDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  async registerEndpoint(params: {
    id: string;
    tenantId: string;
    targetUrl: string;
    eventTypes: readonly string[];
    signingSecret: string;
    secretKeyId: string;
  }): Promise<PublicWebhookEndpoint> {
    assertSafeWebhookUrl(params.targetUrl);
    if (params.signingSecret.length < 16) {
      throw new Error("Webhook signingSecret must be at least 16 characters.");
    }
    const aesKey = await derivePurposeKeyHex(this.masterKey, "aes-encryption");
    const { cipherHex, ivHex } = await encryptAes256Gcm(aesKey, params.signingSecret);
    const saved = await this.repo.saveEndpoint({
      id: params.id,
      tenantId: params.tenantId,
      targetUrl: params.targetUrl,
      eventTypes: params.eventTypes,
      secretCipher: cipherHex,
      secretIvHex: ivHex,
      secretKeyId: params.secretKeyId,
      active: true,
    });
    return toPublicView(saved);
  }

  async getPublicEndpointById(tenantId: string, id: string): Promise<PublicWebhookEndpoint | null> {
    const endpoint = await this.repo.getEndpoint(tenantId, id);
    if (!endpoint || endpoint.tenantId !== tenantId) {
      return null;
    }
    return toPublicView(endpoint);
  }

  async listPublicEndpoints(tenantId: string): Promise<readonly PublicWebhookEndpoint[]> {
    const endpoints = await this.repo.listEndpoints(tenantId);
    return endpoints.map(toPublicView);
  }

  async listPublicEndpointsPaginated(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly PublicWebhookEndpoint[]; nextCursor: string | null }> {
    const page = await this.repo.listEndpointsPaginated(tenantId, opts);
    return {
      items: page.items.map(toPublicView),
      nextCursor: page.nextCursor,
    };
  }

  async updateEndpoint(
    tenantId: string,
    id: string,
    patch: Partial<Pick<StoredWebhookEndpoint, "targetUrl" | "eventTypes" | "active">>
  ): Promise<PublicWebhookEndpoint | null> {
    if (patch.targetUrl !== undefined) {
      assertSafeWebhookUrl(patch.targetUrl);
    }
    const updated = await this.repo.updateEndpoint(tenantId, id, patch);
    return updated ? toPublicView(updated) : null;
  }

  async deleteEndpoint(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteEndpoint(tenantId, id);
  }

  async listDeliveries(tenantId: string, endpointId?: string): Promise<readonly WebhookDeliveryRecord[]> {
    return this.repo.listDeliveries(tenantId, endpointId);
  }

  async signDeliveryPayload(
    tenantId: string,
    endpointId: string,
    timestampSec: number,
    bodyJson: string,
    eventType = "survey.response"
  ): Promise<{ signatureHeader: string; degraded: boolean; deliveryId: string }> {
    const endpoint = await this.repo.getEndpoint(tenantId, endpointId);
    if (!endpoint || endpoint.tenantId !== tenantId) {
      throw new Error("Webhook endpoint not found in tenant scope.");
    }
    const aesKey = await derivePurposeKeyHex(this.masterKey, "aes-encryption");
    const secret = await decryptAes256Gcm(aesKey, endpoint.secretCipher, endpoint.secretIvHex);
    const mac = await signHmacSha256(secret, `${timestampSec}.${bodyJson}`);
    const signatureHeader = `t=${timestampSec},v1=${mac}`;
    const deliveryId = crypto.randomUUID();
    await this.repo.recordDelivery({
      id: deliveryId,
      tenantId,
      endpointId,
      eventType,
      status: "signed",
      signatureHeader,
      createdAtIso: new Date(timestampSec * 1000).toISOString(),
    });
    return {
      signatureHeader,
      degraded: this.degradedTenants.has(tenantId),
      deliveryId,
    };
  }
}
