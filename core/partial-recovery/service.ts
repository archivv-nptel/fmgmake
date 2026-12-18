import {
  type ActorContext,
  type AutosaveDraftInput,
  type AutosaveDraftResult,
  type CompletionLiftStats,
  type DraftFieldValue,
  type DraftFields,
  type EncryptedPayloadEnvelope,
  PARTIAL_RECOVERY_TTL_MS,
  PartialRecoveryError,
  type PartialRecoveryServiceOptions,
  type PartialSubmissionDraft,
  type PurgeExpiredResult,
  type RebacRole,
  type RecoveryReminderPayload,
  type RecoveryReminderRequest,
  type ResumeDraftResult,
} from "./types";

const FNV1A_32_OFFSET = 0x811c9dc5;
const FNV1A_32_PRIME = 0x01000193;
const FNV1A_ALT_OFFSET = 0x9e3779b9;

const WRITE_ROLES: ReadonlySet<RebacRole> = new Set(["owner", "admin", "editor", "system"]);

const PURGE_ROLES: ReadonlySet<RebacRole> = new Set(["owner", "admin", "system"]);

function fnv1a32(input: string, offsetBasis: number): number {
  let hash = offsetBasis >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_32_PRIME) >>> 0;
  }
  return hash >>> 0;
}

export function computeFnv1aDigest(payload: string, secret: string): string {
  const laneA = fnv1a32(`${secret}|A|${payload}`, FNV1A_32_OFFSET);
  const laneB = fnv1a32(`${payload}|B|${secret}`, FNV1A_ALT_OFFSET);
  return `${laneA.toString(16).padStart(8, "0")}${laneB.toString(16).padStart(8, "0")}`;
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function encodeUtf8Bytes(text: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return bytes;
}

function decodeUtf8Bytes(bytes: readonly number[]): string {
  let output = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    if (b0 < 0x80) {
      output += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0) {
      const b1 = bytes[i + 1] ?? 0;
      output += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
    } else {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      output += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      i += 3;
    }
  }
  return output;
}

function bytesToHex(bytes: readonly number[]): string {
  let hex = "";
  for (const byte of bytes) {
    hex += (byte & 0xff).toString(16).padStart(2, "0");
  }
  return hex;
}

function hexToBytes(hex: string): number[] {
  if (hex.length % 2 !== 0) {
    throw new PartialRecoveryError("INVALID_TOKEN", "Encrypted payload hex length is invalid.", 400);
  }
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    const parsed = Number.parseInt(hex.slice(i, i + 2), 16);
    if (Number.isNaN(parsed)) {
      throw new PartialRecoveryError("INVALID_TOKEN", "Encrypted payload contains invalid hex bytes.", 400);
    }
    bytes.push(parsed);
  }
  return bytes;
}

function xorWithKeystream(bytes: readonly number[], secret: string, nonce: string): number[] {
  const result: number[] = [];
  let blockIndex = 0;
  let blockWord = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    const offset = i % 4;
    if (offset === 0) {
      blockWord = fnv1a32(`${secret}|ks|${nonce}|${blockIndex}`, FNV1A_32_OFFSET);
      blockIndex += 1;
    }
    const mask = (blockWord >>> (offset * 8)) & 0xff;
    result.push((bytes[i] ?? 0) ^ mask);
  }
  return result;
}

function isDraftFieldValue(value: unknown): value is DraftFieldValue {
  return (
    value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean"
  );
}

function parseDraftFieldsJson(raw: string): Record<string, DraftFieldValue> {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PartialRecoveryError("INVALID_TOKEN", "Decrypted payload is not a valid field map.", 400);
  }
  const fields: Record<string, DraftFieldValue> = {};
  for (const [key, val] of Object.entries(parsed)) {
    if (!isDraftFieldValue(val)) {
      throw new PartialRecoveryError(
        "INVALID_TOKEN",
        `Decrypted field "${key}" has unsupported value type.`,
        400
      );
    }
    fields[key] = val;
  }
  return fields;
}

function assertActor(actor: ActorContext): void {
  if (!actor.tenantId.trim() || !actor.actorId.trim()) {
    throw new PartialRecoveryError(
      "UNAUTHORIZED",
      "Actor context requires non-empty tenantId and actorId.",
      401
    );
  }
  if (actor.roles.length === 0) {
    throw new PartialRecoveryError("FORBIDDEN", "Actor context must include at least one ReBAC role.", 403);
  }
}

function assertRole(actor: ActorContext, allowed: ReadonlySet<RebacRole>, actionLabel: string): void {
  assertActor(actor);
  const hasRole = actor.roles.some((role) => allowed.has(role));
  if (!hasRole) {
    throw new PartialRecoveryError(
      "FORBIDDEN",
      `Actor "${actor.actorId}" lacks permission to ${actionLabel}.`,
      403
    );
  }
}

function validateAutosaveInput(input: AutosaveDraftInput): void {
  if (!input.formId.trim()) {
    throw new PartialRecoveryError("INVALID_INPUT", "formId is required.", 400);
  }
  if (!input.respondentEmail.includes("@")) {
    throw new PartialRecoveryError("INVALID_INPUT", "A valid respondentEmail is required.", 400);
  }
  if (!Number.isInteger(input.totalPages) || input.totalPages < 1) {
    throw new PartialRecoveryError("INVALID_INPUT", "totalPages must be a positive integer.", 400);
  }
  if (
    !Number.isInteger(input.currentPageIndex) ||
    input.currentPageIndex < 0 ||
    input.currentPageIndex >= input.totalPages
  ) {
    throw new PartialRecoveryError(
      "INVALID_INPUT",
      "currentPageIndex must be within [0, totalPages - 1].",
      400
    );
  }
}

function roundRate(value: number): number {
  return Math.round(value * 10000) / 10000;
}

interface ParsedResumeToken {
  readonly draftId: string;
  readonly tenantId: string;
  readonly expiresAt: number;
  readonly signature: string;
}

function parseResumeToken(token: string): ParsedResumeToken {
  const parts = token.split(".");
  if (parts.length !== 4) {
    throw new PartialRecoveryError("INVALID_TOKEN", "Malformed magic-link resume token.", 400);
  }
  const draftId = parts[0] ?? "";
  const tenantId = parts[1] ?? "";
  const expiresRaw = parts[2] ?? "";
  const signature = parts[3] ?? "";
  const expiresAt = Number(expiresRaw);

  if (!draftId || !tenantId || !signature || !Number.isInteger(expiresAt) || expiresAt <= 0) {
    throw new PartialRecoveryError("INVALID_TOKEN", "Resume token contains invalid segments.", 400);
  }
  return { draftId, tenantId, expiresAt, signature };
}

interface StoredDraftEntry {
  draft: PartialSubmissionDraft;
  activeToken: string;
}

export class PartialRecoveryService {
  private readonly signingSecret: string;
  private readonly keyId: string;
  private readonly baseResumeUrl: string;
  private readonly ttlMs: number;
  private readonly drafts = new Map<string, StoredDraftEntry>();
  private sequence = 0;

  constructor(options: PartialRecoveryServiceOptions = {}) {
    this.signingSecret = options.signingSecret ?? "fmgmake-r22-f42-edge-recovery-secret";
    this.keyId = options.keyId ?? "edge-kms-v1";
    this.baseResumeUrl = options.baseResumeUrl ?? "https://forms.fmgmake.local/resume";
    this.ttlMs = options.ttlMs ?? PARTIAL_RECOVERY_TTL_MS;
  }

  private encryptPayload(fields: DraftFields, draftId: string, nowMs: number): EncryptedPayloadEnvelope {
    this.sequence += 1;
    const nonce = computeFnv1aDigest(`${draftId}|${nowMs}|${this.sequence}`, this.signingSecret);
    const plainBytes = encodeUtf8Bytes(JSON.stringify(fields));
    const cipherBytes = xorWithKeystream(plainBytes, this.signingSecret, nonce);
    const ciphertext = bytesToHex(cipherBytes);
    const integrityMac = computeFnv1aDigest(
      `${this.keyId}|${nonce}|${ciphertext}|${nowMs}`,
      this.signingSecret
    );
    return {
      algorithm: "fnv1a-xor-v1",
      keyId: this.keyId,
      nonce,
      ciphertext,
      integrityMac,
      encryptedAt: nowMs,
    };
  }

  private decryptPayload(envelope: EncryptedPayloadEnvelope): Record<string, DraftFieldValue> {
    const expectedMac = computeFnv1aDigest(
      `${envelope.keyId}|${envelope.nonce}|${envelope.ciphertext}|${envelope.encryptedAt}`,
      this.signingSecret
    );
    if (!constantTimeEquals(envelope.integrityMac, expectedMac)) {
      throw new PartialRecoveryError(
        "INVALID_TOKEN",
        "Encrypted draft envelope failed integrity verification.",
        400
      );
    }
    const cipherBytes = hexToBytes(envelope.ciphertext);
    const plainBytes = xorWithKeystream(cipherBytes, this.signingSecret, envelope.nonce);
    return parseDraftFieldsJson(decodeUtf8Bytes(plainBytes));
  }

  private signResumeToken(draftId: string, tenantId: string, expiresAt: number): string {
    const signature = computeFnv1aDigest(`${draftId}|${tenantId}|${expiresAt}`, this.signingSecret);
    return `${draftId}.${tenantId}.${expiresAt}.${signature}`;
  }

  private buildDraftId(tenantId: string, formId: string, respondentEmail: string, nowMs: number): string {
    this.sequence += 1;
    const digest = computeFnv1aDigest(
      `${tenantId}|${formId}|${respondentEmail}|${nowMs}|${this.sequence}`,
      this.signingSecret
    );
    return `drf_${digest}`;
  }

  autosaveDraft(actor: ActorContext, input: AutosaveDraftInput): AutosaveDraftResult {
    assertRole(actor, WRITE_ROLES, "autosave partial drafts");
    validateAutosaveInput(input);

    const nowMs = input.nowMs ?? Date.now();
    const draftId =
      input.draftId?.trim() || this.buildDraftId(actor.tenantId, input.formId, input.respondentEmail, nowMs);

    const existing = this.drafts.get(draftId);
    if (existing) {
      if (existing.draft.tenantId !== actor.tenantId) {
        throw new PartialRecoveryError(
          "FORBIDDEN",
          "Cannot overwrite a draft belonging to another tenant.",
          403
        );
      }
      if (existing.draft.status === "completed") {
        throw new PartialRecoveryError(
          "ALREADY_COMPLETED",
          "Completed submissions cannot be autosaved.",
          409
        );
      }
    }

    const createdAt = existing ? existing.draft.createdAt : nowMs;
    const expiresAt = nowMs + this.ttlMs;
    const envelope = this.encryptPayload(input.fields, draftId, nowMs);
    const resumeToken = this.signResumeToken(draftId, actor.tenantId, expiresAt);
    const resumeTokenHash = computeFnv1aDigest(resumeToken, this.signingSecret);

    const draft: PartialSubmissionDraft = {
      draftId,
      tenantId: actor.tenantId,
      formId: input.formId,
      respondentEmail: input.respondentEmail,
      currentPageIndex: input.currentPageIndex,
      totalPages: input.totalPages,
      status: existing?.draft.status === "resumed" ? "resumed" : "in_progress",
      envelope,
      resumeTokenHash,
      createdAt,
      updatedAt: nowMs,
      expiresAt,
      ...(existing?.draft.resumedAt !== undefined ? { resumedAt: existing.draft.resumedAt } : {}),
      reminderCount: existing ? existing.draft.reminderCount : 0,
    };

    this.drafts.set(draftId, { draft, activeToken: resumeToken });

    return {
      draft,
      resumeToken,
      magicLinkPath: `${this.baseResumeUrl}?token=${encodeURIComponent(resumeToken)}`,
    };
  }

  resumeDraft(actor: ActorContext, resumeToken: string, nowMs = Date.now()): ResumeDraftResult {
    assertActor(actor);
    const parsed = parseResumeToken(resumeToken);
    const expectedSig = computeFnv1aDigest(
      `${parsed.draftId}|${parsed.tenantId}|${parsed.expiresAt}`,
      this.signingSecret
    );
    if (!constantTimeEquals(parsed.signature, expectedSig)) {
      throw new PartialRecoveryError("INVALID_TOKEN", "Magic-link resume token signature is invalid.", 400);
    }
    if (parsed.tenantId !== actor.tenantId) {
      throw new PartialRecoveryError(
        "FORBIDDEN",
        "Resume token does not belong to the authenticated tenant.",
        403
      );
    }

    const entry = this.drafts.get(parsed.draftId);
    if (!entry || entry.draft.tenantId !== actor.tenantId) {
      throw new PartialRecoveryError("NOT_FOUND", "Partial submission draft was not found.", 404);
    }

    const tokenHash = computeFnv1aDigest(resumeToken, this.signingSecret);
    if (!constantTimeEquals(tokenHash, entry.draft.resumeTokenHash)) {
      throw new PartialRecoveryError(
        "INVALID_TOKEN",
        "Resume token has been superseded or tampered with.",
        400
      );
    }

    if (nowMs > parsed.expiresAt || nowMs > entry.draft.expiresAt) {
      throw new PartialRecoveryError(
        "EXPIRED_DRAFT",
        "Partial submission draft has exceeded its 14-day TTL.",
        410
      );
    }

    if (entry.draft.status === "completed") {
      throw new PartialRecoveryError(
        "ALREADY_COMPLETED",
        "Draft has already been submitted and completed.",
        409
      );
    }

    const fields = this.decryptPayload(entry.draft.envelope);
    const updatedDraft: PartialSubmissionDraft = {
      ...entry.draft,
      status: "resumed",
      resumedAt: entry.draft.resumedAt ?? nowMs,
      updatedAt: nowMs,
    };
    this.drafts.set(parsed.draftId, {
      draft: updatedDraft,
      activeToken: entry.activeToken,
    });

    return {
      draftId: updatedDraft.draftId,
      formId: updatedDraft.formId,
      respondentEmail: updatedDraft.respondentEmail,
      currentPageIndex: updatedDraft.currentPageIndex,
      totalPages: updatedDraft.totalPages,
      status: updatedDraft.status,
      fields,
      expiresAt: updatedDraft.expiresAt,
    };
  }

  completeDraft(actor: ActorContext, draftId: string, nowMs = Date.now()): PartialSubmissionDraft {
    assertRole(actor, WRITE_ROLES, "complete partial drafts");
    const entry = this.drafts.get(draftId);
    if (!entry) {
      throw new PartialRecoveryError("NOT_FOUND", `Draft "${draftId}" was not found.`, 404);
    }
    if (entry.draft.tenantId !== actor.tenantId) {
      throw new PartialRecoveryError(
        "FORBIDDEN",
        "Cannot complete a draft belonging to another tenant.",
        403
      );
    }
    if (nowMs > entry.draft.expiresAt) {
      throw new PartialRecoveryError("EXPIRED_DRAFT", "Cannot complete an expired partial draft.", 410);
    }
    if (entry.draft.status === "completed") {
      return entry.draft;
    }

    const completedDraft: PartialSubmissionDraft = {
      ...entry.draft,
      status: "completed",
      completedAt: nowMs,
      updatedAt: nowMs,
    };
    this.drafts.set(draftId, {
      draft: completedDraft,
      activeToken: entry.activeToken,
    });
    return completedDraft;
  }

  purgeExpiredDrafts(actor: ActorContext, nowMs = Date.now()): PurgeExpiredResult {
    assertRole(actor, PURGE_ROLES, "purge expired PII drafts");
    const purgedDraftIds: string[] = [];
    let remainingCount = 0;

    for (const [draftId, entry] of this.drafts.entries()) {
      if (entry.draft.tenantId !== actor.tenantId) {
        continue;
      }
      const isUnfinished = entry.draft.status !== "completed";
      const isExpired = nowMs > entry.draft.expiresAt;
      if (isUnfinished && isExpired) {
        this.drafts.delete(draftId);
        purgedDraftIds.push(draftId);
      } else {
        remainingCount += 1;
      }
    }

    return {
      purgedDraftIds,
      purgedCount: purgedDraftIds.length,
      remainingCount,
      sweptAt: nowMs,
    };
  }

  listDrafts(actor: ActorContext, formId?: string): readonly PartialSubmissionDraft[] {
    assertActor(actor);
    const results: PartialSubmissionDraft[] = [];
    for (const entry of this.drafts.values()) {
      if (entry.draft.tenantId !== actor.tenantId) {
        continue;
      }
      if (formId && entry.draft.formId !== formId) {
        continue;
      }
      results.push(entry.draft);
    }
    return results;
  }

  getCompletionLiftStats(actor: ActorContext, formId?: string, nowMs = Date.now()): CompletionLiftStats {
    assertActor(actor);
    const matching = this.listDrafts(actor, formId);
    let resumedCount = 0;
    let completedFromStartCount = 0;
    let completedAfterResumeCount = 0;
    let expiredCount = 0;

    for (const draft of matching) {
      const wasResumed = draft.resumedAt !== undefined;
      if (wasResumed) {
        resumedCount += 1;
      }
      if (draft.status === "completed") {
        if (wasResumed) {
          completedAfterResumeCount += 1;
        } else {
          completedFromStartCount += 1;
        }
      } else if (nowMs > draft.expiresAt) {
        expiredCount += 1;
      }
    }

    const totalDrafts = matching.length;
    const baselineCompletionRate = totalDrafts === 0 ? 0 : roundRate(completedFromStartCount / totalDrafts);
    const recoveredCompletionRate =
      totalDrafts === 0 ? 0 : roundRate((completedFromStartCount + completedAfterResumeCount) / totalDrafts);
    const completionLiftPoints = roundRate((recoveredCompletionRate - baselineCompletionRate) * 100);

    return {
      tenantId: actor.tenantId,
      ...(formId ? { formId } : {}),
      totalDrafts,
      resumedCount,
      completedFromStartCount,
      completedAfterResumeCount,
      expiredCount,
      baselineCompletionRate,
      recoveredCompletionRate,
      completionLiftPoints,
    };
  }

  generateRecoveryReminders(
    actor: ActorContext,
    request: RecoveryReminderRequest
  ): readonly RecoveryReminderPayload[] {
    assertRole(actor, WRITE_ROLES, "generate recovery reminders");
    const nowMs = request.nowMs ?? Date.now();
    const minIdleMs = request.minIdleMs ?? 0;
    const payloads: RecoveryReminderPayload[] = [];

    for (const [draftId, entry] of this.drafts.entries()) {
      const { draft, activeToken } = entry;
      if (draft.tenantId !== actor.tenantId) {
        continue;
      }
      if (request.formId && draft.formId !== request.formId) {
        continue;
      }
      if (draft.status === "completed" || nowMs > draft.expiresAt) {
        continue;
      }
      if (nowMs - draft.updatedAt < minIdleMs) {
        continue;
      }

      const nextCount = draft.reminderCount + 1;
      const updatedDraft: PartialSubmissionDraft = {
        ...draft,
        reminderCount: nextCount,
      };
      this.drafts.set(draftId, { draft: updatedDraft, activeToken });

      const reminderId = `rem_${computeFnv1aDigest(
        `${draftId}|${request.channel}|${nextCount}|${nowMs}`,
        this.signingSecret
      )}`;
      payloads.push({
        reminderId,
        channel: request.channel,
        tenantId: draft.tenantId,
        formId: draft.formId,
        draftId: draft.draftId,
        recipientEmail: draft.respondentEmail,
        resumePageIndex: draft.currentPageIndex,
        totalPages: draft.totalPages,
        magicLinkUrl: `${this.baseResumeUrl}?token=${encodeURIComponent(activeToken)}`,
        expiresAt: draft.expiresAt,
        dispatchedAt: nowMs,
      });
    }

    return payloads;
  }
}

export function createPartialRecoveryService(
  options?: PartialRecoveryServiceOptions
): PartialRecoveryService {
  return new PartialRecoveryService(options);
}
