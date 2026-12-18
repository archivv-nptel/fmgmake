import { describe, expect, test } from "vitest";
import {
  AvConsentError,
  MAX_DIRECT_UPLOAD_BYTES,
  createAvConsentTranscriptService,
  evaluateTranscodePolicy,
} from "./index";

describe("AvConsentTranscriptService (R22-F67)", () => {
  test("rejects clip ingestion when explicitConsentGranted is false or policy version is missing", () => {
    const service = createAvConsentTranscriptService();

    expect(() =>
      service.ingestClip("tenant-a", {
        participantId: "p-101",
        mediaKind: "video",
        fileName: "interview.mp4",
        mimeType: "video/mp4",
        fileSizeBytes: 12_000_000,
        durationMs: 45_000,
        videoHeightPx: 720,
        explicitConsentGranted: false,
        consentPolicyVersion: "2026.1",
      })
    ).toThrowError(AvConsentError);

    expect(() =>
      service.ingestClip("tenant-a", {
        participantId: "p-101",
        mediaKind: "audio",
        fileName: "voice-note.m4a",
        mimeType: "audio/mp4",
        fileSizeBytes: 2_000_000,
        durationMs: 30_000,
        explicitConsentGranted: true,
        consentPolicyVersion: "   ",
      })
    ).toThrowError(AvConsentError);
  });

  test("recommends client-side 720p transcode when video exceeds 50MB or 720p height", () => {
    const oversized = evaluateTranscodePolicy({
      mediaKind: "video",
      fileSizeBytes: MAX_DIRECT_UPLOAD_BYTES + 1024,
      videoHeightPx: 1080,
    });
    expect(oversized.recommended).toBe(true);
    expect(oversized.targetMaxHeightPx).toBe(720);
    expect(oversized.reasons).toEqual(["EXCEEDS_50MB_LIMIT", "EXCEEDS_720P_HEIGHT"]);
    expect(oversized.estimatedCompressedBytes).toBeLessThanOrEqual(MAX_DIRECT_UPLOAD_BYTES);

    const compact = evaluateTranscodePolicy({
      mediaKind: "video",
      fileSizeBytes: 15_000_000,
      videoHeightPx: 720,
    });
    expect(compact.recommended).toBe(false);
    expect(compact.reasons).toEqual([]);
  });

  test("ingests consented clip with deterministic R08 storage reference and consent hash", () => {
    const service = createAvConsentTranscriptService();
    const clip = service.ingestClip("tenant-alpha", {
      participantId: "user-77",
      studyId: "study-onboarding",
      mediaKind: "video",
      fileName: "Session 01 Raw.MP4",
      mimeType: "video/mp4",
      fileSizeBytes: 64_000_000,
      durationMs: 120_000,
      videoHeightPx: 1080,
      explicitConsentGranted: true,
      consentPolicyVersion: "consent-v3.2",
      consentedAt: "2026-12-18T10:00:00.000Z",
    });

    expect(clip.status).toBe("ingested");
    expect(clip.consent.explicitConsentGranted).toBe(true);
    expect(clip.consent.consentPolicyVersion).toBe("consent-v3.2");
    expect(clip.consent.consentHash).toHaveLength(16);
    expect(clip.transcodeRecommendation.recommended).toBe(true);
    expect(clip.storageRef.provider).toBe("r08-object-storage");
    expect(clip.storageRef.objectKey).toContain("tenants/tenant-alpha/r22-f67/clips/");
    expect(clip.storageRef.objectKey.endsWith("session-01-raw.mp4")).toBe(true);
    expect(clip.storageRef.contentHash).toHaveLength(16);
  });

  test("ingests R10 Whisper transcript segments and returns R24 full-text search hits with highlights", () => {
    const service = createAvConsentTranscriptService();
    const clip = service.ingestClip("tenant-search", {
      participantId: "p-500",
      mediaKind: "audio",
      fileName: "feedback.wav",
      mimeType: "audio/wav",
      fileSizeBytes: 5_000_000,
      durationMs: 60_000,
      explicitConsentGranted: true,
      consentPolicyVersion: "v2.0",
    });

    const transcript = service.ingestTranscript("tenant-search", {
      clipId: clip.clipId,
      language: "en",
      segments: [
        {
          startMs: 12_000,
          endMs: 19_500,
          text: "The checkout button felt slow on mobile Safari.",
          speaker: "participant",
          confidence: 0.94,
        },
        {
          startMs: 1_000,
          endMs: 6_500,
          text: "Onboarding worked great and consent was clear.",
          speaker: "participant",
          confidence: 0.98,
        },
      ],
    });

    expect(transcript.engine).toBe("r10-whisper");
    expect(transcript.segments[0]?.startMs).toBe(1_000);
    expect(transcript.segments[1]?.startMs).toBe(12_000);
    expect(service.getClip("tenant-search", clip.clipId).status).toBe("transcribed");

    const search = service.searchTranscripts("tenant-search", {
      query: "checkout mobile",
    });
    expect(search.total).toBe(1);
    expect(search.hits[0]?.clipId).toBe(clip.clipId);
    expect(search.hits[0]?.highlightSnippet).toBe(
      "The <mark>checkout</mark> button felt slow on <mark>mobile</mark> Safari."
    );
  });

  test("enforces strict multi-tenant isolation on clip lookup, transcript ingestion, and search", () => {
    const service = createAvConsentTranscriptService();
    const clipA = service.ingestClip("tenant-one", {
      participantId: "p-1",
      mediaKind: "audio",
      fileName: "a.mp3",
      mimeType: "audio/mpeg",
      fileSizeBytes: 1_000_000,
      durationMs: 15_000,
      explicitConsentGranted: true,
      consentPolicyVersion: "v1",
    });

    service.ingestTranscript("tenant-one", {
      clipId: clipA.clipId,
      language: "en",
      segments: [{ startMs: 0, endMs: 5_000, text: "Secret roadmap prototype insight." }],
    });

    expect(() => service.getClip("tenant-two", clipA.clipId)).toThrowError(AvConsentError);
    expect(() =>
      service.ingestTranscript("tenant-two", {
        clipId: clipA.clipId,
        language: "en",
        segments: [{ startMs: 0, endMs: 1_000, text: "Tamper attempt" }],
      })
    ).toThrowError(AvConsentError);

    const otherTenantSearch = service.searchTranscripts("tenant-two", {
      query: "roadmap prototype",
    });
    expect(otherTenantSearch.total).toBe(0);
    expect(otherTenantSearch.hits).toEqual([]);
  });

  test("re-indexing a clip transcript replaces stale R24 search entries", () => {
    const service = createAvConsentTranscriptService();
    const clip = service.ingestClip("tenant-reindex", {
      participantId: "p-9",
      mediaKind: "video",
      fileName: "clip.mp4",
      mimeType: "video/mp4",
      fileSizeBytes: 8_000_000,
      durationMs: 25_000,
      videoHeightPx: 720,
      explicitConsentGranted: true,
      consentPolicyVersion: "v1",
    });

    service.ingestTranscript("tenant-reindex", {
      clipId: clip.clipId,
      language: "en",
      segments: [{ startMs: 0, endMs: 4_000, text: "Legacy keyword alpha." }],
    });

    service.ingestTranscript("tenant-reindex", {
      clipId: clip.clipId,
      language: "en",
      segments: [{ startMs: 0, endMs: 4_000, text: "Updated keyword omega." }],
    });

    expect(service.searchTranscripts("tenant-reindex", { query: "alpha" }).total).toBe(0);
    expect(service.searchTranscripts("tenant-reindex", { query: "omega" }).total).toBe(1);
  });
});
