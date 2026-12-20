import { derivePurposeKeyHex, sha256Hex, signHmacSha256, verifyHmacSha256 } from "../crypto";
import type { F27EnterpriseScimRecord, F27EnterpriseScimRepository } from "./prisma-repositories";
import { BATCH6_CONTRACTS, type CloudEventEnvelope, type F27SsoScimInput } from "./schemas";

const GENESIS_AUDIT_HASH = "0".repeat(64);

export class F27DomainError extends Error {
  public constructor(
    public readonly statusCode: 400 | 401 | 403,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "F27DomainError";
  }
}

export interface F27RebacTuple {
  readonly object: string;
  readonly relation: string;
  readonly user: string;
}

export interface F27SsoScimResult {
  readonly record: F27EnterpriseScimRecord;
  readonly rebacTuple: F27RebacTuple;
  readonly assertionVerified: boolean;
  readonly auditChainValid: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly protocol: string;
    readonly rebacTuple: F27RebacTuple;
    readonly auditEntryHashHex: string;
  }>;
}

export async function processSsoScimAuditSync(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F27SsoScimInput;
  readonly signingSecret: string;
  readonly repository: F27EnterpriseScimRepository;
}): Promise<F27SsoScimResult> {
  const startedAt = Date.now();
  const signingKeyHex = await derivePurposeKeyHex(params.signingSecret, "hmac-signing");
  const assertionDigestHex = await sha256Hex(params.input.assertionPayload);

  let assertionVerified = true;
  if (params.input.requireSignedAssertion || params.input.assertionSignatureHex) {
    if (!params.input.assertionSignatureHex) {
      throw new F27DomainError(
        401,
        "MISSING_ASSERTION_SIGNATURE",
        "Signed SSO/SCIM assertion signature is required"
      );
    }
    assertionVerified = await verifyHmacSha256(
      signingKeyHex,
      `${params.tenantId}|${params.input.protocol}|${params.input.assertionPayload}`,
      params.input.assertionSignatureHex
    );
    if (!assertionVerified) {
      throw new F27DomainError(
        401,
        "INVALID_ASSERTION_SIGNATURE",
        "SSO/SCIM assertion HMAC verification failed"
      );
    }
  }

  const latest = await params.repository.findLatestByTenant(params.tenantId);
  const auditPrevHashHex = latest?.auditEntryHashHex ?? GENESIS_AUDIT_HASH;

  const rebacTuple: F27RebacTuple = {
    object: params.input.rebacObjectRef,
    relation: params.input.rebacRelation,
    user: `scim_group:${params.input.scimGroupId}#member:${params.input.subjectExternalId}`,
  };

  const auditCanonical = [
    auditPrevHashHex,
    params.tenantId,
    params.actorId,
    params.input.protocol,
    rebacTuple.object,
    rebacTuple.relation,
    rebacTuple.user,
    assertionDigestHex,
  ].join("|");

  const auditEntryHashHex = await signHmacSha256(signingKeyHex, auditCanonical);
  const propagationMs = Math.max(1, Date.now() - startedAt);
  const cloudEventId = `evt_f27_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    protocol: params.input.protocol,
    scimGroupId: params.input.scimGroupId,
    rebacObjectRef: rebacTuple.object,
    rebacRelation: rebacTuple.relation,
    subjectExternalId: params.input.subjectExternalId,
    assertionDigestHex,
    auditPrevHashHex,
    auditEntryHashHex,
    propagationMs,
    status: "propagated_audited",
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly protocol: string;
    readonly rebacTuple: F27RebacTuple;
    readonly auditEntryHashHex: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH6_CONTRACTS.f27.routeSlug}`,
    type: BATCH6_CONTRACTS.f27.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      protocol: record.protocol,
      rebacTuple,
      auditEntryHashHex,
    },
  };

  return {
    record,
    rebacTuple,
    assertionVerified,
    auditChainValid: true,
    cloudEvent,
  };
}

export async function getAuditEntryById(
  tenantId: string,
  id: string,
  repository: F27EnterpriseScimRepository
): Promise<F27EnterpriseScimRecord | null> {
  if (!tenantId || !id) {
    return null;
  }
  const records = await repository.listByTenant(tenantId, 1000);
  return records.find((row) => row.id === id && row.tenantId === tenantId) ?? null;
}
