import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { R07TelemetryOtelAdapter } from "../../../../../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_adapter";
import {
  CLOUD_EVENT_TYPE,
  CONTRACT_ID,
  CONTRACT_VERSION,
  SLO_WINDOW_TABLE,
} from "../../../../../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_schema";
import {
  InMemoryCloudEventPublisher,
  R07TelemetryOtelService,
} from "../../../../../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_service";
import {
  createR07TelemetryHookHandlers,
  resetR07TelemetryHookService,
  setR07TelemetryHookService,
} from "../handlers";
import * as routeModule from "../route";

const BASE_URL = "http://localhost/api/v2/fmgmake/r07-telemetry-error-usage-metering-hook";

function buildHeaders(overrides: Record<string, string | undefined> = {}): Headers {
  const headers = new Headers({
    "content-type": "application/json",
    "x-tenant-id": "tenant-alpha",
    "x-actor-id": "actor-admin-1",
    "x-correlation-id": "corr-test-001",
  });
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      headers.delete(key);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

describe("R22-F11 HTTP route, [SES-1] ReBAC/IDOR security, idempotency & [SES-2] fallback", () => {
  beforeEach(() => {
    resetR07TelemetryHookService();
  });

  afterEach(() => {
    resetR07TelemetryHookService();
  });

  test("route.ts exports ONLY GET and POST (Next.js App Router rule)", () => {
    const exportedKeys = Object.keys(routeModule).sort();
    expect(exportedKeys).toEqual(["GET", "POST"]);
    expect(typeof routeModule.GET).toBe("function");
    expect(typeof routeModule.POST).toBe("function");
  });

  test("POST ingests telemetry, emits [SES-3] CloudEvent, and GET returns OWN-14 SLO window", async () => {
    const publisher = new InMemoryCloudEventPublisher();
    const service = new R07TelemetryOtelService({ cloudEventPublisher: publisher });
    setR07TelemetryHookService(service);

    const postReq = new Request(BASE_URL, {
      method: "POST",
      headers: buildHeaders({ "x-idempotency-key": "idem-001" }),
      body: JSON.stringify({
        tenantId: "tenant-alpha",
        kind: "span",
        traceId: "trace-route-0001",
        span: {
          traceId: "trace-route-0001",
          spanId: "span-100",
          operationName: "POST /api/v2/forms",
          serviceName: "fmgmake-api",
          status: "error",
          durationMs: 420,
          startedAt: new Date().toISOString(),
        },
      }),
    });

    const postRes = await routeModule.POST(postReq);
    expect(postRes.status).toBe(201);
    expect(postRes.headers.get("x-contract-id")).toBe(CONTRACT_ID);
    expect(postRes.headers.get("x-contract-version")).toBe(CONTRACT_VERSION);
    expect(postRes.headers.get("x-correlation-id")).toBe("corr-test-001");

    const postBody = await postRes.json();
    expect(postBody.sampling.sampled).toBe(true);
    expect(postBody.sampling.reason).toBe("error_trace_preserved");
    expect(postBody.idempotentReplay).toBe(false);
    expect(postBody.cloudEvent.type).toBe(CLOUD_EVENT_TYPE);
    expect(publisher.listEvents("tenant-alpha")).toHaveLength(1);

    const getReq = new Request(`${BASE_URL}?windowMinutes=30&serviceName=fmgmake-api&includeHealth=true`, {
      method: "GET",
      headers: buildHeaders(),
    });
    const getRes = await routeModule.GET(getReq);
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.contractId).toBe(CONTRACT_ID);
    expect(getBody.sloWindow.table).toBe(SLO_WINDOW_TABLE);
    expect(getBody.sloWindow.totalEvents).toBe(1);
    expect(getBody.sloWindow.errorCount).toBe(1);
    expect(getBody.collectorHealth.ok).toBe(true);
  });

  test("[SES-1] blocks cross-tenant IDOR on both POST and GET with 403", async () => {
    const postIdor = new Request(BASE_URL, {
      method: "POST",
      headers: buildHeaders({ "x-tenant-id": "tenant-alpha" }),
      body: JSON.stringify({
        tenantId: "tenant-victim",
        kind: "error",
        traceId: "trace-idor-0001",
        errorEvent: {
          errorCode: "E_TEST",
          errorType: "TestError",
          message: "Attempted cross-tenant injection",
        },
      }),
    });
    const postRes = await routeModule.POST(postIdor);
    expect(postRes.status).toBe(403);
    const postBody = await postRes.json();
    expect(postBody.error.code).toBe("FORBIDDEN_CROSS_TENANT_ACCESS");

    const getIdor = new Request(`${BASE_URL}?tenantId=tenant-victim`, {
      method: "GET",
      headers: buildHeaders({ "x-tenant-id": "tenant-alpha" }),
    });
    const getRes = await routeModule.GET(getIdor);
    expect(getRes.status).toBe(403);
    const getBody = await getRes.json();
    expect(getBody.error.code).toBe("FORBIDDEN_CROSS_TENANT_ACCESS");
  });

  test("rejects missing authentication headers with 401", async () => {
    const noTenant = await routeModule.GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: buildHeaders({ "x-tenant-id": undefined }),
      })
    );
    expect(noTenant.status).toBe(401);
    expect((await noTenant.json()).error.code).toBe("UNAUTHORIZED_MISSING_TENANT");

    const noActor = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders({ "x-actor-id": undefined }),
        body: JSON.stringify({}),
      })
    );
    expect(noActor.status).toBe(401);
    expect((await noActor.json()).error.code).toBe("UNAUTHORIZED_MISSING_ACTOR");
  });

  test("handles idempotent replay (200) and idempotency key conflict (409)", async () => {
    const payload = {
      tenantId: "tenant-alpha",
      kind: "usage_metering",
      traceId: "trace-idem-0001",
      usageMeter: {
        meterName: "webhook_deliveries",
        unit: "events",
        quantity: 42,
        estimatedCostUsd: 0.12,
      },
    };

    const first = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders({ "x-idempotency-key": "idem-key-42" }),
        body: JSON.stringify(payload),
      })
    );
    expect(first.status).toBe(201);

    const replay = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders({ "x-idempotency-key": "idem-key-42" }),
        body: JSON.stringify(payload),
      })
    );
    expect(replay.status).toBe(200);
    expect((await replay.json()).idempotentReplay).toBe(true);

    const conflict = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders({ "x-idempotency-key": "idem-key-42" }),
        body: JSON.stringify({
          ...payload,
          usageMeter: { ...payload.usageMeter, quantity: 999 },
        }),
      })
    );
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("IDEMPOTENCY_KEY_CONFLICT");
  });

  test("returns 400 for malformed JSON, non-object JSON, and invalid query flags; 422 for schema errors", async () => {
    const badJson = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders(),
        body: "{not-valid-json",
      })
    );
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).error.code).toBe("BAD_REQUEST_INVALID_JSON");

    const arrayBody = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify(["not", "an", "object"]),
      })
    );
    expect(arrayBody.status).toBe(400);

    const badQuery = await routeModule.GET(
      new Request(`${BASE_URL}?includeHealth=maybe`, {
        method: "GET",
        headers: buildHeaders(),
      })
    );
    expect(badQuery.status).toBe(400);
    expect((await badQuery.json()).error.code).toBe("BAD_REQUEST_INVALID_QUERY");

    const schemaError = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify({
          tenantId: "tenant-alpha",
          kind: "span",
          traceId: "short",
        }),
      })
    );
    expect(schemaError.status).toBe(422);
    expect((await schemaError.json()).error.code).toBe("CONTRACT_VALIDATION_FAILED");
  });

  test("[SES-2] returns 202 degraded-mode fallback when R07 OTel collector is unavailable", async () => {
    const adapter = new R07TelemetryOtelAdapter();
    adapter.setCollectorAvailable(false);
    setR07TelemetryHookService(new R07TelemetryOtelService({ adapter }));

    const postRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify({
          tenantId: "tenant-alpha",
          kind: "error",
          traceId: "trace-degraded-01",
          errorEvent: {
            errorCode: "E_COLLECTOR_DRILL",
            errorType: "DrillError",
            message: "Testing degraded fallback mode",
          },
        }),
      })
    );

    expect(postRes.status).toBe(202);
    const body = await postRes.json();
    expect(body.collectorStatus).toBe("degraded_fallback");
    expect(body.fallbackBuffered).toBe(true);

    const getRes = await routeModule.GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: buildHeaders(),
      })
    );
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.sloWindow.collectorStatus).toBe("degraded_fallback");
    expect(getBody.sloWindow.fallbackBufferedCount).toBe(1);
    expect(getBody.collectorHealth.ok).toBe(false);
  });

  test("maps unexpected service failures to 503 SERVICE_UNAVAILABLE", async () => {
    const brokenService = {
      getSloWindow: async () => {
        throw new Error("Simulated backend outage");
      },
      ingest: async () => {
        throw new Error("Simulated ingest outage");
      },
    } as unknown as R07TelemetryOtelService;

    const { handleGet, handlePost } = createR07TelemetryHookHandlers(brokenService);

    const getRes = await handleGet(new Request(BASE_URL, { method: "GET", headers: buildHeaders() }));
    expect(getRes.status).toBe(503);
    expect((await getRes.json()).error.code).toBe("SERVICE_UNAVAILABLE");

    const postRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify({ tenantId: "tenant-alpha" }),
      })
    );
    expect(postRes.status).toBe(503);
    expect((await postRes.json()).error.code).toBe("SERVICE_UNAVAILABLE");
  });
});
