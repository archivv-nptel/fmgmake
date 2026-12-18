import {
  AmpPollServiceError,
  CLOUD_EVENT_TYPE,
  CONTRACT_TIER,
  FEATURE_ID,
  P95_LATENCY_BUDGET_MS,
} from "./types";
import type {
  ActorContext,
  CastVoteEventData,
  CastVoteInput,
  ClosePollEventData,
  ClosePollResult,
  CloudEventEnvelope,
  CompiledPollMarkup,
  CreatePollEventData,
  CreatePollInput,
  CreatePollResult,
  DegradedModeEventData,
  DegradedModeResult,
  LatencyMetrics,
  ListPollsOptions,
  ListPollsResult,
  PollEventData,
  PollOptionInput,
  PollOptionTally,
  PollRecord,
  PollTallySnapshot,
  VoteResult,
  VoteTokenPayload,
} from "./types";

const FNV_PRIME_32 = 0x01000193;
const FNV_OFFSET_PRIMARY = 0x811c9dc5;
const FNV_OFFSET_SECONDARY = 0x050c5d1f;
const DEFAULT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_LATENCY_SAMPLES = 512;

function fnv1aLane(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME_32) >>> 0;
  }
  return hash >>> 0;
}

/** Pure-TypeScript dual-lane FNV-1a hex digest (no crypto.createHash). */
export function fnv1aHex(input: string): string {
  const high = fnv1aLane(input, FNV_OFFSET_PRIMARY).toString(16).padStart(8, "0");
  const low = fnv1aLane(`${input}:r22-f06`, FNV_OFFSET_SECONDARY).toString(16).padStart(8, "0");
  return `${high}${low}`;
}

export function hashRecipient(recipientEmail: string, tenantId: string): string {
  const normalized = recipientEmail.trim().toLowerCase();
  return fnv1aHex(`${tenantId}:${normalized}`);
}

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function normalizeEndpointBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function buildStaticRedirectLinks(poll: PollRecord): string {
  const baseUrl = normalizeEndpointBaseUrl(poll.endpointBaseUrl);
  return poll.options
    .map((option) => {
      const href = `${baseUrl}/vote?pollId=${encodeURIComponent(poll.pollId)}&optionId=${encodeURIComponent(option.id)}`;
      return `<li style="margin:6px 0;"><a href="${escapeHtml(href)}" style="display:inline-block;padding:8px 14px;border:1px solid #1f2937;border-radius:6px;text-decoration:none;color:#111827;">${escapeHtml(option.label)}</a></li>`;
    })
    .join("");
}

function buildAmpInteractiveOptions(poll: PollRecord): string {
  return poll.options
    .map(
      (option) =>
        `<button type="submit" name="optionId" value="${escapeHtml(option.id)}" style="display:block;margin:6px 0;padding:8px 14px;">${escapeHtml(option.label)}</button>`
    )
    .join("");
}

export function compilePollMarkup(poll: PollRecord, degradedMode: boolean): CompiledPollMarkup {
  const safeQuestion = escapeHtml(poll.question);
  const staticItems = buildStaticRedirectLinks(poll);
  const staticHtml = `<div data-poll-id="${escapeHtml(poll.pollId)}" data-fallback-mode="static-redirect"><p><strong>${safeQuestion}</strong></p><ul style="list-style:none;padding:0;">${staticItems}</ul></div>`;

  if (degradedMode) {
    const degradedAmpHtml = `<!doctype html><html ⚡4email data-css-strict><head><meta charset="utf-8"><script async src="https://cdn.ampproject.org/v0.js"></script></head><body>${staticHtml}</body></html>`;
    return { ampHtml: degradedAmpHtml, staticHtml, degradedMode: true };
  }

  const actionUrl = `${normalizeEndpointBaseUrl(poll.endpointBaseUrl)}/vote`;
  const ampButtons = buildAmpInteractiveOptions(poll);
  const ampHtml = `<!doctype html><html ⚡4email data-css-strict><head><meta charset="utf-8"><script async src="https://cdn.ampproject.org/v0.js"></script><script async custom-element="amp-form" src="https://cdn.ampproject.org/v0/amp-form-0.1.js"></script></head><body><section data-poll-id="${escapeHtml(poll.pollId)}"><h2>${safeQuestion}</h2><form method="post" action-xhr="${escapeHtml(actionUrl)}"><input type="hidden" name="pollId" value="${escapeHtml(poll.pollId)}">${ampButtons}<div submit-success><template type="amp-mustache">Vote recorded.</template></div></form></section></body></html>`;

  return { ampHtml, staticHtml, degradedMode: false };
}

function computeTokenSignature(payload: VoteTokenPayload, secret: string): string {
  const canonical = [
    payload.pollId,
    payload.tenantId,
    payload.recipientHash,
    payload.nonce,
    String(payload.expiresAtMs),
    secret,
  ].join("|");
  return fnv1aHex(canonical);
}

export function signVoteToken(payload: VoteTokenPayload, secret: string): string {
  const sig = computeTokenSignature(payload, secret);
  return [
    encodeURIComponent(payload.pollId),
    encodeURIComponent(payload.tenantId),
    encodeURIComponent(payload.recipientHash),
    encodeURIComponent(payload.nonce),
    String(payload.expiresAtMs),
    sig,
  ].join(".");
}

export function verifyVoteToken(token: string, secret: string, nowMs: number): VoteTokenPayload {
  const parts = token.split(".");
  if (parts.length !== 6) {
    throw new AmpPollServiceError("VALIDATION_ERROR", 400, "Malformed vote token.");
  }

  const [rawPollId, rawTenantId, rawRecipientHash, rawNonce, rawExpires, providedSig] = parts;
  if (!rawPollId || !rawTenantId || !rawRecipientHash || !rawNonce || !rawExpires || !providedSig) {
    throw new AmpPollServiceError("VALIDATION_ERROR", 400, "Incomplete vote token.");
  }

  const expiresAtMs = Number(rawExpires);
  if (!Number.isFinite(expiresAtMs)) {
    throw new AmpPollServiceError("VALIDATION_ERROR", 400, "Invalid token expiry.");
  }

  const payload: VoteTokenPayload = {
    pollId: decodeURIComponent(rawPollId),
    tenantId: decodeURIComponent(rawTenantId),
    recipientHash: decodeURIComponent(rawRecipientHash),
    nonce: decodeURIComponent(rawNonce),
    expiresAtMs,
  };

  const expectedSig = computeTokenSignature(payload, secret);
  if (expectedSig !== providedSig) {
    throw new AmpPollServiceError("VALIDATION_ERROR", 400, "Invalid vote token signature.");
  }

  if (payload.expiresAtMs <= nowMs) {
    throw new AmpPollServiceError("VALIDATION_ERROR", 400, "Vote token has expired.");
  }

  return payload;
}

export function computeP95(samples: readonly number[]): number {
  if (samples.length === 0) {
    return 0;
  }
  const sorted = samples.toSorted((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[index] ?? 0;
}

function validatePollOptions(options: readonly PollOptionInput[]): void {
  if (options.length < 2 || options.length > 10) {
    throw new AmpPollServiceError("VALIDATION_ERROR", 400, "A poll must have between 2 and 10 options.");
  }
  const seen = new Set<string>();
  for (const opt of options) {
    const id = opt.id.trim();
    const label = opt.label.trim();
    if (!id || !label) {
      throw new AmpPollServiceError(
        "VALIDATION_ERROR",
        400,
        "Each poll option requires a non-empty id and label."
      );
    }
    if (seen.has(id)) {
      throw new AmpPollServiceError("VALIDATION_ERROR", 400, `Duplicate poll option id: ${id}`);
    }
    seen.add(id);
  }
}

function assertActorAuthorized(actor: ActorContext): void {
  if (!actor.actorId.trim() || !actor.tenantId.trim()) {
    throw new AmpPollServiceError("UNAUTHORIZED", 401, "Missing required actor or tenant identity.");
  }
}

function assertSameTenant(actor: ActorContext, resourceTenantId: string): void {
  if (actor.tenantId !== resourceTenantId) {
    throw new AmpPollServiceError("FORBIDDEN", 403, "Cross-tenant access is denied by ReBAC policy.");
  }
}

function buildOptionTallies(
  poll: PollRecord,
  votes: ReadonlyMap<string, string>
): { totalVotes: number; tallies: PollOptionTally[] } {
  const counts = new Map<string, number>();
  for (const option of poll.options) {
    counts.set(option.id, 0);
  }
  for (const votedOptionId of votes.values()) {
    counts.set(votedOptionId, (counts.get(votedOptionId) ?? 0) + 1);
  }
  const totalVotes = votes.size;
  const tallies: PollOptionTally[] = poll.options.map((option) => {
    const count = counts.get(option.id) ?? 0;
    const percentage = totalVotes === 0 ? 0 : Math.round((count / totalVotes) * 1000) / 10;
    return {
      id: option.id,
      label: option.label,
      votes: count,
      percentage,
    };
  });
  return { totalVotes, tallies };
}

export class AmpForEmailPollService {
  private readonly polls = new Map<string, PollRecord>();
  private readonly votesByPoll = new Map<string, Map<string, string>>();
  private readonly usedTokenNonces = new Set<string>();
  private readonly voteIdempotencyCache = new Map<string, VoteResult>();
  private readonly createIdempotencyCache = new Map<string, CreatePollResult>();
  private readonly degradedTenants = new Set<string>();
  private readonly latencySamplesMs: number[] = [];
  private readonly events: CloudEventEnvelope<PollEventData>[] = [];
  private readonly signingSecret: string;
  private sequence = 0;

  constructor(signingSecret = "r22-f06-amp-poll-signing-key") {
    this.signingSecret = signingSecret;
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}_${fnv1aHex(`${prefix}:${this.sequence}:${Date.now()}`)}`;
  }

  private recordLatency(startMs: number): void {
    const elapsed = Math.max(0, Date.now() - startMs);
    this.latencySamplesMs.push(elapsed);
    if (this.latencySamplesMs.length > MAX_LATENCY_SAMPLES) {
      this.latencySamplesMs.shift();
    }
  }

  private emitEvent<TData extends PollEventData>(subject: string, data: TData): CloudEventEnvelope<TData> {
    const envelope: CloudEventEnvelope<TData> = {
      specversion: "1.0",
      id: this.nextId("evt"),
      type: CLOUD_EVENT_TYPE,
      source: `/meridian/r22/${FEATURE_ID.toLowerCase()}`,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject,
      data,
    };
    this.events.push(envelope);
    return envelope;
  }

  private getPollOrThrow(actor: ActorContext, pollId: string): PollRecord {
    const poll = this.polls.get(pollId);
    if (!poll) {
      throw new AmpPollServiceError("NOT_FOUND", 404, `Poll not found: ${pollId}`);
    }
    assertSameTenant(actor, poll.tenantId);
    return poll;
  }

  private buildSnapshot(poll: PollRecord): PollTallySnapshot {
    const votes = this.votesByPoll.get(poll.pollId) ?? new Map<string, string>();
    const { totalVotes, tallies } = buildOptionTallies(poll, votes);
    const degradedMode = this.degradedTenants.has(poll.tenantId);
    const cursorSeed = `${poll.pollId}:${poll.status}:${totalVotes}:${degradedMode ? "1" : "0"}`;
    return {
      pollId: poll.pollId,
      tenantId: poll.tenantId,
      question: poll.question,
      status: poll.status,
      totalVotes,
      options: tallies,
      cursor: fnv1aHex(cursorSeed),
      degradedMode,
      compiled: compilePollMarkup(poll, degradedMode),
    };
  }

  createPoll(actor: ActorContext, input: CreatePollInput, idempotencyKey?: string): CreatePollResult {
    const startMs = Date.now();
    assertActorAuthorized(actor);

    const cacheKey = idempotencyKey ? `${actor.tenantId}:${idempotencyKey.trim()}` : undefined;
    if (cacheKey) {
      const cached = this.createIdempotencyCache.get(cacheKey);
      if (cached) {
        this.recordLatency(startMs);
        return {
          poll: cached.poll,
          deduplicated: true,
          event: cached.event,
        };
      }
    }

    if (!input.question.trim()) {
      throw new AmpPollServiceError("VALIDATION_ERROR", 400, "Poll question is required.");
    }
    validatePollOptions(input.options);
    if (input.allowedSenders.length === 0) {
      throw new AmpPollServiceError(
        "VALIDATION_ERROR",
        400,
        "At least one AMP-Email-Sender allowlist entry is required."
      );
    }

    const pollId = this.nextId("poll");
    const poll: PollRecord = {
      pollId,
      tenantId: actor.tenantId,
      createdBy: actor.actorId,
      question: input.question.trim(),
      options: input.options.map((o) => ({ id: o.id.trim(), label: o.label.trim() })),
      allowedSenders: input.allowedSenders.map((s) => s.trim().toLowerCase()),
      endpointBaseUrl: normalizeEndpointBaseUrl(input.endpointBaseUrl),
      status: "open",
      createdAt: new Date().toISOString(),
    };

    this.polls.set(pollId, poll);
    this.votesByPoll.set(pollId, new Map<string, string>());

    const snapshot = this.buildSnapshot(poll);
    const event = this.emitEvent<CreatePollEventData>(`poll/${pollId}`, {
      action: "poll_created",
      pollId,
      tenantId: actor.tenantId,
      optionCount: poll.options.length,
    });

    const result: CreatePollResult = { poll: snapshot, deduplicated: false, event };
    if (cacheKey) {
      this.createIdempotencyCache.set(cacheKey, result);
    }
    this.recordLatency(startMs);
    return result;
  }

  issueVoteToken(
    actor: ActorContext,
    pollId: string,
    recipientEmail: string,
    ttlMs = DEFAULT_TOKEN_TTL_MS
  ): string {
    assertActorAuthorized(actor);
    const poll = this.getPollOrThrow(actor, pollId);
    const payload: VoteTokenPayload = {
      pollId: poll.pollId,
      tenantId: poll.tenantId,
      recipientHash: hashRecipient(recipientEmail, poll.tenantId),
      nonce: this.nextId("nonce"),
      expiresAtMs: Date.now() + ttlMs,
    };
    return signVoteToken(payload, this.signingSecret);
  }

  castVote(actor: ActorContext, input: CastVoteInput): VoteResult {
    const startMs = Date.now();
    assertActorAuthorized(actor);

    const trimmedKey = input.idempotencyKey.trim();
    if (!trimmedKey) {
      throw new AmpPollServiceError(
        "VALIDATION_ERROR",
        400,
        "Idempotency-Key is required for vote submission."
      );
    }

    const cacheKey = `${actor.tenantId}:${trimmedKey}`;
    const cached = this.voteIdempotencyCache.get(cacheKey);
    if (cached) {
      this.recordLatency(startMs);
      return {
        accepted: cached.accepted,
        deduplicated: true,
        pollId: cached.pollId,
        optionId: cached.optionId,
        recipientHash: cached.recipientHash,
        tally: cached.tally,
        event: cached.event,
      };
    }

    const poll = this.getPollOrThrow(actor, input.pollId);
    this.validateVoteEligibility(poll, input);

    const tokenPayload = verifyVoteToken(input.voteToken, this.signingSecret, Date.now());
    this.validateTokenMatch(actor, poll, tokenPayload);

    const votes = this.votesByPoll.get(poll.pollId) ?? new Map<string, string>();
    if (votes.has(tokenPayload.recipientHash)) {
      throw new AmpPollServiceError("CONFLICT", 409, "Recipient has already voted in this poll.");
    }

    this.usedTokenNonces.add(tokenPayload.nonce);
    votes.set(tokenPayload.recipientHash, input.optionId);
    this.votesByPoll.set(poll.pollId, votes);

    const tally = this.buildSnapshot(poll);
    const event = this.emitEvent<CastVoteEventData>(`poll/${poll.pollId}`, {
      action: "vote_cast",
      pollId: poll.pollId,
      tenantId: poll.tenantId,
      optionId: input.optionId,
      recipientHash: tokenPayload.recipientHash,
    });

    const result: VoteResult = {
      accepted: true,
      deduplicated: false,
      pollId: poll.pollId,
      optionId: input.optionId,
      recipientHash: tokenPayload.recipientHash,
      tally,
      event,
    };
    this.voteIdempotencyCache.set(cacheKey, result);
    this.recordLatency(startMs);
    return result;
  }

  private validateVoteEligibility(poll: PollRecord, input: CastVoteInput): void {
    if (poll.status !== "open") {
      throw new AmpPollServiceError("CONFLICT", 409, "Poll is closed.");
    }
    const sender = input.ampEmailSender.trim().toLowerCase();
    if (!sender || !poll.allowedSenders.includes(sender)) {
      throw new AmpPollServiceError("FORBIDDEN", 403, "AMP-Email-Sender is not in the poll allowlist.");
    }
    const validOption = poll.options.some((opt) => opt.id === input.optionId);
    if (!validOption) {
      throw new AmpPollServiceError("VALIDATION_ERROR", 400, `Unknown poll option: ${input.optionId}`);
    }
  }

  private validateTokenMatch(actor: ActorContext, poll: PollRecord, tokenPayload: VoteTokenPayload): void {
    assertSameTenant(actor, tokenPayload.tenantId);
    if (tokenPayload.pollId !== poll.pollId) {
      throw new AmpPollServiceError("VALIDATION_ERROR", 400, "Vote token does not match the target poll.");
    }
    if (this.usedTokenNonces.has(tokenPayload.nonce)) {
      throw new AmpPollServiceError("CONFLICT", 409, "Single-use vote token has already been redeemed.");
    }
  }

  listPolls(actor: ActorContext, options: ListPollsOptions = {}): ListPollsResult {
    const startMs = Date.now();
    assertActorAuthorized(actor);

    const matchingPolls: PollRecord[] = [];
    if (options.pollId) {
      matchingPolls.push(this.getPollOrThrow(actor, options.pollId));
    } else {
      for (const poll of this.polls.values()) {
        if (poll.tenantId === actor.tenantId) {
          matchingPolls.push(poll);
        }
      }
    }

    const sortedPolls = matchingPolls.toSorted(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.pollId.localeCompare(b.pollId)
    );
    const snapshots = sortedPolls.map((poll) => this.buildSnapshot(poll));
    const cursorSeed = snapshots.map((s) => `${s.pollId}:${s.cursor}`).join("|");
    const cursor = fnv1aHex(`${actor.tenantId}:${cursorSeed}`);

    this.recordLatency(startMs);
    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      degradedMode: this.degradedTenants.has(actor.tenantId),
      cursor,
      latency: this.getLatencyMetrics(),
      polls: snapshots,
    };
  }

  closePoll(actor: ActorContext, pollId: string): ClosePollResult {
    const startMs = Date.now();
    assertActorAuthorized(actor);
    const existing = this.getPollOrThrow(actor, pollId);

    const updated: PollRecord = {
      pollId: existing.pollId,
      tenantId: existing.tenantId,
      createdBy: existing.createdBy,
      question: existing.question,
      options: existing.options,
      allowedSenders: existing.allowedSenders,
      endpointBaseUrl: existing.endpointBaseUrl,
      status: "closed",
      createdAt: existing.createdAt,
      closedAt: new Date().toISOString(),
    };
    this.polls.set(pollId, updated);

    const snapshot = this.buildSnapshot(updated);
    const event = this.emitEvent<ClosePollEventData>(`poll/${pollId}`, {
      action: "poll_closed",
      pollId,
      tenantId: actor.tenantId,
      totalVotes: snapshot.totalVotes,
    });

    this.recordLatency(startMs);
    return { poll: snapshot, event };
  }

  setDegradedMode(actor: ActorContext, enabled: boolean): DegradedModeResult {
    const startMs = Date.now();
    assertActorAuthorized(actor);

    if (enabled) {
      this.degradedTenants.add(actor.tenantId);
    } else {
      this.degradedTenants.delete(actor.tenantId);
    }

    const event = this.emitEvent<DegradedModeEventData>(`tenant/${actor.tenantId}`, {
      action: "degraded_mode_updated",
      tenantId: actor.tenantId,
      degradedMode: enabled,
    });

    this.recordLatency(startMs);
    return {
      tenantId: actor.tenantId,
      degradedMode: enabled,
      event,
    };
  }

  getLatencyMetrics(): LatencyMetrics {
    const p95Ms = computeP95(this.latencySamplesMs);
    return {
      sampleCount: this.latencySamplesMs.length,
      p95Ms,
      withinSlo: p95Ms < P95_LATENCY_BUDGET_MS,
      budgetMs: P95_LATENCY_BUDGET_MS,
    };
  }

  getEmittedEvents(actor: ActorContext): readonly CloudEventEnvelope<PollEventData>[] {
    assertActorAuthorized(actor);
    return this.events.filter((evt) => evt.data.tenantId === actor.tenantId);
  }
}
