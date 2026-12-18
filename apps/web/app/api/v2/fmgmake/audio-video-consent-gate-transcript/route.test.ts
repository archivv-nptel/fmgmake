import { describe, expect, test } from "vitest";
import { createAvConsentTranscriptService } from "../../../../../../../core/av-consent-transcript";
import { handleGet, handlePost } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://example.test/api/v2/fmgmake/audio-video-consent-gate-transcript";

function makeJsonPost(body: unknown, tenantId?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (tenantId) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(BASE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("audio-video-consent-gate-transcript API route (R22-F67)", () => {
  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(makeJsonPost({ action: "ingest-clip" }));
    expect(postRes.status).toBe(401);
  });

  test("rejects clip upload with 422 when explicitConsentGranted is false or policy version missing", async () => {
    const service = createAvConsentTranscriptService();
    const res = await handlePost(
      makeJsonPost(
        {
          action: "ingest-clip",
          participantId: "p-1",
          mediaKind: "video",
          fileName: "interview.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: 10_000_000,
          durationMs: 30_000,
          videoHeightPx: 720,
          explicitConsentGranted: false,
          consentPolicyVersion: "2026-v1",
        },
        "tenant-a"
      ),
      service
    );

    expect(res.status).toBe(422);
    const payload = await res.json();
    expect(payload.code).toBe("CONSENT_REQUIRED");
  });

  test("ingests consented 1080p clip, returns 720p transcode policy and R08 ref, then ingests R10 transcript and searches R24 index", async () => {
    const service = createAvConsentTranscriptService();

    const clipRes = await handlePost(
      makeJsonPost(
        {
          action: "ingest-clip",
          participantId: "p-42",
          mediaKind: "video",
          fileName: "usability-test.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: 75_000_000,
          durationMs: 90_000,
          videoHeightPx: 1080,
          explicitConsentGranted: true,
          consentPolicyVersion: "policy-2026.4",
        },
        "tenant-research"
      ),
      service
    );
    expect(clipRes.status).toBe(201);
    const clipData = await clipRes.json();
    const clipId = clipData.clip.clipId;
    expect(clipData.clip.transcodeRecommendation.recommended).toBe(true);
    expect(clipData.clip.storageRef.provider).toBe("r08-object-storage");

    const transcriptRes = await handlePost(
      makeJsonPost(
        {
          action: "ingest-transcript",
          clipId,
          language: "en",
          segments: [
            {
              startMs: 2_000,
              endMs: 8_000,
              text: "The billing filter was confusing during export.",
              speaker: "participant",
              confidence: 0.96,
            },
          ],
        },
        "tenant-research"
      ),
      service
    );
    expect(transcriptRes.status).toBe(201);

    const searchRes = await handleGet(
      new Request(`${BASE_URL}?q=billing+export`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-research" },
      }),
      service
    );
    expect(searchRes.status).toBe(200);
    const searchData = await searchRes.json();
    expect(searchData.total).toBe(1);
    expect(searchData.hits[0].highlightSnippet).toBe(
      "The <mark>billing</mark> filter was confusing during <mark>export</mark>."
    );
  });

  test("returns 403 on cross-tenant clip GET, body tenantId mismatch, and cross-tenant transcript ingest", async () => {
    const service = createAvConsentTranscriptService();

    const mismatchRes = await handlePost(
      makeJsonPost(
        {
          action: "evaluate-transcode",
          tenantId: "tenant-other",
          mediaKind: "video",
          fileSizeBytes: 5_000_000,
        },
        "tenant-owner"
      ),
      service
    );
    expect(mismatchRes.status).toBe(403);

    const clipRes = await handlePost(
      makeJsonPost(
        {
          action: "ingest-clip",
          participantId: "p-10",
          mediaKind: "audio",
          fileName: "note.mp3",
          mimeType: "audio/mpeg",
          fileSizeBytes: 1_500_000,
          durationMs: 20_000,
          explicitConsentGranted: true,
          consentPolicyVersion: "v1",
        },
        "tenant-owner"
      ),
      service
    );
    const clipData = await clipRes.json();
    const clipId = clipData.clip.clipId;

    const crossGet = await handleGet(
      new Request(`${BASE_URL}?clipId=${encodeURIComponent(clipId)}`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-intruder" },
      }),
      service
    );
    expect(crossGet.status).toBe(403);

    const crossTranscript = await handlePost(
      makeJsonPost(
        {
          action: "ingest-transcript",
          clipId,
          language: "en",
          segments: [{ startMs: 0, endMs: 1_000, text: "Unauthorized write" }],
        },
        "tenant-intruder"
      ),
      service
    );
    expect(crossTranscript.status).toBe(403);
  });

  test("evaluates 720p transcode recommendation via POST and lists tenant clips via GET", async () => {
    const service = createAvConsentTranscriptService();

    const evalRes = await handlePost(
      makeJsonPost(
        {
          action: "evaluate-transcode",
          mediaKind: "video",
          fileSizeBytes: 60_000_000,
          videoHeightPx: 720,
        },
        "tenant-list"
      ),
      service
    );
    expect(evalRes.status).toBe(200);
    const evalData = await evalRes.json();
    expect(evalData.recommendation.recommended).toBe(true);
    expect(evalData.recommendation.reasons).toEqual(["EXCEEDS_50MB_LIMIT"]);

    const listRes = await handleGet(
      new Request(BASE_URL, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-list" },
      }),
      service
    );
    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    expect(listData.tenantId).toBe("tenant-list");
    expect(listData.total).toBe(0);
    expect(listData.clips).toEqual([]);
  });

  test("returns 400 on unsupported POST action or invalid JSON body", async () => {
    const service = createAvConsentTranscriptService();

    const badAction = await handlePost(makeJsonPost({ action: "unknown-action" }, "tenant-a"), service);
    expect(badAction.status).toBe(400);

    const badJson = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
        },
        body: "{invalid-json",
      }),
      service
    );
    expect(badJson.status).toBe(400);
  });
});
