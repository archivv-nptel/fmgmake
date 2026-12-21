import "@/modules/api/v2/fmgmake/__mocks__/tenant-fixture";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as contractFixtures from "../../../../../../../../core/shared/contracts/fixtures";
import {
  OWN19_API_PATH,
  OWN19_CLOUDEVENT_TYPE,
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OPENMLS_CONTRACT,
  OWN19_OWNER,
  OWN19_PROVIDER_UNAVAILABLE_CODE,
  OWN19_REBAC_GRPC_CONTRACT,
  Own19ClientError,
  createOwn19RebacClient,
} from "../../../../../../../../core/shared/contracts/own19_rebac_openmls_v1";
import {
  Own19ProviderUnavailableError,
  SharedAuthzedRebacAdapter,
} from "../../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";
import {
  OpenMlsDowngradeError,
  validateOpenMlsNoDowngrade,
} from "../../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_schema";
import { createSharedAuthzedRebacService } from "../../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_service";
import { createF01RouteHandlers } from "../handlers";
import { GET, OPTIONS, POST } from "../route";

vi.unmock("crypto");
vi.unmock("node:crypto");

vi.mock("@/lib/authzed", () => ({
  isAuthzedEnabled: () => false,
  getAuthzedClient: () => {
    throw new Error("disabled in unit test");
  },
  checkAuthzedHealth: async () => ({ status: "disabled" }),
}));

const BASE_URL = "https://meridian.local";
const ROUTE_URL = `${BASE_URL}${OWN19_API_PATH}`;
const VALID_TREE_HASH = "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0";

function makeAuthHeaders(
  tenantId = "tenant_alpha",
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    authorization: `Bearer fixture-key-${tenantId}`,
    "x-tenant-id": tenantId,
    "content-type": "application/json",
    ...extra,
  };
}

function makeCheckBody(tenantId = "tenant_alpha", overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "v1",
    tenant_id: tenantId,
    correlation_id: "corr-route-001",
    payload: {
      operation: "check_permission",
      resource: { objectType: "organization", objectId: "org_1" },
      permission: "read",
      subject: { object: { objectType: "user", objectId: "user_1" } },
      consistency: "minimize_latency",
    },
    ...overrides,
  };
}

function makeOpenMlsRoom(tenantId = "tenant_alpha", overrides: Record<string, unknown> = {}) {
  return {
    roomId: "room_001",
    tenantId,
    groupId: "grp_001",
    epoch: 4,
    cipherSuite: "MLS_256_DHKEMX448_AES256GCM_SHA512_Ed448",
    securityMode: "e2ee_mls_ratchet",
    treeHashSha256: VALID_TREE_HASH,
    allowDowngrade: false,
    memberCount: 4,
    ...overrides,
  };
}

function parseSseFrames(raw: string): Array<{ event: string; data: unknown }> {
  const frames: Array<{ event: string; data: unknown }> = [];
  const blocks = raw
    .split(/\n\n+/)
    .map((b) => b.trim())
    .filter(Boolean);
  for (const block of blocks) {
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) {
        event = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
    }
    const joined = dataLines.join("\n");
    let parsed: unknown = joined;
    try {
      parsed = JSON.parse(joined);
    } catch {
      // Keep raw string if non-JSON
    }
    frames.push({ event, data: parsed });
  }
  return frames;
}

function createStandaloneHandlers() {
  const adapter = new SharedAuthzedRebacAdapter({ standaloneLocalOnly: true });
  const service = createSharedAuthzedRebacService({ adapter });
  return { adapter, service, handlers: createF01RouteHandlers({ adapter, service }) };
}

describe("R22-F01 Route Handlers, OWN-19 Contracts, SSE, Security Fuzzing & Concurrency Races", () => {
  describe("OWN-19 contract constants, fixtures & OpenAPI 3.1 spec", () => {
    test("asserts exact OWN-19 frozen contract identifiers, fixtures, and OpenAPI 3.1 spec", () => {
      expect(OWN19_CONTRACT_ID).toBe("OWN-19");
      expect(OWN19_REBAC_GRPC_CONTRACT).toBe("contracts.auth.rebac.grpc.v1");
      expect(OWN19_OPENMLS_CONTRACT).toBe("contracts.e2ee.openmls.v1");
      expect(OWN19_CLOUDEVENT_TYPE).toBe("com.meridian.r22.shared_authzed_spicedb_rebac_service.v1");
      expect(OWN19_FROZEN_MILESTONE).toBe("Q1-27");
      expect(OWN19_OWNER).toBe("R22");
      expect(OWN19_PROVIDER_UNAVAILABLE_CODE).toBe("OWN19_PROVIDER_UNAVAILABLE");

      // Exercise contract fixtures
      expect(contractFixtures.createValidCheckPermissionRequest().payload.operation).toBe("check_permission");
      expect(contractFixtures.createValidWriteRelationshipsRequest().payload.operation).toBe(
        "write_relationships"
      );
      expect(contractFixtures.createValidPolicyDagRequest().payload.operation).toBe("compile_policy_dag");
      expect(contractFixtures.createCyclicPolicyDagRequest().payload.dag.nodes).toHaveLength(3);
      expect(contractFixtures.createOversizedPolicyDagRequest().payload.dag.nodes.length).toBeGreaterThan(
        256
      );
      expect(contractFixtures.createValidOpenMlsRoomRequest().payload.room.allowDowngrade).toBe(false);
      expect(contractFixtures.createDowngradeOpenMlsRequest().payload.room.allowDowngrade).toBe(true);
      expect(contractFixtures.createCrossTenantIdorFixture().headerTenantId).not.toBe(
        contractFixtures.createCrossTenantIdorFixture().bodyTenantId
      );

      // OpenAPI 3.1 JSON spec structural check
      const repoRoot = resolve(__dirname, "../../../../../../../..");
      const foundPath = resolve(repoRoot, "core/shared/contracts/own19_rebac_openmls_v1.openapi.json");
      const spec = JSON.parse(readFileSync(foundPath, "utf8")) as {
        openapi?: string;
        info?: { title?: string };
        paths?: Record<string, unknown>;
        components?: { schemas?: Record<string, unknown> };
      };
      expect(spec.openapi).toMatch(/^3\.1\./);
      expect(spec.info?.title).toBeTruthy();
      expect(Object.keys(spec.paths ?? {}).length).toBeGreaterThan(0);
      expect(spec.components?.schemas).toBeDefined();
      expect(typeof GET).toBe("function");
      expect(typeof POST).toBe("function");
      expect(typeof OPTIONS).toBe("function");
    });
  });

  describe("HTTP POST / GET / GET ?health=true / OPTIONS & createOwn19RebacClient SDK", () => {
    let handlers: ReturnType<typeof createF01RouteHandlers>;

    beforeEach(() => {
      handlers = createStandaloneHandlers().handlers;
    });

    test("handles POST JSON, GET state lookup (by id and idempotencyKey), 400/404, GET ?health=true, and OPTIONS", async () => {
      const postReq = new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-http-001" }),
        body: JSON.stringify(makeCheckBody("tenant_alpha")),
      });

      const postRes = await handlers.POST(postReq);
      expect(postRes.status).toBe(200);
      expect(postRes.headers.get("x-audit-checksum")).toMatch(/^[0-9a-f]{64}$/);

      const postJson = (await postRes.json()) as {
        ok: boolean;
        state: { id: string; tenant_id: string; audit_checksum: string; status: string };
        event: { type: string };
      };
      expect(postJson.ok).toBe(true);
      expect(postJson.state.tenant_id).toBe("tenant_alpha");
      expect(postJson.event.type).toBe(OWN19_CLOUDEVENT_TYPE);

      // GET state by id
      const getByIdRes = await handlers.GET(
        new NextRequest(`${ROUTE_URL}?id=${encodeURIComponent(postJson.state.id)}`, {
          method: "GET",
          headers: makeAuthHeaders("tenant_alpha"),
        })
      );
      expect(getByIdRes.status).toBe(200);
      const getByIdJson = (await getByIdRes.json()) as { state: { id: string } };
      expect(getByIdJson.state.id).toBe(postJson.state.id);

      // GET state by idempotency_key
      const getByKeyRes = await handlers.GET(
        new NextRequest(`${ROUTE_URL}?idempotency_key=idem-http-001`, {
          method: "GET",
          headers: makeAuthHeaders("tenant_alpha"),
        })
      );
      expect(getByKeyRes.status).toBe(200);

      // GET missing query param -> 400
      const missingParamRes = await handlers.GET(
        new NextRequest(ROUTE_URL, {
          method: "GET",
          headers: makeAuthHeaders("tenant_alpha"),
        })
      );
      expect(missingParamRes.status).toBe(400);

      // GET nonexistent state -> 404
      const notFoundRes = await handlers.GET(
        new NextRequest(`${ROUTE_URL}?id=f01_does_not_exist`, {
          method: "GET",
          headers: makeAuthHeaders("tenant_alpha"),
        })
      );
      expect(notFoundRes.status).toBe(404);

      // GET ?health=true returns strictly Own19HealthResponse with ZERO tenant/span disclosure
      const healthRes = await handlers.GET(new NextRequest(`${ROUTE_URL}?health=true`, { method: "GET" }));
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as Record<string, unknown>;
      expect(healthJson.status).toBe("healthy");
      expect(healthJson.contract).toBe(OWN19_CONTRACT_ID);
      expect(healthJson.owner).toBe(OWN19_OWNER);
      expect(healthJson.milestone).toBe(OWN19_FROZEN_MILESTONE);
      expect("observability" in healthJson).toBe(false);
      expect("spans" in healthJson).toBe(false);

      // OPTIONS -> 204
      const optRes = await handlers.OPTIONS();
      expect(optRes.status).toBe(204);
      expect(optRes.headers.get("allow")).toContain("POST");
    });

    test("handles missing/invalid Idempotency-Key (400), invalid JSON (400), and 503 Own19ProviderUnavailableError", async () => {
      // Missing Idempotency-Key -> 400
      const noIdemRes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha"),
          body: JSON.stringify(makeCheckBody("tenant_alpha")),
        })
      );
      expect(noIdemRes.status).toBe(400);

      // Invalid JSON -> 400
      const badJsonRes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-bad-json" }),
          body: "{not-json",
        })
      );
      expect(badJsonRes.status).toBe(400);

      // 503 when remote write fails closed
      const failingAdapter = new SharedAuthzedRebacAdapter({
        standaloneLocalOnly: false,
        baseBackoffMs: 0,
        sleep: async () => undefined,
        authzedClient: {
          checkPermission: async () => {
            throw new Own19ProviderUnavailableError({ correlationId: "corr-503" });
          },
          writeRelationships: async () => {
            throw new Own19ProviderUnavailableError({ correlationId: "corr-503" });
          },
        },
      });
      const failHandlers = createF01RouteHandlers({ adapter: failingAdapter });
      const res503 = await failHandlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-503" }),
          body: JSON.stringify({
            schemaVersion: "v1",
            tenant_id: "tenant_alpha",
            payload: {
              operation: "write_relationships",
              updates: [
                {
                  operation: "touch",
                  resource: { objectType: "organization", objectId: "org_1" },
                  relation: "owner",
                  subject: { object: { objectType: "user", objectId: "u_1" } },
                },
              ],
            },
          }),
        })
      );
      expect(res503.status).toBe(503);
    });

    test("wires createOwn19RebacClient SDK (execute, executeStream, getState, getHealth, error handling) to createF01RouteHandlers", async () => {
      const mockFetch: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        const nextReq = new NextRequest(url, {
          method,
          headers: init?.headers,
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        if (method === "POST") {
          return handlers.POST(nextReq);
        }
        if (method === "OPTIONS") {
          return handlers.OPTIONS();
        }
        return handlers.GET(nextReq);
      });

      const client = createOwn19RebacClient({
        baseUrl: BASE_URL,
        tenantId: "tenant_alpha",
        getAuthorization: async () => "Bearer fixture-key-tenant_alpha",
        fetchImpl: mockFetch,
      });

      const execRes = await client.execute(
        contractFixtures.createValidCheckPermissionRequest({ tenantId: "tenant_alpha" }),
        {
          idempotencyKey: "idem-sdk-001",
        }
      );
      expect(execRes.ok).toBe(true);
      expect(execRes.state.tenant_id).toBe("tenant_alpha");

      const stateRes = await client.getState({ id: execRes.state.id });
      expect(stateRes.state.id).toBe(execRes.state.id);

      const healthRes = await client.getHealth();
      expect(healthRes).toBeDefined();

      const streamedEvents: string[] = [];
      for await (const frame of client.executeStream(
        contractFixtures.createValidCheckPermissionRequest({ tenantId: "tenant_alpha" }),
        { idempotencyKey: "idem-sdk-stream-001" }
      )) {
        streamedEvents.push(frame.event);
      }
      expect(streamedEvents).toContain("state_transition");
      expect(streamedEvents).toContain("cloudevent");
      expect(streamedEvents).toContain("done");

      // Error handling -> Own19ClientError
      await expect(client.getState({ id: "nonexistent_id" })).rejects.toThrow(Own19ClientError);
    });
  });

  describe("SSE async progress stream (Accept: text/event-stream and ?stream=true)", () => {
    test("streams ordered state_transition frames, OWN-19 cloudevent frame, and done frame for Accept: text/event-stream", async () => {
      const { handlers } = createStandaloneHandlers();

      const res = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", {
            accept: "text/event-stream",
            "idempotency-key": "idem-sse-header-001",
          }),
          body: JSON.stringify(makeCheckBody("tenant_alpha")),
        })
      );

      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");

      const frames = parseSseFrames(await res.text());
      const transitionFrames = frames.filter((f) => f.event === "state_transition");
      const cloudEventFrames = frames.filter((f) => f.event === "cloudevent");
      const doneFrames = frames.filter((f) => f.event === "done");

      expect(transitionFrames.length).toBeGreaterThanOrEqual(4);
      expect(cloudEventFrames).toHaveLength(1);
      expect((cloudEventFrames[0]?.data as { type?: string })?.type).toBe(OWN19_CLOUDEVENT_TYPE);
      expect(doneFrames).toHaveLength(1);

      const lastTransitionIdx = frames.findLastIndex((f) => f.event === "state_transition");
      const doneIdx = frames.findIndex((f) => f.event === "done");
      expect(lastTransitionIdx).toBeLessThan(doneIdx);
    });

    test("streams SSE frames for ?stream=true and emits error+done frames on invalid SSE payload", async () => {
      const { handlers } = createStandaloneHandlers();

      const okRes = await handlers.POST(
        new NextRequest(`${ROUTE_URL}?stream=true`, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-sse-query-001" }),
          body: JSON.stringify(makeCheckBody("tenant_alpha")),
        })
      );
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("content-type")).toContain("text/event-stream");
      const okFrames = parseSseFrames(await okRes.text());
      expect(okFrames.some((f) => f.event === "state_transition")).toBe(true);
      expect(okFrames.some((f) => f.event === "cloudevent")).toBe(true);
      expect(okFrames.some((f) => f.event === "done")).toBe(true);

      const errRes = await handlers.POST(
        new NextRequest(`${ROUTE_URL}?stream=true`, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-sse-err-001" }),
          body: JSON.stringify({ schemaVersion: "v2", tenant_id: "tenant_alpha" }),
        })
      );
      const errFrames = parseSseFrames(await errRes.text());
      expect(errFrames.some((f) => f.event === "error")).toBe(true);
      expect(errFrames.some((f) => f.event === "done")).toBe(true);
    });
  });

  describe("Cross-tenant IDOR, header injection & 25-case adversarial fuzzing", () => {
    let handlers: ReturnType<typeof createF01RouteHandlers>;

    beforeEach(() => {
      handlers = createStandaloneHandlers().handlers;
    });

    test("rejects missing/malformed auth with 401, header/body tenant mismatch with 403, and cross-tenant state IDOR with 404", async () => {
      // Missing auth -> 401
      const unauthRes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": "idem-unauth" },
          body: JSON.stringify(makeCheckBody("tenant_alpha")),
        })
      );
      expect(unauthRes.status).toBe(401);

      // Malformed Authorization header -> 401
      const badAuthRes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: {
            authorization: "Basic dXNlcjpwYXNz",
            "content-type": "application/json",
            "idempotency-key": "idem-bad-auth",
          },
          body: JSON.stringify(makeCheckBody("tenant_alpha")),
        })
      );
      expect(badAuthRes.status).toBe(401);

      // x-api-key auth works; header mismatch -> 403
      const headerMismatchRes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: {
            "x-api-key": "fixture-key-tenant_alpha",
            "x-tenant-id": "tenant_beta",
            "content-type": "application/json",
            "idempotency-key": "idem-hdr-mismatch",
          },
          body: JSON.stringify(makeCheckBody("tenant_alpha")),
        })
      );
      expect(headerMismatchRes.status).toBe(403);

      // Body tenant mismatch -> 403
      const bodyMismatchRes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-body-mismatch" }),
          body: JSON.stringify(makeCheckBody("tenant_beta")),
        })
      );
      expect(bodyMismatchRes.status).toBe(403);

      // Create state as Tenant A, try to read as Tenant B -> 404
      const createARes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_a", { "idempotency-key": "idem-idor-a" }),
          body: JSON.stringify(makeCheckBody("tenant_a")),
        })
      );
      expect(createARes.status).toBe(200);
      const { state } = (await createARes.json()) as { state: { id: string } };

      const idorRes = await handlers.GET(
        new NextRequest(`${ROUTE_URL}?id=${encodeURIComponent(state.id)}`, {
          method: "GET",
          headers: makeAuthHeaders("tenant_b"),
        })
      );
      expect(idorRes.status).toBe(404);
    });

    test("rejects OpenMLS room tenant mismatch with 403 and control-char header injection with 400", async () => {
      const roomMismatchRes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_a", { "idempotency-key": "idem-mls-idor" }),
          body: JSON.stringify({
            schemaVersion: "v1",
            tenant_id: "tenant_a",
            payload: {
              operation: "validate_e2ee_room",
              room: makeOpenMlsRoom("tenant_b"),
            },
          }),
        })
      );
      expect(roomMismatchRes.status).toBe(403);

      // Control character in x-correlation-id -> 400
      const ctrlHeaderReq = new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: {
          "x-api-key": "fixture-key-tenant_a",
          "content-type": "application/json",
          "idempotency-key": "idem-ctrl",
        },
        body: JSON.stringify(makeCheckBody("tenant_a")),
      });
      const origGet = ctrlHeaderReq.headers.get.bind(ctrlHeaderReq.headers);
      vi.spyOn(ctrlHeaderReq.headers, "get").mockImplementation((name: string) =>
        name.toLowerCase() === "x-correlation-id" ? "corr\r\nX-Injected: 1" : origGet(name)
      );
      const ctrlRes = await handlers.POST(ctrlHeaderReq);
      expect(ctrlRes.status).toBe(400);
    });

    test("fuzzes 25 adversarial tenant IDs & payloads without leaking cross-tenant data or returning 500", async () => {
      const adversarialTenants = [
        "../tenant_admin",
        "../../etc/passwd",
        "tenant_a' OR '1'='1",
        "tenant_a; DROP TABLE fmgmake_core_f01_state_f01;--",
        "tenant\x00alpha",
        "tenant\r\nSet-Cookie: pwn=1",
        "__proto__",
        "constructor",
        "prototype",
        "",
        "   ",
        "*",
        "tenant_*",
        "tenant_a|tenant_b",
        "tenant_a&tenant_b",
        "tenant_a%00",
        "tenant_a%0d%0a",
        "<script>alert(1)</script>",
        "${7*7}",
        "{{7*7}}",
        "a".repeat(512),
        "tenant\tinvalid",
        "tenant\ninvalid",
        "tenant:colon:inject",
        "null",
      ];

      expect(adversarialTenants).toHaveLength(25);

      for (const [i, badTenant] of adversarialTenants.entries()) {
        const res = await handlers.POST(
          new NextRequest(ROUTE_URL, {
            method: "POST",
            headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": `idem-fuzz-${i}` }),
            body: JSON.stringify(makeCheckBody(badTenant)),
          })
        );
        expect([400, 401, 403, 422]).toContain(res.status);
        expect(res.status).not.toBe(500);
      }
    });
  });

  describe("OpenMLS E2EE downgrade rejection (422 / OpenMlsDowngradeError)", () => {
    test("rejects allowDowngrade: true, plaintext mode, epoch regression, and cipher-suite downgrade", async () => {
      const { handlers } = createStandaloneHandlers();

      // Establish baseline room at epoch 5 with 256-bit suite
      const baselineRes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-mls-base" }),
          body: JSON.stringify({
            schemaVersion: "v1",
            tenant_id: "tenant_alpha",
            payload: {
              operation: "validate_e2ee_room",
              room: makeOpenMlsRoom("tenant_alpha", { epoch: 5 }),
            },
          }),
        })
      );
      expect(baselineRes.status).toBe(200);

      // 1. allowDowngrade: true (schema rejects at 400; validator throws OpenMlsDowngradeError)
      const allowDowngradeRoom = makeOpenMlsRoom("tenant_alpha", {
        epoch: 6,
        allowDowngrade: true,
      });
      expect(() => validateOpenMlsNoDowngrade(allowDowngradeRoom)).toThrow(OpenMlsDowngradeError);
      const r1 = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-mls-dg-1" }),
          body: JSON.stringify({
            schemaVersion: "v1",
            tenant_id: "tenant_alpha",
            payload: { operation: "validate_e2ee_room", room: allowDowngradeRoom },
          }),
        })
      );
      expect([400, 422]).toContain(r1.status);

      // 2. Plaintext securityMode
      const plaintextRoom = makeOpenMlsRoom("tenant_alpha", {
        epoch: 6,
        securityMode: "plaintext",
      });
      expect(() => validateOpenMlsNoDowngrade(plaintextRoom)).toThrow(OpenMlsDowngradeError);
      const r2 = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-mls-dg-2" }),
          body: JSON.stringify({
            schemaVersion: "v1",
            tenant_id: "tenant_alpha",
            payload: { operation: "validate_e2ee_room", room: plaintextRoom },
          }),
        })
      );
      expect([400, 422]).toContain(r2.status);

      // 3. Epoch regression (5 -> 4) returns 422 from route
      const r3 = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-mls-dg-3" }),
          body: JSON.stringify({
            schemaVersion: "v1",
            tenant_id: "tenant_alpha",
            payload: {
              operation: "validate_e2ee_room",
              room: makeOpenMlsRoom("tenant_alpha", { epoch: 4 }),
            },
          }),
        })
      );
      expect(r3.status).toBe(422);

      // 4. Cipher-suite downgrade (256-bit -> 128-bit) returns 422 from route
      const r4 = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-mls-dg-4" }),
          body: JSON.stringify({
            schemaVersion: "v1",
            tenant_id: "tenant_alpha",
            payload: {
              operation: "validate_e2ee_room",
              room: makeOpenMlsRoom("tenant_alpha", {
                epoch: 6,
                cipherSuite: "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
              }),
            },
          }),
        })
      );
      expect(r4.status).toBe(422);
    });
  });

  describe("Concurrent Idempotency-Key race conditions", () => {
    test("executes 10 parallel identical requests only once and returns identical audit_checksum to all callers", async () => {
      const { adapter, service, handlers } = createStandaloneHandlers();
      const adapterCheckSpy = vi.spyOn(adapter, "checkPermission");

      const body = JSON.stringify(makeCheckBody("tenant_alpha"));

      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          handlers.POST(
            new NextRequest(ROUTE_URL, {
              method: "POST",
              headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-race-10x" }),
              body,
            })
          )
        )
      );

      const payloads = (await Promise.all(responses.map((r) => r.json()))) as Array<{
        state: { id: string; audit_checksum: string };
      }>;

      for (const res of responses) {
        expect(res.status).toBe(200);
      }

      const uniqueChecksums = new Set(payloads.map((p) => p.state.audit_checksum));
      const uniqueIds = new Set(payloads.map((p) => p.state.id));

      expect(uniqueChecksums.size).toBe(1);
      expect(uniqueIds.size).toBe(1);
      expect(adapterCheckSpy).toHaveBeenCalledTimes(1);
      expect(service.getObservabilitySnapshot().otelRingBuffer.size).toBeGreaterThan(0);
    });

    test("returns 409 Conflict when a parallel conflicting payload reuses the same Idempotency-Key", async () => {
      const { handlers } = createStandaloneHandlers();

      const bodyA = JSON.stringify(makeCheckBody("tenant_alpha"));
      const bodyB = JSON.stringify(
        makeCheckBody("tenant_alpha", {
          payload: {
            operation: "check_permission",
            resource: { objectType: "workspace", objectId: "ws_conflict" },
            permission: "manage",
            subject: { object: { objectType: "user", objectId: "user_2" } },
            consistency: "minimize_latency",
          },
        })
      );

      const firstRes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-race-conflict" }),
          body: bodyA,
        })
      );
      expect(firstRes.status).toBe(200);

      const conflictRes = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-race-conflict" }),
          body: bodyB,
        })
      );
      expect(conflictRes.status).toBe(409);
    });
  });
});

test.each<Record<string, string>>([
  { "x-authenticated-tenant-id": "tenant_alpha", "x-tenant-id": "tenant_alpha" },
  { authorization: "Bearer tenant:tenant_alpha" },
  { "x-api-key": "fmg_tenant_tenant_alpha.sig1234" },
])("rejects an unverified tenant claim before parsing the request body", async (headers) => {
  const request = new NextRequest("http://localhost/api/v2/fmgmake", {
    method: "POST",
    headers: new Headers({
      ...headers,
      "idempotency-key": "verify-tenant",
      "content-type": "application/json",
    }),
    body: "{",
  });
  const response = await POST(request);
  expect(response.status).toBe(401);
  expect(request.bodyUsed).toBe(false);
});
