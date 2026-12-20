import {
  decryptAes256Gcm,
  derivePurposeKeyHex,
  encryptAes256Gcm,
  sha256Hex,
  signHmacSha256,
} from "../crypto";
import type { F42PartialSubmissionRecord, F42PartialSubmissionRepository } from "./prisma-repositories";
import { BATCH9_CONTRACTS, type CloudEventEnvelope, type F42PartialSubmissionInput } from "./schemas";

const DAY_MS = 24 * 60 * 60 * 1000;

export class F42DomainError extends Error {
  public constructor(
    public readonly statusCode: 400 | 404 | 410,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "F42DomainError";
  }
}

export interface F42PartialSubmissionResult {
  readonly record: F42PartialSubmissionRecord;
  readonly resumeToken?: string;
  readonly decryptedDraftJson?: string;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly formId: string;
    readonly action: string;
    readonly encryptionAlg: string;
  }>;
}

function packAesEnvelope(ivHex: string, cipherHex: string): string {
  return Buffer.from(`${ivHex}:${cipherHex}`, "utf8").toString("base64");
}

function unpackAesEnvelope(encoded: string): { readonly ivHex: string; readonly cipherHex: string } {
  const raw = Buffer.from(encoded, "base64").toString("utf8");
  const sep = raw.indexOf(":");
  if (sep <= 0) {
    throw new F42DomainError(400, "CORRUPT_CIPHERTEXT", "Stored AES-256-GCM envelope is malformed");
  }
  return { ivHex: raw.slice(0, sep), cipherHex: raw.slice(sep + 1) };
}

export async function processPartialSubmission(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F42PartialSubmissionInput;
  readonly signingSecret: string;
  readonly encryptionSecret: string;
  readonly repository: F42PartialSubmissionRepository;
}): Promise<F42PartialSubmissionResult> {
  if (params.input.action === "resume") {
    if (!params.input.resumeToken) {
      throw new F42DomainError(400, "MISSING_RESUME_TOKEN", "resumeToken is required for resume action");
    }
    const tokenHash = await sha256Hex(params.input.resumeToken);
    const found = await params.repository.findByTokenHash(params.tenantId, tokenHash);
    if (!found) {
      throw new F42DomainError(
        404,
        "RESUME_TOKEN_NOT_FOUND",
        "No partial submission matches this resume token"
      );
    }
    if (found.expiresAt.getTime() <= Date.now()) {
      throw new F42DomainError(410, "RESUME_TOKEN_EXPIRED", "Partial submission draft has expired");
    }
    const { ivHex, cipherHex } = unpackAesEnvelope(found.encryptedDraftB64);
    const aesKey = await derivePurposeKeyHex(params.encryptionSecret, "aes-encryption");
    const decryptedDraftJson = await decryptAes256Gcm(aesKey, cipherHex, ivHex);
    const cloudEventId = `evt_f42_${crypto.randomUUID()}`;
    return {
      record: found,
      decryptedDraftJson,
      cloudEvent: {
        specversion: "1.0",
        id: cloudEventId,
        source: `/fmgmake/${BATCH9_CONTRACTS.f42.routeSlug}`,
        type: BATCH9_CONTRACTS.f42.cloudEventType,
        subject: found.id,
        time: new Date().toISOString(),
        datacontenttype: "application/json",
        data: {
          recordId: found.id,
          tenantId: params.tenantId,
          formId: found.formId,
          action: "resume",
          encryptionAlg: found.encryptionAlg,
        },
      },
    };
  }

  if (!params.input.draftPayloadJson) {
    throw new F42DomainError(400, "MISSING_DRAFT_PAYLOAD", "draftPayloadJson is required for save action");
  }

  // Explicitly close PR #83 fnv1a-xor-v1 placeholder: encrypt unfinished PII with real WebCrypto AES-256-GCM.
  const aesKey = await derivePurposeKeyHex(params.encryptionSecret, "aes-encryption");
  const { cipherHex, ivHex } = await encryptAes256Gcm(aesKey, params.input.draftPayloadJson);
  const encryptedDraftB64 = packAesEnvelope(ivHex, cipherHex);
  const nonce = crypto.randomUUID();
  const hmacKey = await derivePurposeKeyHex(params.signingSecret, "hmac-signing");
  const resumeToken = await signHmacSha256(hmacKey, `${params.tenantId}|${params.input.formId}|${nonce}`);
  const resumeTokenHashHex = await sha256Hex(resumeToken);
  const expiresAt = new Date(Date.now() + params.input.ttlDays * DAY_MS);
  const cloudEventId = `evt_f42_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    formId: params.input.formId,
    resumeTokenHashHex,
    encryptedDraftB64,
    encryptionAlg: "aes-256-gcm",
    currentPage: params.input.currentPage,
    totalPages: params.input.totalPages,
    expiresAt,
    status: "saved_aes256gcm",
    cloudEventId,
  });

  return {
    record,
    resumeToken,
    cloudEvent: {
      specversion: "1.0",
      id: cloudEventId,
      source: `/fmgmake/${BATCH9_CONTRACTS.f42.routeSlug}`,
      type: BATCH9_CONTRACTS.f42.cloudEventType,
      subject: record.id,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        recordId: record.id,
        tenantId: params.tenantId,
        formId: record.formId,
        action: "save",
        encryptionAlg: record.encryptionAlg,
      },
    },
  };
}

export async function getPartialSubmissionById(
  tenantId: string,
  id: string,
  repository: F42PartialSubmissionRepository
): Promise<F42PartialSubmissionRecord | null> {
  if (repository.findById) {
    const row = await repository.findById(tenantId, id);
    return row && row.tenantId === tenantId ? row : null;
  }
  const rows = await repository.listByTenant(tenantId, 100);
  return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
}
