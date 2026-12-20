import { derivePurposeKeyHex, sha256Hex, signHmacSha256, verifyHmacSha256 } from "../crypto";
import type { F40PlatformIntegrationRecord, F40PlatformIntegrationRepository } from "./prisma-repositories";
import { BATCH8_CONTRACTS, type CloudEventEnvelope, type F40PlatformIntegrationInput } from "./schemas";

export class F40DomainError extends Error {
  public constructor(
    public readonly statusCode: 400 | 401,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "F40DomainError";
  }
}

export interface VerifiedOidcClaims {
  readonly sub: string;
  readonly iss: string;
  readonly exp: number;
  readonly tenantId?: string;
}

export interface F40PlatformIntegrationResult {
  readonly record: F40PlatformIntegrationRecord;
  readonly verifiedClaims: VerifiedOidcClaims;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly targetPlatform: string;
    readonly verifiedOidcSub: string;
    readonly standalonePreserved: boolean;
  }>;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/");
  const decoded = Buffer.from(padded, "base64").toString("utf8");
  const parsed: unknown = JSON.parse(decoded);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new F40DomainError(401, "INVALID_OIDC_JWT", "OIDC JWT segment is not a JSON object");
  }
  return parsed as Record<string, unknown>;
}

export async function signHs256OidcJwt(
  payload: Record<string, unknown>,
  signingSecret: string
): Promise<string> {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingKeyHex = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  const sigHex = await signHmacSha256(signingKeyHex, `${headerB64}.${payloadB64}`);
  return `${headerB64}.${payloadB64}.${sigHex}`;
}

async function verifySignedOidcJwt(
  token: string,
  expectedIssuer: string,
  signingSecret: string
): Promise<VerifiedOidcClaims> {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new F40DomainError(401, "INVALID_OIDC_JWT", "OIDC token must be a signed 3-part JWT");
  }
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = decodeBase64UrlJson(parts[0]);
    payload = decodeBase64UrlJson(parts[1]);
  } catch {
    throw new F40DomainError(401, "INVALID_OIDC_JWT", "Malformed OIDC JWT encoding");
  }

  // Explicitly close PR #81 unsigned OIDC JWT bypass: reject alg:none and non-HS256 headers.
  if (header.alg !== "HS256") {
    throw new F40DomainError(401, "UNSIGNED_OIDC_JWT_REJECTED", "Unsigned or unsupported OIDC JWT algorithm");
  }

  const signingKeyHex = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  const signatureValid = await verifyHmacSha256(signingKeyHex, `${parts[0]}.${parts[1]}`, parts[2]);
  if (!signatureValid) {
    throw new F40DomainError(
      401,
      "INVALID_OIDC_SIGNATURE",
      "OIDC JWT HMAC-SHA256 signature verification failed"
    );
  }

  const sub = typeof payload.sub === "string" ? payload.sub : "";
  const iss = typeof payload.iss === "string" ? payload.iss : "";
  const exp = typeof payload.exp === "number" ? payload.exp : 0;
  const nowSec = Math.floor(Date.now() / 1000);

  if (!sub || iss !== expectedIssuer || exp <= nowSec) {
    throw new F40DomainError(
      401,
      "INVALID_OIDC_CLAIMS",
      "OIDC JWT claims missing, issuer mismatch, or expired"
    );
  }

  return {
    sub,
    iss,
    exp,
    tenantId: typeof payload.tenantId === "string" ? payload.tenantId : undefined,
  };
}

export async function processPlatformIntegration(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F40PlatformIntegrationInput;
  readonly signingSecret: string;
  readonly repository: F40PlatformIntegrationRepository;
}): Promise<F40PlatformIntegrationResult> {
  const verifiedClaims = await verifySignedOidcJwt(
    params.input.oidcIdToken,
    params.input.expectedIssuer,
    params.signingSecret
  );

  if (verifiedClaims.tenantId && verifiedClaims.tenantId !== params.tenantId) {
    throw new F40DomainError(
      401,
      "OIDC_TENANT_MISMATCH",
      "OIDC token tenant claim does not match authenticated tenant"
    );
  }

  const degraded = Boolean(params.input.simulatePlatformDegraded);
  const sortedRepos = Array.from(new Set(params.input.integratedRepos)).sort();
  const claimDigestHex = await sha256Hex(
    `${params.tenantId}|${params.input.targetPlatform}|${verifiedClaims.sub}|${sortedRepos.join(",")}`
  );
  const status = degraded ? "standalone_degraded_isolated" : "integrated_verified";
  const cloudEventId = `evt_f40_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    targetPlatform: params.input.targetPlatform,
    sdkContractVersion: params.input.sdkContractVersion,
    verifiedOidcSub: verifiedClaims.sub,
    verifiedOidcIssuer: verifiedClaims.iss,
    integratedReposJson: sortedRepos,
    standalonePreserved: params.input.standalonePreserved,
    claimDigestHex,
    status,
    degradedFallback: degraded,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly targetPlatform: string;
    readonly verifiedOidcSub: string;
    readonly standalonePreserved: boolean;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH8_CONTRACTS.f40.routeSlug}`,
    type: BATCH8_CONTRACTS.f40.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      targetPlatform: record.targetPlatform,
      verifiedOidcSub: record.verifiedOidcSub,
      standalonePreserved: record.standalonePreserved,
    },
  };

  return { record, verifiedClaims, degraded, cloudEvent };
}

export async function getPlatformIntegrationById(
  tenantId: string,
  id: string,
  repository: F40PlatformIntegrationRepository
): Promise<F40PlatformIntegrationRecord | null> {
  if (!tenantId || !id) {
    return null;
  }
  const records = await repository.listByTenant(tenantId, 100);
  const match = records.find((record) => record.id === id);
  if (!match || match.tenantId !== tenantId) {
    return null;
  }
  return match;
}
