import { describe, expect, test } from "vitest";
import type { ExtractedCredentials, VerifiedPrincipal } from "../../api/v2/fmgmake-auth";
import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import { createBatch15Handlers } from "./feature-handlers";
import {
  type AirGapBundleRecord,
  type Batch15PrismaClientLike,
  type DsarErasureRecord,
  type QrSpikeBufferRecord,
  type TranslationQaRecord,
  type TrustBoardRecord,
  createBatch15PrismaRepositories,
} from "./prisma-repositories";
import type { Batch15Runtime } from "./runtime";

const SIGNING_KEY = "batch15-test-signing-key-32-bytes-min";

function createFakeDelegate<TRecord extends { readonly id: string; readonly tenantId: string }>(
  keyField: string
) {
  const rows: TRecord[] = [];
  let seq = 1;

  return {
    create: async ({ data }: { data: Record<string, unknown> }): Promise<TRecord> => {
      const now = new Date();
      const record = { ...data, id: `rec-${seq++}`, createdAt: now, updatedAt: now } as unknown as TRecord;
      rows.push(record);
      return record;
    },
    upsert: async ({
      where,
      create,
      update,
    }: {
      where: Record<string, unknown>;
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<TRecord> => {
      const compound = Object.values(where)[0] as Record<string, unknown>;
      const existingIndex = rows.findIndex(
        (row) =>
          row.tenantId === compound.tenantId &&
          (row as unknown as Record<string, unknown>)[keyField] === compound[keyField]
      );
      const now = new Date();
      if (existingIndex >= 0) {
        const updated = { ...rows[existingIndex], ...update, updatedAt: now } as unknown as TRecord;
        rows[existingIndex] = updated;
        return updated;
      }
      const created = { ...create, id: `rec-${seq++}`, createdAt: now, updatedAt: now } as unknown as TRecord;
      rows.push(created);
      return created;
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }> => {
      let count = 0;
      for (let i = 0; i < rows.length; i += 1) {
        if (rows[i].tenantId === where.tenantId && rows[i].id === where.id) {
          rows[i] = { ...rows[i], ...data, updatedAt: new Date() };
          count += 1;
        }
      }
      return { count };
    },
    findMany: async ({
      where,
      take,
      skip,
      cursor,
    }: {
      where: Record<string, unknown>;
      take?: number;
      skip?: number;
      cursor?: { id: string };
    }): Promise<TRecord[]> => {
      const filtered = rows.filter((row) => row.tenantId === where.tenantId);
      let start = 0;
      if (cursor) {
        const idx = filtered.findIndex((row) => row.id === cursor.id);
        start = idx >= 0 ? idx + (skip ?? 0) : filtered.length;
      }
      return take ? filtered.slice(start, start + take) : filtered.slice(start);
    },
    findFirst: async ({ where }: { where: Record<string, unknown> }): Promise<TRecord | null> =>
      rows.find((row) => row.tenantId === where.tenantId && row.id === where.id) ?? null,
    deleteMany: async ({ where }: { where: Record<string, unknown> }): Promise<{ count: number }> => {
      let count = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].tenantId === where.tenantId && rows[i].id === where.id) {
          rows.splice(i, 1);
          count += 1;
        }
      }
      return { count };
    },
  };
}

function createTestRuntime(): Batch15Runtime {
  const prismaFake: Batch15PrismaClientLike = {
    fmgMakeTranslationQaF71: createFakeDelegate<TranslationQaRecord>("surveyLocaleKey"),
    fmgMakeTrustBoardF72: createFakeDelegate<TrustBoardRecord>("boardSlug"),
    fmgMakeQrSpikeBufferF73: createFakeDelegate<QrSpikeBufferRecord>("eventKey"),
    fmgMakeAirGapBundleF74: createFakeDelegate<AirGapBundleRecord>("bundleKey"),
    fmgMakeDsarErasureF75: createFakeDelegate<DsarErasureRecord>("requestKey"),
  };

  const resolvePrincipal = async (credentials: ExtractedCredentials): Promise<VerifiedPrincipal | null> => {
    const token = credentials.apiKey ?? credentials.bearerToken;
    if (token === "key-tenant-a-admin") {
      return {
        actorId: "user-a",
        tenantId: "tenant-a",
        roles: ["admin", "editor", "viewer"],
        authMethod: "api_key",
      };
    }
    if (token === "key-tenant-b-admin") {
      return {
        actorId: "user-b",
        tenantId: "tenant-b",
        roles: ["admin", "editor", "viewer"],
        authMethod: "api_key",
      };
    }
    if (token === "key-tenant-a-viewer") {
      return { actorId: "viewer-a", tenantId: "tenant-a", roles: ["viewer"], authMethod: "api_key" };
    }
    return null;
  };

  return {
    repositories: createBatch15PrismaRepositories(prismaFake),
    resolvePrincipal,
    signingKey: SIGNING_KEY,
  };
}

function makeJsonRequest(
  url: string,
  method: string,
  body?: unknown,
  apiKey?: string,
  extraHeaders?: Record<string, string>
): Request {
  const headers = new Headers(extraHeaders);
  if (body !== undefined) headers.set("content-type", "application/json");
  if (apiKey) headers.set("x-api-key", apiKey);
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("FmgMake Batch 15 (R22-F71..R22-F75) full production suite", () => {
  test("rejects spoofed x-tenant-id / x-actor-roles headers with SES-2 error envelope", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch15Handlers(() => runtime);

    const spoofed = new Request(
      "https://app.fmgmake.local/api/v2/fmgmake/automated-translation-qa-back-check",
      {
        method: "GET",
        headers: { "x-tenant-id": "tenant-a", "x-actor-roles": "owner,admin" },
      }
    );
    const res = await handlers.f71TranslationQa.GET(spoofed);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { correlation_id: string; retryable: boolean };
    expect(body.correlation_id).toBeTruthy();
    expect(body.retryable).toBe(false);
  });

  test("R22-F71 supports Idempotency-Key replay, GET by id, cursor pagination, and PATCH re-check", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch15Handlers(() => runtime);
    const url = "https://app.fmgmake.local/api/v2/fmgmake/automated-translation-qa-back-check";

    const payload = {
      surveyLocaleKey: "nps-ja-jp",
      sourceLocale: "en-US",
      targetLocale: "ja-JP",
      sourceText: "Rate support from Strongly Disagree to Strongly Agree",
      backTranslatedText: "Rate support from Strongly Disagree to Strongly Agree",
      lockedLikertGlossary: ["Strongly Disagree", "Strongly Agree"],
    };

    const first = await handlers.f71TranslationQa.POST(
      makeJsonRequest(url, "POST", payload, "key-tenant-a-admin", { "Idempotency-Key": "idem-f71-1" })
    );
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { record: TranslationQaRecord };

    const replay = await handlers.f71TranslationQa.POST(
      makeJsonRequest(url, "POST", payload, "key-tenant-a-admin", { "Idempotency-Key": "idem-f71-1" })
    );
    expect(replay.headers.get("x-idempotency-replay")).toBe("true");

    const byId = await handlers.f71TranslationQa.GET(
      makeJsonRequest(`${url}?id=${firstBody.record.id}`, "GET", undefined, "key-tenant-a-admin")
    );
    expect(byId.status).toBe(200);

    const crossTenantGet = await handlers.f71TranslationQa.GET(
      makeJsonRequest(`${url}?id=${firstBody.record.id}`, "GET", undefined, "key-tenant-b-admin")
    );
    expect(crossTenantGet.status).toBe(404);

    const patched = await handlers.f71TranslationQa.PATCH(
      makeJsonRequest(
        url,
        "PATCH",
        {
          id: firstBody.record.id,
          backTranslatedText: "Totally different phrasing without anchors",
        },
        "key-tenant-a-admin"
      )
    );
    expect(patched.status).toBe(200);
    const patchedBody = (await patched.json()) as { record: TranslationQaRecord };
    expect(patchedBody.record.likertScaleDriftDetected).toBe(true);
  });

  test("R22-F72 redacts PII, blocks unapproved sensitive quotes (409), and supports PATCH approval", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch15Handlers(() => runtime);
    const url = "https://app.fmgmake.local/api/v2/fmgmake/branded-public-insight-trust-boards";

    const blocked = await handlers.f72TrustBoard.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          boardSlug: "blocked-board",
          title: "Sensitive Board",
          items: [
            {
              theme: "Security",
              actionTaken: "Rotated keys",
              quote: "Escalated compliance issue",
              sensitive: true,
              manuallyApproved: false,
            },
          ],
        },
        "key-tenant-a-admin"
      )
    );
    expect(blocked.status).toBe(409);

    const created = await handlers.f72TrustBoard.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          boardSlug: "public-q4-board",
          title: "Q4 Trust Board",
          items: [
            {
              theme: "Billing",
              actionTaken: "Contact billing@acme.io for refunds.",
              quote: "Call 415-555-0199 or email alice@acme.io anytime.",
              sensitive: true,
              manuallyApproved: true,
            },
          ],
        },
        "key-tenant-a-admin"
      )
    );
    expect(created.status).toBe(201);
    const body = (await created.json()) as {
      record: TrustBoardRecord;
      publishedItems: Array<{ quote: string }>;
    };
    expect(body.record.zeroPiiVerified).toBe(true);
    expect(body.record.piiRedactionCount).toBe(3);
    expect(body.publishedItems[0].quote).not.toContain("alice@acme.io");
  });

  test("R22-F73 buffers QR spikes with zero drops and allows PATCH flush acknowledgement", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch15Handlers(() => runtime);
    const url = "https://app.fmgmake.local/api/v2/fmgmake/high-volume-event-qr-spike-buffer";

    const res = await handlers.f73QrSpikeBuffer.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          eventKey: "expo-mainstage",
          submissions: [
            { scanId: "qr-1", payload: { nps: 10 } },
            { scanId: "qr-2", payload: { nps: 9 } },
          ],
          queueLagMs: 750,
        },
        "key-tenant-a-admin"
      )
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { record: QrSpikeBufferRecord; ingestMode: string };
    expect(body.ingestMode).toBe("async_receipt_queued");

    const flushed = await handlers.f73QrSpikeBuffer.PATCH(
      makeJsonRequest(
        url,
        "PATCH",
        { id: body.record.id, queueLagMs: 45, acknowledgeFlush: true },
        "key-tenant-a-admin"
      )
    );
    expect(flushed.status).toBe(200);
    const flushedBody = (await flushed.json()) as { record: QrSpikeBufferRecord };
    expect(flushedBody.record.ingestMode).toBe("batched_pg_upsert");
    expect(flushedBody.record.degraded).toBe(false);
  });

  test("R22-F74 blocks external egress, verifies domain-separated HMAC license, and generates Helm YAML", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch15Handlers(() => runtime);
    const url = "https://app.fmgmake.local/api/v2/fmgmake/sovereign-self-hosted-air-gap-bundle";

    const egressRes = await handlers.f74AirGapBundle.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          bundleKey: "bad-egress",
          helmChartVersion: "1.2.0",
          localR38Endpoint: "https://api.openai.com/v1/chat",
          offlineSpicedbEnabled: true,
          licensePayload: "airgap-2026",
        },
        "key-tenant-a-admin"
      )
    );
    expect(egressRes.status).toBe(400);

    const derivedKey = await derivePurposeKeyHex(SIGNING_KEY, "hmac-signing");
    const validSig = await signHmacSha256(derivedKey, "tenant-a:eu-airgap:airgap-2026");

    const okRes = await handlers.f74AirGapBundle.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          bundleKey: "eu-airgap",
          helmChartVersion: "1.2.0",
          localR38Endpoint: "https://r38.fmgmake.svc.cluster.local:8443",
          offlineSpicedbEnabled: true,
          licensePayload: "airgap-2026",
          providedLicenseSignature: validSig,
        },
        "key-tenant-a-admin"
      )
    );
    expect(okRes.status).toBe(201);
    const okBody = (await okRes.json()) as {
      record: AirGapBundleRecord;
      helmValuesYaml: string;
      offlineSpicedbSchema: string;
    };
    expect(okBody.record.zeroExternalEgress).toBe(true);
    expect(okBody.helmValuesYaml).toContain("externalEgressPolicy: DENY_ALL");
    expect(okBody.offlineSpicedbSchema).toContain("definition tenant");
  });

  test("R22-F75 recursively sweeps nested JSON PII records, computes real counts, and enforces tenant isolation", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch15Handlers(() => runtime);
    const url = "https://app.fmgmake.local/api/v2/fmgmake/automated-dsar-right-to-erasure-sweep";

    const viewerDenied = await handlers.f75DsarErasure.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          requestKey: "dsar-viewer-denied",
          regulation: "GDPR_ART_17",
          respondentIdentifier: "person@example.org",
        },
        "key-tenant-a-viewer"
      )
    );
    expect(viewerDenied.status).toBe(403);

    const okRes = await handlers.f75DsarErasure.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          requestKey: "dsar-001",
          regulation: "CCPA_DELETE",
          respondentIdentifier: "jane.doe@example.org",
          targetTables: ["responses", "nested_json_answers"],
          respondentRecords: [
            {
              table: "responses",
              recordId: "r-1",
              payload: {
                email: "jane.doe@example.org",
                npsScore: 9,
                nested: { comment: "Contact Jane.Doe@Example.org for follow-up" },
              },
            },
            {
              table: "nested_json_answers",
              recordId: "a-1",
              payload: { fullName: "Jane Doe", rating: 4 },
            },
          ],
          preserveKAnonAggregates: true,
        },
        "key-tenant-a-admin"
      )
    );
    expect(okRes.status).toBe(201);
    const okBody = (await okRes.json()) as {
      record: DsarErasureRecord;
      sanitizedRecords: Array<{ sanitizedPayload: Record<string, unknown> }>;
    };
    expect(okBody.record.purgedRecordCount).toBe(2);
    expect(okBody.sanitizedRecords[0].sanitizedPayload.email).toBe("[ERASED_DSAR]");
    expect(okBody.sanitizedRecords[0].sanitizedPayload.npsScore).toBe(9);
    expect(JSON.stringify(okBody.sanitizedRecords[0].sanitizedPayload)).not.toContain("jane.doe@example.org");

    const deleteCrossTenant = await handlers.f75DsarErasure.DELETE(
      makeJsonRequest(`${url}?id=${okBody.record.id}`, "DELETE", undefined, "key-tenant-b-admin")
    );
    expect(deleteCrossTenant.status).toBe(404);
  });
});
