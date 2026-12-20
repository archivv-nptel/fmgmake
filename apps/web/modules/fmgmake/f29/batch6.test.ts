import { describe, expect, test } from "vitest";
import type { PrincipalResolver } from "../../api/v2/fmgmake-auth";
import { derivePurposeKeyHex, sha256Hex, signHmacSha256 } from "../crypto";
import { createBatch6PrincipalResolver } from "./auth-resolver";
import {
  type Batch6HandlerDeps,
  handleF26Get,
  handleF26Post,
  handleF27Get,
  handleF27Post,
  handleF28Get,
  handleF28Post,
  handleF29Get,
  handleF29Post,
  handleF30Get,
  handleF30Post,
} from "./feature-handlers";
import {
  type Batch6PrismaClientLike,
  type F26CommsDeliveryRecord,
  type F27EnterpriseScimRecord,
  type F28GraphSyncEntityRecord,
  type F29AudioMediaSessionRecord,
  type F30OcrExtractionJobRecord,
  createBatch6PrismaRepositories,
} from "./prisma-repositories";
import { BATCH6_CONTRACTS } from "./schemas";

const TEST_SECRET = "batch6-test-secret-32-bytes-minimum-key";

function createTestPrismaDouble(): Batch6PrismaClientLike {
  const f26Rows: F26CommsDeliveryRecord[] = [];
  const f27Rows: F27EnterpriseScimRecord[] = [];
  const f28Rows: F28GraphSyncEntityRecord[] = [];
  const f29Rows: F29AudioMediaSessionRecord[] = [];
  const f30Rows: F30OcrExtractionJobRecord[] = [];

  return {
    fmgMakeCommsDeliveryLogF26: {
      create: async ({ data }) => {
        const row: F26CommsDeliveryRecord = {
          id: `f26_${String(f26Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f26Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f26Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f26Rows.find(
          (row) => row.tenantId === where.tenantId && row.replyCorrelationId === where.replyCorrelationId
        ) ?? null,
    },
    fmgMakeEnterpriseScimSyncF27: {
      create: async ({ data }) => {
        const row: F27EnterpriseScimRecord = {
          id: `f27_${String(f27Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f27Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f27Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) => f27Rows.find((row) => row.tenantId === where.tenantId) ?? null,
    },
    fmgMakeGraphSyncEntityF28: {
      create: async ({ data }) => {
        const row: F28GraphSyncEntityRecord = {
          id: `f28_${String(f28Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f28Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f28Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
    fmgMakeAudioMediaSessionF29: {
      create: async ({ data }) => {
        const row: F29AudioMediaSessionRecord = {
          id: `f29_${String(f29Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f29Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f29Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
    fmgMakeOcrExtractionJobF30: {
      create: async ({ data }) => {
        const row: F30OcrExtractionJobRecord = {
          id: `f30_${String(f30Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f30Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f30Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
  };
}

function createTestDeps(roleMode: "admin" | "viewer" = "admin"): Batch6HandlerDeps {
  const resolvePrincipal: PrincipalResolver = async (creds) => {
    if (creds.apiKey === "valid-tenant-a-key") {
      return {
        actorId: "actor_a",
        tenantId: "tenant_a",
        roles: roleMode === "admin" ? ["admin", "editor", "viewer"] : ["viewer"],
        authMethod: "api_key",
      };
    }
    return null;
  };
  return {
    resolvePrincipal,
    repositories: createBatch6PrismaRepositories(createTestPrismaDouble()),
    signingSecret: TEST_SECRET,
    encryptionSecret: TEST_SECRET,
  };
}

function makeRequest(
  path: string,
  method: "GET" | "POST",
  body?: unknown,
  extraHeaders?: Record<string, string>
): Request {
  const headers: Record<string, string> = {
    "x-api-key": "valid-tenant-a-key",
    ...extraHeaders,
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  return new Request(`https://app.fmgmake.local${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("Batch 6 Auth Resolver & Security Guards", () => {
  test("resolves hashed API key and session membership via DI resolver", async () => {
    const rawKey = "fmg_live_secret_token_batch6";
    const expectedHash = await sha256Hex(rawKey);
    const resolver = createBatch6PrincipalResolver({
      findApiKeyByHash: async (hash) =>
        hash === expectedHash ? { id: "key_1", organizationId: "org_alpha" } : null,
      resolveSessionMembership: async () => ({
        userId: "user_99",
        organizationId: "org_beta",
        role: "owner",
      }),
    });

    const apiPrincipal = await resolver({ apiKey: rawKey });
    expect(apiPrincipal?.tenantId).toBe("org_alpha");
    expect(apiPrincipal?.authMethod).toBe("api_key");

    const sessionPrincipal = await resolver({ sessionCookie: "sess_token" });
    expect(sessionPrincipal?.tenantId).toBe("org_beta");
    expect(sessionPrincipal?.roles).toContain("owner");
  });

  test("rejects unauthenticated requests with 401 and spoofed x-tenant-id with 403", async () => {
    const deps = createTestDeps();
    const unauthRes = await handleF26Get(
      new Request("https://app.fmgmake.local/api/v2/fmgmake/r25-branded-email-edge-inbound-reply-pipe"),
      deps
    );
    expect(unauthRes.status).toBe(401);

    const spoofRes = await handleF26Get(
      makeRequest("/api/v2/fmgmake/r25-branded-email-edge-inbound-reply-pipe", "GET", undefined, {
        "x-tenant-id": "tenant_b",
      }),
      deps
    );
    expect(spoofRes.status).toBe(403);
  });

  test("blocks cross-tenant IDOR body mismatch with 403", async () => {
    const deps = createTestDeps();
    const res = await handleF28Post(
      makeRequest("/api/v2/fmgmake/r42-lightrag-multi-hop-context-enrichment", "POST", {
        tenantId: "tenant_other",
        sourceDocumentId: "doc_1",
        entityKey: "entity:a",
        entityType: "workflow",
        queryText: "find hops",
        edges: [{ targetEntityKey: "entity:b", relation: "uses", weight: 0.9 }],
      }),
      deps
    );
    expect(res.status).toBe(403);
  });
});

describe("R22-F26 Branded Email Edge & Inbound Reply Pipe", () => {
  test("signs outbound DKIM, encrypts body, and correlates verified inbound replies", async () => {
    const deps = createTestDeps();
    const outRes = await handleF26Post(
      makeRequest("/api/v2/fmgmake/r25-branded-email-edge-inbound-reply-pipe", "POST", {
        direction: "outbound_dkim",
        senderDomain: "mail.meridian.io",
        recipientEmail: "customer@example.org",
        subject: "Welcome Survey",
        bodyText: "Sensitive onboarding payload",
        replyCorrelationId: "corr_thread_42",
      }),
      deps
    );
    expect(outRes.status).toBe(201);
    expect(outRes.headers.get("Cache-Control")).toBe("no-store");
    const outData = (await outRes.json()) as {
      record: F26CommsDeliveryRecord;
      cloudEvent: { type: string };
    };
    expect(outData.cloudEvent.type).toBe(BATCH6_CONTRACTS.f26.cloudEventType);
    expect(outData.record.encryptedPayloadB64).not.toContain("Sensitive onboarding payload");

    const signingKeyHex = await derivePurposeKeyHex(TEST_SECRET, "hmac-signing");
    const validInboundSig = await signHmacSha256(
      signingKeyHex,
      "tenant_a|mail.meridian.io|customer@example.org|Welcome Survey|corr_thread_42"
    );
    const inRes = await handleF26Post(
      makeRequest("/api/v2/fmgmake/r25-branded-email-edge-inbound-reply-pipe", "POST", {
        direction: "inbound_reply",
        senderDomain: "mail.meridian.io",
        recipientEmail: "customer@example.org",
        subject: "Welcome Survey",
        bodyText: "Inbound customer reply",
        replyCorrelationId: "corr_thread_42",
        inboundDkimSignatureHex: validInboundSig,
      }),
      deps
    );
    expect(inRes.status).toBe(201);
    const inData = (await inRes.json()) as { correlatedOutboundId: string | null; dkimVerified: boolean };
    expect(inData.dkimVerified).toBe(true);
    expect(inData.correlatedOutboundId).toBe(outData.record.id);
  });

  test("rejects inbound reply with tampered DKIM signature with 401", async () => {
    const deps = createTestDeps();
    const res = await handleF26Post(
      makeRequest("/api/v2/fmgmake/r25-branded-email-edge-inbound-reply-pipe", "POST", {
        direction: "inbound_reply",
        senderDomain: "mail.meridian.io",
        recipientEmail: "customer@example.org",
        subject: "Tampered",
        bodyText: "Body",
        replyCorrelationId: "corr_bad_1",
        inboundDkimSignatureHex: "a".repeat(64),
      }),
      deps
    );
    expect(res.status).toBe(401);
  });
});

describe("R22-F27 SSO, SCIM & Immutable Audit Log", () => {
  test("maps SCIM group to ReBAC tuple and chains immutable HMAC audit hashes", async () => {
    const deps = createTestDeps("admin");
    const signingKeyHex = await derivePurposeKeyHex(TEST_SECRET, "hmac-signing");
    const firstSig = await signHmacSha256(signingKeyHex, "tenant_a|scim2|assertion-1");
    const res1 = await handleF27Post(
      makeRequest("/api/v2/fmgmake/sso-saml-oidc-scim-immutable-audit-log", "POST", {
        protocol: "scim2",
        scimGroupId: "grp_eng",
        rebacObjectRef: "workspace:core",
        rebacRelation: "admin",
        subjectExternalId: "ext_u1",
        assertionPayload: "assertion-1",
        assertionSignatureHex: firstSig,
        requireSignedAssertion: true,
      }),
      deps
    );
    expect(res1.status).toBe(201);
    const data1 = (await res1.json()) as { record: F27EnterpriseScimRecord };
    expect(data1.record.auditPrevHashHex).toBe("0".repeat(64));

    const res2 = await handleF27Post(
      makeRequest("/api/v2/fmgmake/sso-saml-oidc-scim-immutable-audit-log", "POST", {
        protocol: "oidc",
        scimGroupId: "grp_eng",
        rebacObjectRef: "workspace:core",
        rebacRelation: "editor",
        subjectExternalId: "ext_u2",
        assertionPayload: "assertion-2",
      }),
      deps
    );
    expect(res2.status).toBe(201);
    const data2 = (await res2.json()) as { record: F27EnterpriseScimRecord };
    expect(data2.record.auditPrevHashHex).toBe(data1.record.auditEntryHashHex);

    const listRes = await handleF27Get(
      makeRequest("/api/v2/fmgmake/sso-saml-oidc-scim-immutable-audit-log", "GET"),
      deps
    );
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { count: number };
    expect(listData.count).toBe(2);
  });

  test("rejects viewer role with 403 and invalid signed assertion with 401", async () => {
    const viewerDeps = createTestDeps("viewer");
    const forbiddenRes = await handleF27Post(
      makeRequest("/api/v2/fmgmake/sso-saml-oidc-scim-immutable-audit-log", "POST", {
        protocol: "saml2",
        scimGroupId: "grp_sec",
        rebacObjectRef: "workspace:sec",
        rebacRelation: "admin",
        subjectExternalId: "ext_u3",
        assertionPayload: "saml-xml",
      }),
      viewerDeps
    );
    expect(forbiddenRes.status).toBe(403);

    const adminDeps = createTestDeps("admin");
    const badSigRes = await handleF27Post(
      makeRequest("/api/v2/fmgmake/sso-saml-oidc-scim-immutable-audit-log", "POST", {
        protocol: "saml2",
        scimGroupId: "grp_sec",
        rebacObjectRef: "workspace:sec",
        rebacRelation: "admin",
        subjectExternalId: "ext_u3",
        assertionPayload: "saml-xml",
        assertionSignatureHex: "f".repeat(64),
        requireSignedAssertion: true,
      }),
      adminDeps
    );
    expect(badSigRes.status).toBe(401);
  });
});

describe("R22-F28 LightRAG Multi-Hop Context Enrichment", () => {
  test("performs 2-hop hybrid graph traversal and supports per-tenant degraded lexical fallback", async () => {
    const deps = createTestDeps();
    await handleF28Post(
      makeRequest("/api/v2/fmgmake/r42-lightrag-multi-hop-context-enrichment", "POST", {
        sourceDocumentId: "doc_1",
        entityKey: "entity:compliance_team",
        entityType: "organization",
        queryText: "seed hop 2",
        edges: [{ targetEntityKey: "entity:legal_counsel", relation: "escalates_to", weight: 0.95 }],
      }),
      deps
    );

    const hop2Res = await handleF28Post(
      makeRequest("/api/v2/fmgmake/r42-lightrag-multi-hop-context-enrichment", "POST", {
        sourceDocumentId: "doc_2",
        entityKey: "entity:onboarding_flow",
        entityType: "workflow",
        queryText: "trace 2-hop neighbors",
        hopDepth: 2,
        edges: [{ targetEntityKey: "entity:compliance_team", relation: "reviewed_by", weight: 0.9 }],
      }),
      deps
    );
    expect(hop2Res.status).toBe(201);
    const hop2Data = (await hop2Res.json()) as {
      enrichedHopEntities: string[];
      record: F28GraphSyncEntityRecord;
    };
    expect(hop2Data.enrichedHopEntities).toContain("entity:legal_counsel");
    expect(hop2Data.record.retrievalMode).toBe("hybrid_2hop_graph");

    const degradedRes = await handleF28Post(
      makeRequest("/api/v2/fmgmake/r42-lightrag-multi-hop-context-enrichment", "POST", {
        sourceDocumentId: "doc_3",
        entityKey: "entity:onboarding_flow",
        entityType: "workflow",
        queryText: "degraded query",
        edges: [{ targetEntityKey: "entity:compliance_team", relation: "reviewed_by", weight: 0.8 }],
        simulateGraphDegraded: true,
      }),
      deps
    );
    expect(degradedRes.status).toBe(201);
    const degradedData = (await degradedRes.json()) as {
      degraded: boolean;
      record: F28GraphSyncEntityRecord;
    };
    expect(degradedData.degraded).toBe(true);
    expect(degradedData.record.retrievalMode).toBe("lexical_degraded_fallback");

    const listRes = await handleF28Get(
      makeRequest("/api/v2/fmgmake/r42-lightrag-multi-hop-context-enrichment", "GET"),
      deps
    );
    expect(listRes.status).toBe(200);
  });
});

describe("R22-F29 Multilingual TTS & Voice Command Mode", () => {
  test("classifies voice command intents, plans streaming chunks, and falls back cleanly on degraded engine", async () => {
    const deps = createTestDeps();
    const cmdRes = await handleF29Post(
      makeRequest("/api/v2/fmgmake/r02-multilingual-tts-r10-voice-command-mode", "POST", {
        mode: "voice_command",
        languageCode: "hi-IN",
        codec: "opus_24k",
        transcriptOrText: "please submit this survey now",
        vadSilenceThresholdMs: 300,
      }),
      deps
    );
    expect(cmdRes.status).toBe(201);
    const cmdData = (await cmdRes.json()) as {
      record: F29AudioMediaSessionRecord;
      streamingChunks: { seq: number; bytes: number }[];
    };
    expect(cmdData.record.commandIntent).toBe("form.submit");
    expect(cmdData.streamingChunks.length).toBeGreaterThan(0);

    const degradedRes = await handleF29Post(
      makeRequest("/api/v2/fmgmake/r02-multilingual-tts-r10-voice-command-mode", "POST", {
        mode: "multilingual_tts",
        languageCode: "en-US",
        codec: "opus_24k",
        transcriptOrText: "Welcome to the interactive voice assistant.",
        simulateEngineDegraded: true,
      }),
      deps
    );
    expect(degradedRes.status).toBe(201);
    const degradedData = (await degradedRes.json()) as {
      degraded: boolean;
      record: F29AudioMediaSessionRecord;
    };
    expect(degradedData.degraded).toBe(true);
    expect(degradedData.record.codec).toBe("pcm_16k");

    const getRes = await handleF29Get(
      makeRequest("/api/v2/fmgmake/r02-multilingual-tts-r10-voice-command-mode", "GET"),
      deps
    );
    expect(getRes.status).toBe(200);
  });
});

describe("R22-F30 Neural OCR & Attachment Ingestion", () => {
  test("routes OCR tiers by confidence, emits bounding boxes and Markdown tables, and enforces 10 MiB cap", async () => {
    const deps = createTestDeps();
    const fastRes = await handleF30Post(
      makeRequest("/api/v2/fmgmake/r34-neural-ocr-r43-attachment-ingestion", "POST", {
        attachmentName: "receipt.pdf",
        mimeType: "application/pdf",
        payloadBase64: "JVBERi0xLjQK",
        pageCount: 2,
        extractedLines: ["Receipt #77", "Amount: 450"],
        initialConfidence: 0.94,
      }),
      deps
    );
    expect(fastRes.status).toBe(201);
    const fastData = (await fastRes.json()) as { record: F30OcrExtractionJobRecord };
    expect(fastData.record.ocrEngineTier).toBe("tesseract_cpu_fast");
    expect(fastData.record.markdownTable).toContain("| Page | Line | Confidence |");
    expect(fastData.record.boxesJson).toHaveLength(2);

    const visionRes = await handleF30Post(
      makeRequest("/api/v2/fmgmake/r34-neural-ocr-r43-attachment-ingestion", "POST", {
        attachmentName: "handwritten.png",
        mimeType: "image/png",
        payloadBase64: "iVBORw0KGgo=",
        pageCount: 1,
        extractedLines: ["Handwritten note"],
        initialConfidence: 0.52,
      }),
      deps
    );
    expect(visionRes.status).toBe(201);
    const visionData = (await visionRes.json()) as { record: F30OcrExtractionJobRecord };
    expect(visionData.record.ocrEngineTier).toBe("minicpm_v_vision");

    const oversizedBase64 = "A".repeat(13_981_020);
    const tooLargeRes = await handleF30Post(
      makeRequest("/api/v2/fmgmake/r34-neural-ocr-r43-attachment-ingestion", "POST", {
        attachmentName: "huge.pdf",
        mimeType: "application/pdf",
        payloadBase64: oversizedBase64,
        pageCount: 10,
        extractedLines: ["Overflow"],
        initialConfidence: 0.9,
      }),
      deps
    );
    expect(tooLargeRes.status).toBe(413);

    const getRes = await handleF30Get(
      makeRequest("/api/v2/fmgmake/r34-neural-ocr-r43-attachment-ingestion", "GET"),
      deps
    );
    expect(getRes.status).toBe(200);
  });
});
