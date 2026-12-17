import { beforeEach, describe, expect, test } from "vitest";
import {
  CONTRACT_ID,
  CONTRACT_VERSION,
  FEATURE_ID,
  SYNC_CHECKPOINT_TABLE,
  isPlainObject,
} from "../../../../../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_schema";
import {
  createDefaultHybridSearchService,
  resetHybridSearchServiceForTests,
  setHybridSearchServiceForTests,
} from "../handlers";
import * as routeModule from "../route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/r24-hybrid-lexical-vector-search-adapter";

function authHeaders(tenantId: string, actorId: string = "actor-test"): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": actorId,
  };
}

async function readJsonRecord(response: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await response.json();
  if (!isPlainObject(parsed)) {
    throw new Error("Expected JSON object response.");
  }
  return parsed;
}

describe("R22-F14 route security, ReBAC tenant isolation, and IDOR denial", () => {
  beforeEach(() => {
    resetHybridSearchServiceForTests();
    setHybridSearchServiceForTests(createDefaultHybridSearchService());
  });

  test("route module exports strictly GET and POST", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET", "POST"]);
  });

  test("returns 401 when authentication headers are missing", async () => {
    const getRes = await routeModule.GET(new Request(BASE_URL));
    expect(getRes.status).toBe(401);

    const postRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tenantId: "tenant-a",
          indexName: "kb",
          query: "test",
        }),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("enforces SES-1 ReBAC tenant isolation with strict 403 IDOR denial across GET and POST", async () => {
    // Cross-tenant GET status attempt
    const getStatusRes = await routeModule.GET(
      new Request(`${BASE_URL}?tenantId=tenant-b`, {
        headers: authHeaders("tenant-a"),
      })
    );
    expect(getStatusRes.status).toBe(403);
    const getStatusBody = await readJsonRecord(getStatusRes);
    expect(getStatusBody["error"]).toBe("FORBIDDEN_TENANT_IDOR");

    // Cross-tenant POST search attempt
    const postSearchRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          tenantId: "tenant-b",
          indexName: "kb",
          query: "confidential",
          queryVector: [0.5, 0.5],
        }),
      })
    );
    expect(postSearchRes.status).toBe(403);
    const postSearchBody = await readJsonRecord(postSearchRes);
    expect(postSearchBody["error"]).toBe("FORBIDDEN_TENANT_IDOR");

    // Cross-tenant POST upsert attempt
    const postUpsertRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          action: "upsert",
          tenantId: "tenant-b",
          indexName: "kb",
          documents: [
            {
              id: "doc-b1",
              tenantId: "tenant-b",
              indexName: "kb",
              title: "Secret",
              body: "Tenant B private data",
              tags: ["private"],
            },
          ],
        }),
      })
    );
    expect(postUpsertRes.status).toBe(403);

    // Cross-tenant document poisoning inside authorized tenant envelope
    const poisonRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          action: "upsert",
          tenantId: "tenant-a",
          indexName: "kb",
          documents: [
            {
              id: "doc-poison",
              tenantId: "tenant-b",
              indexName: "kb",
              title: "Poisoned",
              body: "Should be rejected",
              tags: ["bad"],
            },
          ],
        }),
      })
    );
    expect(poisonRes.status).toBe(403);
    const poisonBody = await readJsonRecord(poisonRes);
    expect(poisonBody["error"]).toBe("FORBIDDEN_TENANT_IDOR");
  });

  test("isolates tenant partitions end-to-end across upsert, hybrid search, and GET status", async () => {
    const upsertA = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          action: "upsert",
          tenantId: "tenant-a",
          indexName: "kb",
          sequenceNumber: 1,
          documents: [
            {
              id: "doc-a1",
              tenantId: "tenant-a",
              indexName: "kb",
              title: "Alpha Runbook",
              body: "Tenant A incident playbook for hybrid search.",
              tags: ["alpha"],
              embedding: [0.9, 0.1, 0.2],
            },
          ],
        }),
      })
    );
    expect(upsertA.status).toBe(200);
    expect(upsertA.headers.get("x-contract-id")).toBe(CONTRACT_ID);
    expect(upsertA.headers.get("x-contract-version")).toBe(CONTRACT_VERSION);
    expect(upsertA.headers.get("x-feature-id")).toBe(FEATURE_ID);

    const searchA = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          tenantId: "tenant-a",
          indexName: "kb",
          query: "Alpha incident playbook",
          queryVector: [0.9, 0.1, 0.2],
          topK: 5,
        }),
      })
    );
    expect(searchA.status).toBe(200);
    const searchABody = await readJsonRecord(searchA);
    expect(searchABody["mode"]).toBe("hybrid");
    expect(Array.isArray(searchABody["hits"])).toBe(true);
    if (Array.isArray(searchABody["hits"])) {
      expect(searchABody["hits"]).toHaveLength(1);
    }

    // Tenant B searching identical query & vector must receive 0 hits (strict isolation)
    const searchB = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-b"),
        body: JSON.stringify({
          tenantId: "tenant-b",
          indexName: "kb",
          query: "Alpha incident playbook",
          queryVector: [0.9, 0.1, 0.2],
          topK: 5,
        }),
      })
    );
    expect(searchB.status).toBe(200);
    const searchBBody = await readJsonRecord(searchB);
    expect(Array.isArray(searchBBody["hits"])).toBe(true);
    if (Array.isArray(searchBBody["hits"])) {
      expect(searchBBody["hits"]).toHaveLength(0);
    }

    // Tenant A GET status returns sync checkpoint from fmgmake_search_sync_checkpoints_f14
    const statusA = await routeModule.GET(
      new Request(`${BASE_URL}?indexName=kb`, {
        headers: authHeaders("tenant-a"),
      })
    );
    expect(statusA.status).toBe(200);
    const statusABody = await readJsonRecord(statusA);
    expect(statusABody["checkpointTable"]).toBe(SYNC_CHECKPOINT_TABLE);
    expect(Array.isArray(statusABody["checkpoints"])).toBe(true);
    if (Array.isArray(statusABody["checkpoints"])) {
      expect(statusABody["checkpoints"]).toHaveLength(1);
    }
  });

  test("returns 400 on malformed JSON or unsupported action", async () => {
    const badJsonRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: "{not-valid-json",
      })
    );
    expect(badJsonRes.status).toBe(400);
    const badJsonBody = await readJsonRecord(badJsonRes);
    expect(badJsonBody["error"]).toBe("INVALID_JSON");

    const badActionRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          action: "delete_all",
          tenantId: "tenant-a",
        }),
      })
    );
    expect(badActionRes.status).toBe(400);
    const badActionBody = await readJsonRecord(badActionRes);
    expect(badActionBody["error"]).toBe("UNSUPPORTED_ACTION");
  });
});
