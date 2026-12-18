import { describe, expect, test } from "vitest";
import { createDefaultPollService, handleDelete, handleGet, handlePost } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.example/api/v2/fmgmake/amp-for-email-interactive-1-click-polls";

function authHeaders(tenantId: string, actorId = "actor-1", extra: Record<string, string> = {}): Headers {
  const headers = new Headers({
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": "editor",
  });
  for (const [key, value] of Object.entries(extra)) {
    headers.set(key, value);
  }
  return headers;
}

const samplePollPayload = {
  action: "create_poll",
  question: "Rate the new AMP newsletter layout",
  options: [
    { id: "love", label: "Love it" },
    { id: "ok", label: "It is okay" },
  ],
  allowedSenders: ["polls@meridian.example"],
  endpointBaseUrl: "https://mail.meridian.example/amp",
};

describe("R22-F06 HTTP API (handlers & route)", () => {
  test("returns 401 when auth headers are missing on GET, POST, and DELETE", async () => {
    const service = createDefaultPollService();

    const getRes = await handleGet(new Request(BASE_URL, { method: "GET" }), service);
    expect(getRes.status).toBe(401);

    const postRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        body: JSON.stringify(samplePollPayload),
      }),
      service
    );
    expect(postRes.status).toBe(401);

    const deleteRes = await handleDelete(
      new Request(`${BASE_URL}?pollId=poll_123`, { method: "DELETE" }),
      service
    );
    expect(deleteRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across GET and DELETE", async () => {
    const service = createDefaultPollService();

    const createRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify(samplePollPayload),
      }),
      service
    );
    expect(createRes.status).toBe(201);
    const created: { poll: { pollId: string } } = await createRes.json();

    const idorGet = await handleGet(
      new Request(`${BASE_URL}?pollId=${encodeURIComponent(created.poll.pollId)}`, {
        method: "GET",
        headers: authHeaders("tenant-beta", "actor-2"),
      }),
      service
    );
    expect(idorGet.status).toBe(403);

    const idorDelete = await handleDelete(
      new Request(`${BASE_URL}?pollId=${encodeURIComponent(created.poll.pollId)}`, {
        method: "DELETE",
        headers: authHeaders("tenant-beta", "actor-2"),
      }),
      service
    );
    expect(idorDelete.status).toBe(403);
  });

  test("returns 400 on invalid payloads, missing Idempotency-Key, and missing DELETE pollId", async () => {
    const service = createDefaultPollService();

    const badActionRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({ action: "unknown_action" }),
      }),
      service
    );
    expect(badActionRes.status).toBe(400);

    const missingIdemRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "cast_vote",
          pollId: "poll_1",
          optionId: "love",
          voteToken: "token",
        }),
      }),
      service
    );
    expect(missingIdemRes.status).toBe(400);

    const missingPollIdDelete = await handleDelete(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha"),
      }),
      service
    );
    expect(missingPollIdDelete.status).toBe(400);
  });

  test("supports full AMP poll creation, 1-click vote, idempotent replay, duplicate vote 409, and poll close", async () => {
    const service = createDefaultPollService();

    const createRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-1", {
          "Idempotency-Key": "create-req-1",
        }),
        body: JSON.stringify(samplePollPayload),
      }),
      service
    );
    expect(createRes.status).toBe(201);
    const created: { poll: { pollId: string } } = await createRes.json();
    const pollId = created.poll.pollId;

    const token1 = service.issueVoteToken(
      { actorId: "actor-1", tenantId: "tenant-alpha", roles: ["editor"] },
      pollId,
      "reader@example.com"
    );

    const voteRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-1", {
          "Idempotency-Key": "vote-req-1",
          "AMP-Email-Sender": "polls@meridian.example",
        }),
        body: JSON.stringify({
          action: "cast_vote",
          pollId,
          optionId: "love",
          voteToken: token1,
        }),
      }),
      service
    );
    expect(voteRes.status).toBe(200);
    const voteData: { accepted: boolean; deduplicated: boolean; tally: { totalVotes: number } } =
      await voteRes.json();
    expect(voteData.accepted).toBe(true);
    expect(voteData.deduplicated).toBe(false);
    expect(voteData.tally.totalVotes).toBe(1);

    const replayRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-1", {
          "Idempotency-Key": "vote-req-1",
          "AMP-Email-Sender": "polls@meridian.example",
        }),
        body: JSON.stringify({
          action: "cast_vote",
          pollId,
          optionId: "love",
          voteToken: token1,
        }),
      }),
      service
    );
    expect(replayRes.status).toBe(200);
    const replayData: { deduplicated: boolean } = await replayRes.json();
    expect(replayData.deduplicated).toBe(true);

    const token2 = service.issueVoteToken(
      { actorId: "actor-1", tenantId: "tenant-alpha", roles: ["editor"] },
      pollId,
      "reader@example.com"
    );
    const doubleVoteRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-1", {
          "Idempotency-Key": "vote-req-2",
          "AMP-Email-Sender": "polls@meridian.example",
        }),
        body: JSON.stringify({
          action: "cast_vote",
          pollId,
          optionId: "ok",
          voteToken: token2,
        }),
      }),
      service
    );
    expect(doubleVoteRes.status).toBe(409);

    const closeRes = await handleDelete(
      new Request(`${BASE_URL}?pollId=${encodeURIComponent(pollId)}`, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha"),
      }),
      service
    );
    expect(closeRes.status).toBe(200);
    const closeData: { poll: { status: string } } = await closeRes.json();
    expect(closeData.poll.status).toBe("closed");
  });

  test("executes SES-2 degraded fallback mode drill via HTTP API", async () => {
    const service = createDefaultPollService();

    const createRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-drill"),
        body: JSON.stringify(samplePollPayload),
      }),
      service
    );
    expect(createRes.status).toBe(201);

    const degradeRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-drill"),
        body: JSON.stringify({ action: "set_degraded_mode", enabled: true }),
      }),
      service
    );
    expect(degradeRes.status).toBe(200);

    const listRes = await handleGet(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-drill"),
      }),
      service
    );
    expect(listRes.status).toBe(200);
    const listData: {
      degradedMode: boolean;
      polls: Array<{ compiled: { ampHtml: string; degradedMode: boolean } }>;
    } = await listRes.json();

    expect(listData.degradedMode).toBe(true);
    expect(listData.polls).toHaveLength(1);
    expect(listData.polls[0]?.compiled.degradedMode).toBe(true);
    expect(listData.polls[0]?.compiled.ampHtml).not.toContain("action-xhr=");
    expect(listData.polls[0]?.compiled.ampHtml).toContain("static-redirect");
  });

  test("route.ts delegates GET, POST, and DELETE cleanly", async () => {
    const unauthGet = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(unauthGet.status).toBe(401);

    const unauthPost = await POST(new Request(BASE_URL, { method: "POST", body: "{}" }));
    expect(unauthPost.status).toBe(401);

    const unauthDelete = await DELETE(new Request(`${BASE_URL}?pollId=p1`, { method: "DELETE" }));
    expect(unauthDelete.status).toBe(401);
  });
});
