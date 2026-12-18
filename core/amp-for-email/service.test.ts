import { describe, expect, test } from "vitest";
import {
  AmpForEmailPollService,
  AmpPollServiceError,
  CLOUD_EVENT_TYPE,
  CONTRACT_TIER,
  FEATURE_ID,
  computeP95,
  fnv1aHex,
  hashRecipient,
} from "./index";
import type { ActorContext, CreatePollInput } from "./index";

const tenantAActor: ActorContext = {
  actorId: "user-alice",
  tenantId: "tenant-alpha",
  roles: ["campaign_editor"],
};

const tenantBActor: ActorContext = {
  actorId: "user-bob",
  tenantId: "tenant-beta",
  roles: ["campaign_editor"],
};

const basePollInput: CreatePollInput = {
  question: "Which release window works best?",
  options: [
    { id: "morning", label: "09:00 UTC" },
    { id: "afternoon", label: "15:00 UTC" },
  ],
  allowedSenders: ["polls@meridian.example"],
  endpointBaseUrl: "https://mail.meridian.example/amp",
};

describe("AmpForEmailPollService (R22-F06)", () => {
  test("compiles AMP4Email HTML with action-xhr, static fallback, and emits CloudEvent", () => {
    const service = new AmpForEmailPollService();
    const created = service.createPoll(tenantAActor, basePollInput, "create-key-1");

    expect(created.deduplicated).toBe(false);
    expect(created.poll.status).toBe("open");
    expect(created.poll.options).toHaveLength(2);
    expect(created.poll.compiled.degradedMode).toBe(false);
    expect(created.poll.compiled.ampHtml).toContain("action-xhr=");
    expect(created.poll.compiled.ampHtml).toContain("⚡4email");
    expect(created.poll.compiled.staticHtml).toContain("static-redirect");
    expect(created.event.type).toBe(CLOUD_EVENT_TYPE);

    const replay = service.createPoll(tenantAActor, basePollInput, "create-key-1");
    expect(replay.deduplicated).toBe(true);
    expect(replay.poll.pollId).toBe(created.poll.pollId);
  });

  test("validates AMP-Email-Sender, Idempotency-Key deduplication, and prevents double-voting per FNV-1a recipient hash", () => {
    const service = new AmpForEmailPollService();
    const { poll } = service.createPoll(tenantAActor, basePollInput);
    const token1 = service.issueVoteToken(tenantAActor, poll.pollId, "Voter@Example.com");

    const vote = service.castVote(tenantAActor, {
      pollId: poll.pollId,
      optionId: "morning",
      voteToken: token1,
      ampEmailSender: "polls@meridian.example",
      idempotencyKey: "vote-idem-1",
    });

    expect(vote.accepted).toBe(true);
    expect(vote.deduplicated).toBe(false);
    expect(vote.recipientHash).toBe(hashRecipient("voter@example.com", "tenant-alpha"));
    expect(vote.recipientHash).toHaveLength(16);
    expect(vote.tally.totalVotes).toBe(1);

    const idempotentReplay = service.castVote(tenantAActor, {
      pollId: poll.pollId,
      optionId: "morning",
      voteToken: token1,
      ampEmailSender: "polls@meridian.example",
      idempotencyKey: "vote-idem-1",
    });
    expect(idempotentReplay.deduplicated).toBe(true);
    expect(idempotentReplay.tally.totalVotes).toBe(1);

    const token2 = service.issueVoteToken(tenantAActor, poll.pollId, "voter@example.com");
    expect(() =>
      service.castVote(tenantAActor, {
        pollId: poll.pollId,
        optionId: "afternoon",
        voteToken: token2,
        ampEmailSender: "polls@meridian.example",
        idempotencyKey: "vote-idem-2",
      })
    ).toThrow(AmpPollServiceError);
  });

  test("rejects unallowlisted AMP-Email-Sender and tampered vote tokens", () => {
    const service = new AmpForEmailPollService();
    const { poll } = service.createPoll(tenantAActor, basePollInput);
    const token = service.issueVoteToken(tenantAActor, poll.pollId, "alice@example.com");

    expect(() =>
      service.castVote(tenantAActor, {
        pollId: poll.pollId,
        optionId: "morning",
        voteToken: token,
        ampEmailSender: "spoofed@evil.example",
        idempotencyKey: "vote-bad-sender",
      })
    ).toThrow(/allowlist/i);

    expect(() =>
      service.castVote(tenantAActor, {
        pollId: poll.pollId,
        optionId: "morning",
        voteToken: `${token}tampered`,
        ampEmailSender: "polls@meridian.example",
        idempotencyKey: "vote-bad-token",
      })
    ).toThrow(/signature/i);
  });

  test("enforces SES-1 ReBAC tenant isolation against cross-tenant reads, votes, and closes", () => {
    const service = new AmpForEmailPollService();
    const { poll } = service.createPoll(tenantAActor, basePollInput);

    expect(() => service.listPolls(tenantBActor, { pollId: poll.pollId })).toThrow(AmpPollServiceError);
    expect(() => service.closePoll(tenantBActor, poll.pollId)).toThrow(AmpPollServiceError);

    const tenantBList = service.listPolls(tenantBActor);
    expect(tenantBList.polls).toHaveLength(0);
    expect(tenantBList.featureId).toBe(FEATURE_ID);
    expect(tenantBList.contractTier).toBe(CONTRACT_TIER);
  });

  test("switches to static HTML redirect links in SES-2 degraded fallback mode", () => {
    const service = new AmpForEmailPollService();
    const { poll } = service.createPoll(tenantAActor, basePollInput);

    const enabled = service.setDegradedMode(tenantAActor, true);
    expect(enabled.degradedMode).toBe(true);

    const degradedList = service.listPolls(tenantAActor, { pollId: poll.pollId });
    expect(degradedList.degradedMode).toBe(true);
    expect(degradedList.polls).toHaveLength(1);
    const snapshot = degradedList.polls[0];
    expect(snapshot?.compiled.degradedMode).toBe(true);
    expect(snapshot?.compiled.ampHtml).not.toContain("action-xhr=");
    expect(snapshot?.compiled.ampHtml).toContain("static-redirect");

    service.setDegradedMode(tenantAActor, false);
    const restoredList = service.listPolls(tenantAActor, { pollId: poll.pollId });
    expect(restoredList.degradedMode).toBe(false);
    expect(restoredList.polls[0]?.compiled.ampHtml).toContain("action-xhr=");
  });

  test("tracks P95 query latency under 120ms SLO and updates cursor on close", () => {
    const service = new AmpForEmailPollService();
    const { poll } = service.createPoll(tenantAActor, basePollInput);
    const before = service.listPolls(tenantAActor, { pollId: poll.pollId });
    const closed = service.closePoll(tenantAActor, poll.pollId);
    const after = service.listPolls(tenantAActor, { pollId: poll.pollId });

    expect(closed.poll.status).toBe("closed");
    expect(after.cursor).not.toBe(before.cursor);
    expect(after.latency.withinSlo).toBe(true);
    expect(after.latency.p95Ms).toBeLessThan(120);
    expect(computeP95([40, 10, 95, 25, 110])).toBe(110);
    expect(fnv1aHex("deterministic")).toBe(fnv1aHex("deterministic"));
    expect(service.getEmittedEvents(tenantAActor)).toHaveLength(2);
  });
});
