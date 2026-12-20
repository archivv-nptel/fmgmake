import { derivePurposeKeyHex, sha256Hex, signHmacSha256 } from "../crypto";
import type {
  F46EsignEnvelopeRecord,
  F46EsignEnvelopeRepository,
  F46SignerEntry,
} from "./prisma-repositories";
import { BATCH10_CONTRACTS, type CloudEventEnvelope, type F46EsignInput } from "./schemas";

export interface F46EsignResult {
  readonly record: F46EsignEnvelopeRecord;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly submissionId: string;
    readonly signerCount: number;
    readonly documentSha256Hex: string;
    readonly outboxStatus: string;
  }>;
}

export async function processEsignEnvelope(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F46EsignInput;
  readonly signingSecret: string;
  readonly repository: F46EsignEnvelopeRepository;
}): Promise<F46EsignResult> {
  // Explicitly close PR #87: support ordered multi-signer list + real WebCrypto SHA-256 document seal.
  const signersJson: readonly F46SignerEntry[] = params.input.signers.map((signer, index) => ({
    name: signer.name,
    email: signer.email.toLowerCase(),
    role: signer.role,
    order: index + 1,
  }));

  const documentSha256Hex = await sha256Hex(params.input.documentContent);
  const sealPayload = [
    params.tenantId,
    params.input.formId,
    params.input.submissionId,
    params.input.complianceProfile,
    documentSha256Hex,
    ...signersJson.map((s) => `${String(s.order)}:${s.email}:${s.role}`),
  ].join("|");
  const hmacKey = await derivePurposeKeyHex(params.signingSecret, "hmac-signing");
  const sealSignatureHex = await signHmacSha256(hmacKey, sealPayload);

  const degraded = Boolean(params.input.simulateR33Degraded);
  const outboxStatus = degraded ? "outbox_retry_hold" : "dispatched_sealed";
  const cloudEventId = `evt_f46_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    formId: params.input.formId,
    submissionId: params.input.submissionId,
    signersJson,
    documentSha256Hex,
    sealSignatureHex,
    complianceProfile: params.input.complianceProfile,
    outboxStatus,
    degradedFallback: degraded,
    cloudEventId,
  });

  return {
    record,
    degraded,
    cloudEvent: {
      specversion: "1.0",
      id: cloudEventId,
      source: `/fmgmake/${BATCH10_CONTRACTS.f46.routeSlug}`,
      type: BATCH10_CONTRACTS.f46.cloudEventType,
      subject: record.id,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        recordId: record.id,
        tenantId: params.tenantId,
        submissionId: record.submissionId,
        signerCount: signersJson.length,
        documentSha256Hex: record.documentSha256Hex,
        outboxStatus: record.outboxStatus,
      },
    },
  };
}

export async function getEsignEnvelopeById(
  tenantId: string,
  id: string,
  repository: F46EsignEnvelopeRepository
): Promise<F46EsignEnvelopeRecord | null> {
  if (repository.findById) {
    const row = await repository.findById(tenantId, id);
    return row && row.tenantId === tenantId ? row : null;
  }
  const rows = await repository.listByTenant(tenantId, 100);
  return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
}
