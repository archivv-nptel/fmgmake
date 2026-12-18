import { beforeEach, describe, expect, test } from "vitest";
import {
  GRAPH_RAG_CLOUD_EVENT_TYPE,
  GRAPH_RAG_FEATURE_ID,
  GRAPH_RAG_OWNERSHIP,
  GRAPH_SYNC_TABLE_NAME,
} from "../../../../../../../ai/graph-rag/index";
import { defaultGraphRagService } from "./handlers";
import * as routeModule from "./route";

const ROUTE_URL = "http://localhost:3000/api/v2/fmgmake/r42-lightrag-multi-hop-context-enrichment";

function createJsonPost(body: unknown): Request {
  return new Request(ROUTE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  const payload: unknown = await response.json();
  if (!isRecord(payload)) {
    throw new Error("Expected JSON object response");
  }
  return payload;
}

describe("/api/v2/fmgmake/r42-lightrag-multi-hop-context-enrichment route", () => {
  beforeEach(() => {
    defaultGraphRagService.reset();
  });

  test("exports ONLY GET and POST handlers", () => {
    const exportedKeys = Object.keys(routeModule).toSorted();
    expect(exportedKeys).toEqual(["GET", "POST"]);
  });

  test("GET returns R22-F28 ownership, table model, and SLA metadata", async () => {
    const response = await routeModule.GET(new Request(ROUTE_URL));
    expect(response.status).toBe(200);

    const payload = await readJsonObject(response);
    expect(payload).toMatchObject({
      ok: true,
      data: {
        featureId: GRAPH_RAG_FEATURE_ID,
        ownership: GRAPH_RAG_OWNERSHIP,
        tableName: GRAPH_SYNC_TABLE_NAME,
        cloudEventType: GRAPH_RAG_CLOUD_EVENT_TYPE,
        availability: "healthy",
      },
    });
  });

  test("POST sync ingests entities and POST enrich returns 2-hop hybrid context", async () => {
    const syncResponse = await routeModule.POST(
      createJsonPost({
        action: "sync",
        context: {
          tenantId: "tenant-route-1",
          actorId: "actor-sync",
          permissions: ["graph:write", "graph:read"],
        },
        sourceDocumentId: "doc-route-1",
        resourceId: "res-route-1",
        text: "Atlas Router delegates to Cache Layer and Audit Trail.",
        entities: [
          { label: "Atlas Router", entityType: "system", keywords: ["atlas", "router"] },
          { label: "Cache Layer", entityType: "system", keywords: ["cache"] },
          { label: "Audit Trail", entityType: "document", keywords: ["audit"] },
        ],
        edges: [
          { fromLabel: "Atlas Router", toLabel: "Cache Layer", relation: "uses", weight: 0.9 },
          { fromLabel: "Cache Layer", toLabel: "Audit Trail", relation: "logs_to", weight: 0.85 },
        ],
      })
    );

    expect(syncResponse.status).toBe(200);

    const enrichResponse = await routeModule.POST(
      createJsonPost({
        action: "enrich",
        context: {
          tenantId: "tenant-route-1",
          actorId: "actor-read",
          permissions: ["graph:read"],
        },
        query: "Atlas Router",
        maxHops: 2,
      })
    );

    expect(enrichResponse.status).toBe(200);
    const body = await readJsonObject(enrichResponse);
    expect(body["ok"]).toBe(true);
    const data = body["data"];
    expect(isRecord(data)).toBe(true);
    if (isRecord(data)) {
      expect(data["fallbackMode"]).toBe("full_2hop");
      expect(data["degraded"]).toBe(false);
      const items = data["items"];
      expect(Array.isArray(items)).toBe(true);
      if (Array.isArray(items)) {
        const hasTwoHop = items.some((item) => isRecord(item) && item["label"] === "Audit Trail");
        expect(hasTwoHop).toBe(true);
      }
    }
  });

  test("POST enforces [SES-1] ReBAC and returns 403 for unauthorized writes", async () => {
    const response = await routeModule.POST(
      createJsonPost({
        action: "sync",
        context: {
          tenantId: "tenant-route-1",
          actorId: "actor-readonly",
          permissions: ["graph:read"],
        },
        sourceDocumentId: "doc-blocked",
        resourceId: "res-blocked",
        text: "Should be blocked by ReBAC",
      })
    );

    expect(response.status).toBe(403);
  });

  test("POST set_availability triggers [SES-2] lexical-only fallback during enrich", async () => {
    await routeModule.POST(
      createJsonPost({
        action: "sync",
        context: {
          tenantId: "tenant-route-2",
          actorId: "actor-admin",
          permissions: ["graph:admin"],
        },
        sourceDocumentId: "doc-fallback-route",
        resourceId: "res-fallback-route",
        text: "Resilient lexical backup for meridian outage recovery.",
      })
    );

    const availResponse = await routeModule.POST(
      createJsonPost({
        action: "set_availability",
        context: {
          tenantId: "tenant-route-2",
          actorId: "actor-admin",
          permissions: ["graph:admin"],
        },
        availability: "unavailable",
      })
    );
    expect(availResponse.status).toBe(200);

    const enrichResponse = await routeModule.POST(
      createJsonPost({
        action: "enrich",
        context: {
          tenantId: "tenant-route-2",
          actorId: "actor-read",
          permissions: ["graph:read"],
        },
        query: "meridian outage recovery",
      })
    );

    expect(enrichResponse.status).toBe(200);
    const body = await readJsonObject(enrichResponse);
    const data = body["data"];
    expect(isRecord(data)).toBe(true);
    if (isRecord(data)) {
      expect(data["fallbackMode"]).toBe("lexical_only");
      expect(data["degraded"]).toBe(true);
      const items = data["items"];
      expect(Array.isArray(items)).toBe(true);
      if (Array.isArray(items)) {
        expect(items).toHaveLength(1);
        const first = items[0];
        expect(isRecord(first) && first["source"] === "lexical").toBe(true);
      }
    }
  });

  test("GET ?view=events returns tenant-scoped CloudEvents", async () => {
    await routeModule.POST(
      createJsonPost({
        action: "sync",
        context: {
          tenantId: "tenant-events",
          actorId: "actor-writer",
          permissions: ["graph:write"],
        },
        sourceDocumentId: "doc-evt",
        resourceId: "res-evt",
        text: "CloudEvent verification entry.",
      })
    );

    const response = await routeModule.GET(
      new Request(`${ROUTE_URL}?view=events`, {
        headers: {
          "x-tenant-id": "tenant-events",
          "x-actor-id": "actor-reader",
          "x-rebac-permissions": "graph:read",
        },
      })
    );

    expect(response.status).toBe(200);
    const body = await readJsonObject(response);
    const data = body["data"];
    expect(isRecord(data)).toBe(true);
    if (isRecord(data)) {
      const events = data["events"];
      expect(Array.isArray(events)).toBe(true);
      if (Array.isArray(events)) {
        expect(events).toHaveLength(1);
        const first = events[0];
        expect(isRecord(first) && first["type"] === GRAPH_RAG_CLOUD_EVENT_TYPE).toBe(true);
      }
    }
  });

  test("POST returns 400 for invalid JSON or unsupported action", async () => {
    const badJsonResponse = await routeModule.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      })
    );
    expect(badJsonResponse.status).toBe(400);

    const badActionResponse = await routeModule.POST(
      createJsonPost({
        action: "unknown_action",
      })
    );
    expect(badActionResponse.status).toBe(400);
  });
});
