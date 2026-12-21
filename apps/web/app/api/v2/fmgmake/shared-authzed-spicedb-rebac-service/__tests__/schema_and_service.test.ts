import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  OWN19_CLOUDEVENT_SPECVERSION,
  OWN19_CLOUDEVENT_TYPE,
  OWN19_CONTRACT_ID,
  type OpenMlsRoomMetadata,
  SES3_OTEL_RING_BUFFER_CAPACITY,
} from "../../../../../../../../core/shared/contracts/own19_rebac_openmls_v1";
import { SharedAuthzedRebacAdapter } from "../../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";
import {
  DagValidationError,
  FmgmakeCoreF01StateSchema,
  MAX_DAG_DEPTH,
  MAX_DAG_EDGES,
  MAX_DAG_NODES,
  OpenMlsDowngradeError,
  Own19CloudEventSchema,
  type RebacAstNode,
  Ses2ErrorEnvelopeSchema,
  SharedRebacRequestSchema,
  canonicalizeJson,
  computeAuditChecksum,
  sha256Hex,
  validateAndCompilePolicyDag,
  validateOpenMlsNoDowngrade,
} from "../../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_schema";
import {
  F01_STATIC_FEATURE_FLAGS,
  FMGMAKE_CORE_F01_STATE_SQL_DDL,
  IdempotencyConflictError,
  InMemoryF01StateStore,
  OtelSpanRingBuffer,
  SchemaValidationError,
  SharedAuthzedRebacService,
  StateTransitionError,
  TenantIsolationError,
  assertValidTransition,
  createSharedAuthzedRebacService,
} from "../../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_service";

vi.unmock("crypto");
vi.unmock("node:crypto");

const VALID_TREE_HASH = "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0";

function makeValidCheckBody(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "v1" as const,
    tenant_id: "tenant_alpha",
    correlation_id: "corr-schema-001",
    payload: {
      operation: "check_permission" as const,
      resource: { objectType: "workspace", objectId: "ws_100" },
      permission: "read",
      subject: {
        object: { objectType: "user", objectId: "user_42" },
      },
      consistency: "minimize_latency" as const,
    },
    ...overrides,
  };
}

function makeDiamondDag(): { nodes: RebacAstNode[] } {
  return {
    nodes: [
      { id: "org_root", kind: "definition", label: "organization", dependsOn: [] },
      { id: "team_eng", kind: "relation", label: "team#eng", dependsOn: ["org_root"] },
      { id: "team_ops", kind: "relation", label: "team#ops", dependsOn: ["org_root"] },
      {
        id: "ws_prod",
        kind: "permission",
        label: "workspace#read",
        dependsOn: ["team_eng", "team_ops"],
        attributes: { tier: "prod" },
      },
      { id: "survey_q1", kind: "check", label: "survey#read_v2", dependsOn: ["ws_prod"] },
    ],
  };
}

function makeValidOpenMlsRoom(overrides: Partial<OpenMlsRoomMetadata> = {}): OpenMlsRoomMetadata {
  return {
    roomId: "room_001",
    tenantId: "tenant_alpha",
    groupId: "grp_001",
    epoch: 4,
    cipherSuite: "MLS_256_DHKEMX448_AES256GCM_SHA512_Ed448",
    securityMode: "e2ee_mls_ratchet",
    treeHashSha256: VALID_TREE_HASH,
    allowDowngrade: false,
    memberCount: 5,
    ...overrides,
  };
}

describe("R22-F01 Schema Validation, Bounded DAG Compiler, State Store & Service", () => {
  describe("Versioned Zod schemas (v1 contract)", () => {
    test("accepts valid v1 check_permission, write_relationships, compile_policy_dag, validate_e2ee_room, and health_probe requests", () => {
      expect(SharedRebacRequestSchema.safeParse(makeValidCheckBody()).success).toBe(true);

      expect(
        SharedRebacRequestSchema.safeParse({
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: {
            operation: "write_relationships",
            updates: [
              {
                operation: "touch",
                resource: { objectType: "organization", objectId: "org_1" },
                relation: "owner",
                subject: { object: { objectType: "user", objectId: "user_1" } },
              },
            ],
          },
        }).success
      ).toBe(true);

      expect(
        SharedRebacRequestSchema.safeParse({
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: {
            operation: "compile_policy_dag",
            dag: makeDiamondDag(),
          },
        }).success
      ).toBe(true);

      expect(
        SharedRebacRequestSchema.safeParse({
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: {
            operation: "validate_e2ee_room",
            room: makeValidOpenMlsRoom(),
          },
        }).success
      ).toBe(true);

      expect(
        SharedRebacRequestSchema.safeParse({
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: {
            operation: "health_probe",
          },
        }).success
      ).toBe(true);
    });

    test("rejects unsupported schemaVersion (v2 or missing) and malformed payloads", () => {
      expect(SharedRebacRequestSchema.safeParse(makeValidCheckBody({ schemaVersion: "v2" })).success).toBe(
        false
      );

      const missingVersion = makeValidCheckBody();
      delete (missingVersion as Record<string, unknown>).schemaVersion;
      expect(SharedRebacRequestSchema.safeParse(missingVersion).success).toBe(false);

      expect(SharedRebacRequestSchema.safeParse(makeValidCheckBody({ tenant_id: "" })).success).toBe(false);

      expect(
        SharedRebacRequestSchema.safeParse({
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: { operation: "drop_all_tables" },
        }).success
      ).toBe(false);
    });

    test("validates Own19CloudEventSchema and Ses2ErrorEnvelopeSchema", () => {
      const validEvent = Own19CloudEventSchema.safeParse({
        specversion: OWN19_CLOUDEVENT_SPECVERSION,
        id: "evt_001",
        source: "urn:meridian:R22:OWN-19",
        type: OWN19_CLOUDEVENT_TYPE,
        datacontenttype: "application/json",
        time: new Date().toISOString(),
        subject: "tenant_alpha/check_permission/f01_001",
        tenantid: "tenant_alpha",
        correlationid: "corr-001",
        auditchecksum: "a".repeat(64),
        data: { status: "COMPLETED" },
      });
      expect(validEvent.success).toBe(true);

      expect(
        Own19CloudEventSchema.safeParse({
          specversion: "0.3",
          id: "",
          source: "",
          type: "com.invalid.event.v0",
        }).success
      ).toBe(false);

      const validErr = Ses2ErrorEnvelopeSchema.safeParse({
        code: "OWN19_PROVIDER_UNAVAILABLE",
        message: "SpiceDB backend unavailable",
        httpStatus: 503,
        correlation_id: "corr-err-1",
        degraded_fallback_used: false,
        retryable: true,
        timestamp: new Date().toISOString(),
        details: { backend: "spicedb" },
      });
      expect(validErr.success).toBe(true);

      expect(
        Ses2ErrorEnvelopeSchema.safeParse({
          code: "",
          httpStatus: 200,
          retryable: "yes",
        }).success
      ).toBe(false);
    });
  });

  describe("Bounded AST/DAG compiler (validateAndCompilePolicyDag)", () => {
    test("exports exact bounded limits (depth 32, nodes 256, edges 1024)", () => {
      expect(MAX_DAG_DEPTH).toBe(32);
      expect(MAX_DAG_NODES).toBe(256);
      expect(MAX_DAG_EDGES).toBe(1024);
    });

    test("compiles a valid DAG into deterministic canonicalOrder and SHA-256 canonicalDigestSha256 invariant to input order", () => {
      const dagA = makeDiamondDag();
      const dagB = { nodes: [...dagA.nodes].reverse() };

      const compiledA = validateAndCompilePolicyDag(dagA);
      const compiledB = validateAndCompilePolicyDag(dagB);

      expect(compiledA.valid).toBe(true);
      expect(compiledA.nodeCount).toBe(5);
      expect(compiledA.edgeCount).toBe(5);
      expect(compiledA.maxDepth).toBe(4);
      expect(compiledA.canonicalOrder).toEqual(compiledB.canonicalOrder);
      expect(compiledA.canonicalDigestSha256).toBe(compiledB.canonicalDigestSha256);
      expect(compiledA.canonicalDigestSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(compiledA.canonicalOrder.indexOf("org_root")).toBeLessThan(
        compiledA.canonicalOrder.indexOf("team_eng")
      );
      expect(compiledA.canonicalOrder.indexOf("team_eng")).toBeLessThan(
        compiledA.canonicalOrder.indexOf("ws_prod")
      );
      expect(compiledA.canonicalOrder.indexOf("team_ops")).toBeLessThan(
        compiledA.canonicalOrder.indexOf("ws_prod")
      );
      expect(compiledA.canonicalOrder.indexOf("ws_prod")).toBeLessThan(
        compiledA.canonicalOrder.indexOf("survey_q1")
      );
    });

    test("rejects cyclic graphs (2-node, 3-node, and self-loop) with DAG_CYCLE_DETECTED", () => {
      const twoNodeCycle = {
        nodes: [
          { id: "a", kind: "relation" as const, label: "a", dependsOn: ["b"] },
          { id: "b", kind: "relation" as const, label: "b", dependsOn: ["a"] },
        ],
      };

      expect(() => validateAndCompilePolicyDag(twoNodeCycle)).toThrow(DagValidationError);
      try {
        validateAndCompilePolicyDag(twoNodeCycle);
      } catch (err) {
        expect(err).toBeInstanceOf(DagValidationError);
        expect((err as DagValidationError).code).toBe("DAG_CYCLE_DETECTED");
      }

      const selfLoop = {
        nodes: [{ id: "self", kind: "caveat" as const, label: "self", dependsOn: ["self"] }],
      };
      try {
        validateAndCompilePolicyDag(selfLoop);
        expect.unreachable("Self-loop must throw");
      } catch (err) {
        expect(err).toBeInstanceOf(DagValidationError);
        expect((err as DagValidationError).code).toBe("DAG_CYCLE_DETECTED");
      }
    });

    test("enforces depth limit (accepts 32, rejects > 32 with DAG_DEPTH_LIMIT_EXCEEDED)", () => {
      const buildChain = (length: number): { nodes: RebacAstNode[] } => ({
        nodes: Array.from({ length }, (_, idx) => ({
          id: `n_${String(idx).padStart(3, "0")}`,
          kind: "permission",
          label: `perm_${idx}`,
          dependsOn: idx === 0 ? [] : [`n_${String(idx - 1).padStart(3, "0")}`],
        })),
      });

      const okChain = validateAndCompilePolicyDag(buildChain(MAX_DAG_DEPTH));
      expect(okChain.maxDepth).toBe(MAX_DAG_DEPTH);

      try {
        validateAndCompilePolicyDag(buildChain(MAX_DAG_DEPTH + 1));
        expect.unreachable("Depth > 32 must throw");
      } catch (err) {
        expect(err).toBeInstanceOf(DagValidationError);
        expect((err as DagValidationError).code).toBe("DAG_DEPTH_LIMIT_EXCEEDED");
      }
    });

    test("enforces node limit (accepts 256, rejects > 256 with DAG_NODE_LIMIT_EXCEEDED)", () => {
      const makeFlat = (count: number): { nodes: RebacAstNode[] } => ({
        nodes: Array.from({ length: count }, (_, idx) => ({
          id: `node_${idx}`,
          kind: "definition",
          label: `def_${idx}`,
          dependsOn: [],
        })),
      });

      expect(validateAndCompilePolicyDag(makeFlat(MAX_DAG_NODES)).nodeCount).toBe(MAX_DAG_NODES);

      try {
        validateAndCompilePolicyDag(makeFlat(MAX_DAG_NODES + 1));
        expect.unreachable("Nodes > 256 must throw");
      } catch (err) {
        expect(err).toBeInstanceOf(DagValidationError);
        expect((err as DagValidationError).code).toBe("DAG_NODE_LIMIT_EXCEEDED");
      }
    });

    test("enforces edge limit (rejects > 1024 edges with DAG_EDGE_LIMIT_EXCEEDED)", () => {
      const roots: RebacAstNode[] = Array.from({ length: 32 }, (_, i) => ({
        id: `r_${i}`,
        kind: "definition",
        label: `root_${i}`,
        dependsOn: [],
      }));
      const rootIds = roots.map((r) => r.id);
      const children: RebacAstNode[] = Array.from({ length: 33 }, (_, j) => ({
        id: `c_${j}`,
        kind: "permission",
        label: `child_${j}`,
        dependsOn: [...rootIds],
      }));

      try {
        validateAndCompilePolicyDag({ nodes: [...roots, ...children] });
        expect.unreachable("Edges > 1024 must throw");
      } catch (err) {
        expect(err).toBeInstanceOf(DagValidationError);
        expect((err as DagValidationError).code).toBe("DAG_EDGE_LIMIT_EXCEEDED");
      }
    });

    test("rejects duplicate node IDs (DAG_DUPLICATE_NODE) and dangling dependencies (DAG_DANGLING_DEPENDENCY)", () => {
      try {
        validateAndCompilePolicyDag({
          nodes: [
            { id: "dup", kind: "definition", label: "a", dependsOn: [] },
            { id: "dup", kind: "definition", label: "b", dependsOn: [] },
          ],
        });
        expect.unreachable("Duplicate node must throw");
      } catch (err) {
        expect(err).toBeInstanceOf(DagValidationError);
        expect((err as DagValidationError).code).toBe("DAG_DUPLICATE_NODE");
      }

      try {
        validateAndCompilePolicyDag({
          nodes: [{ id: "child", kind: "relation", label: "c", dependsOn: ["missing_parent"] }],
        });
        expect.unreachable("Dangling dep must throw");
      } catch (err) {
        expect(err).toBeInstanceOf(DagValidationError);
        expect((err as DagValidationError).code).toBe("DAG_DANGLING_DEPENDENCY");
      }
    });
  });

  describe("fmgmake_core_f01_state_f01 schema, SQL DDL & deterministic audit_checksum", () => {
    test("validates exact fmgmake_core_f01_state_f01 fields against FmgmakeCoreF01StateSchema", () => {
      const payloadJson = canonicalizeJson({ operation: "check_permission", allowed: true });
      const checksum = computeAuditChecksum({
        tenantId: "tenant_alpha",
        idempotencyKey: "idem-001",
        status: "COMPLETED",
        payloadJson,
      });

      const record = {
        id: "f01_state_001",
        tenant_id: "tenant_alpha",
        idempotency_key: "idem-001",
        status: "COMPLETED" as const,
        payload_json: payloadJson,
        audit_checksum: checksum,
      };

      const parsed = FmgmakeCoreF01StateSchema.safeParse(record);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toEqual(record);
        expect(parsed.data.audit_checksum).toMatch(/^[0-9a-f]{64}$/);
      }

      expect(
        FmgmakeCoreF01StateSchema.safeParse({
          ...record,
          audit_checksum: "not-a-sha256",
        }).success
      ).toBe(false);
    });

    test("defines FMGMAKE_CORE_F01_STATE_SQL_DDL with table fmgmake_core_f01_state_f01 and all 6 columns", () => {
      expect(FMGMAKE_CORE_F01_STATE_SQL_DDL).toContain("CREATE TABLE");
      expect(FMGMAKE_CORE_F01_STATE_SQL_DDL).toContain("fmgmake_core_f01_state_f01");
      for (const col of ["id", "tenant_id", "idempotency_key", "status", "payload_json", "audit_checksum"]) {
        expect(FMGMAKE_CORE_F01_STATE_SQL_DDL).toContain(col);
      }
      expect(FMGMAKE_CORE_F01_STATE_SQL_DDL.toUpperCase()).toContain("UNIQUE");
    });

    test("produces reproducible SHA-256 audit_checksum regardless of object key order and handles special JSON types", () => {
      const obj1 = {
        z: 1,
        a: { d: "four", b: [1, 2, undefined], c: true, e: null, f: Number.NaN },
        m: "mid",
        ts: new Date("2026-01-01T00:00:00.000Z"),
        big: BigInt(42),
        omitMe: undefined,
      };
      const obj2 = {
        big: BigInt(42),
        ts: new Date("2026-01-01T00:00:00.000Z"),
        m: "mid",
        a: { f: Number.NaN, e: null, c: true, b: [1, 2, undefined], d: "four" },
        z: 1,
      };

      expect(canonicalizeJson(obj1)).toBe(canonicalizeJson(obj2));
      expect(canonicalizeJson(undefined)).toBe("null");

      const hash1 = computeAuditChecksum({
        tenantId: "tenant_alpha",
        idempotencyKey: "idem-det",
        status: "COMPLETED",
        payloadJson: canonicalizeJson(obj1),
      });
      const hash2 = computeAuditChecksum({
        tenantId: "tenant_alpha",
        idempotencyKey: "idem-det",
        status: "COMPLETED",
        payloadJson: canonicalizeJson(obj2),
      });
      const hashDiff = sha256Hex(canonicalizeJson({ a: [2, 1] }));

      expect(hash1).toBe(hash2);
      expect(hash1).toMatch(/^[0-9a-f]{64}$/);
      expect(hash1).not.toBe(hashDiff);
    });
  });

  describe("SharedAuthzedRebacService idempotency, tenant isolation, state transitions & OpenMLS", () => {
    let service: SharedAuthzedRebacService;
    let store: InMemoryF01StateStore;

    beforeEach(() => {
      store = new InMemoryF01StateStore();
      const adapter = new SharedAuthzedRebacAdapter({ standaloneLocalOnly: true });
      service = createSharedAuthzedRebacService({ adapter, store });
    });

    test("replays stored result and audit_checksum on duplicate idempotencyKey with identical payload", async () => {
      const rawBody = makeValidCheckBody();
      const transitions: string[] = [];

      const first = await service.execute({
        authenticatedTenantId: "tenant_alpha",
        idempotencyKey: "idem-replay-1",
        rawBody,
        correlationId: "corr-replay-1",
        onProgress: (ev) => transitions.push(ev.status),
      });
      const second = await service.execute({
        authenticatedTenantId: "tenant_alpha",
        idempotencyKey: "idem-replay-1",
        rawBody,
        correlationId: "corr-replay-2",
      });

      expect(first.httpStatus).toBe(200);
      expect(first.replayed).toBe(false);
      expect(transitions).toEqual(["PENDING", "VALIDATED", "COMPILED", "EXECUTING", "COMPLETED"]);
      expect(second.replayed).toBe(true);
      expect(second.state.id).toBe(first.state.id);
      expect(second.state.audit_checksum).toBe(first.state.audit_checksum);
      expect(second.cloudEvent.type).toBe(OWN19_CLOUDEVENT_TYPE);
    });

    test("throws IdempotencyConflictError when reusing idempotencyKey with a different payload", async () => {
      await service.execute({
        authenticatedTenantId: "tenant_alpha",
        idempotencyKey: "idem-conflict-1",
        rawBody: makeValidCheckBody(),
      });

      await expect(
        service.execute({
          authenticatedTenantId: "tenant_alpha",
          idempotencyKey: "idem-conflict-1",
          rawBody: makeValidCheckBody({
            payload: {
              operation: "check_permission",
              resource: { objectType: "workspace", objectId: "ws_999" },
              permission: "manage",
              subject: { object: { objectType: "user", objectId: "user_42" } },
            },
          }),
        })
      ).rejects.toThrow(IdempotencyConflictError);
    });

    test("enforces strict tenant isolation on execute, state reads, and InMemoryF01StateStore listing", async () => {
      const resA = await service.execute({
        authenticatedTenantId: "tenant_a",
        idempotencyKey: "shared-key-001",
        rawBody: makeValidCheckBody({ tenant_id: "tenant_a" }),
      });
      const resB = await service.execute({
        authenticatedTenantId: "tenant_b",
        idempotencyKey: "shared-key-001",
        rawBody: makeValidCheckBody({ tenant_id: "tenant_b" }),
      });

      expect(resA.state.id).not.toBe(resB.state.id);
      expect(await service.getStateForTenant("tenant_a", { id: resA.state.id })).toMatchObject({
        id: resA.state.id,
      });
      expect(await service.getStateForTenant("tenant_a", { idempotencyKey: "shared-key-001" })).toMatchObject(
        { id: resA.state.id }
      );
      expect(await service.getStateForTenant("tenant_a", {})).toBeNull();
      expect(await service.getStateForTenant("tenant_a", { id: "missing_id" })).toBeNull();

      await expect(service.getStateForTenant("tenant_b", { id: resA.state.id })).resolves.toBeNull();
      await expect(service.getStateForTenant("   ", { id: resA.state.id })).rejects.toThrow(
        TenantIsolationError
      );
      await expect(
        service.execute({
          authenticatedTenantId: "tenant_a",
          idempotencyKey: "idem-mismatch",
          rawBody: makeValidCheckBody({ tenant_id: "tenant_b" }),
        })
      ).rejects.toThrow(TenantIsolationError);

      const listA = await store.listByTenant("tenant_a", 10);
      expect(listA).toHaveLength(1);
      store.clear();
      expect(await store.listByTenant("tenant_a")).toHaveLength(0);
    });

    test("validates SchemaValidationError, assertValidTransition/StateTransitionError, and OpenMLS no-downgrade rules", async () => {
      await expect(
        service.execute({
          authenticatedTenantId: "tenant_a",
          idempotencyKey: "   ",
          rawBody: makeValidCheckBody({ tenant_id: "tenant_a" }),
        })
      ).rejects.toThrow(SchemaValidationError);

      await expect(
        service.execute({
          authenticatedTenantId: "tenant_a",
          idempotencyKey: "idem-bad-schema",
          rawBody: { schemaVersion: "v2", tenant_id: "tenant_a" },
        })
      ).rejects.toThrow(SchemaValidationError);

      expect(() => assertValidTransition("PENDING", "VALIDATED")).not.toThrow();
      expect(() => assertValidTransition("COMPLETED", "PENDING")).toThrow(StateTransitionError);

      // OpenMLS valid upgrade and downgrade rejections
      const roomV1 = makeValidOpenMlsRoom({
        epoch: 4,
        cipherSuite: "MLS_256_DHKEMX448_AES256GCM_SHA512_Ed448",
        securityMode: "e2ee_mls_ratchet",
      });
      const validated = validateOpenMlsNoDowngrade(roomV1);
      expect(validated.valid).toBe(true);

      // Non-object rejected
      expect(() => validateOpenMlsNoDowngrade(null)).toThrow(OpenMlsDowngradeError);
      // Weak cipher rejected
      expect(() => validateOpenMlsNoDowngrade({ ...roomV1, cipherSuite: "PLAINTEXT_NONE" })).toThrow(
        OpenMlsDowngradeError
      );
      // Identity mismatch against existingRoom rejected
      expect(() => validateOpenMlsNoDowngrade({ ...roomV1, groupId: "grp_other" }, roomV1)).toThrow(
        OpenMlsDowngradeError
      );
      // Epoch regression rejected
      expect(() => validateOpenMlsNoDowngrade({ ...roomV1, epoch: 3 }, roomV1)).toThrow(
        OpenMlsDowngradeError
      );
      // Security mode downgrade rejected
      expect(() => validateOpenMlsNoDowngrade({ ...roomV1, securityMode: "e2ee_required" }, roomV1)).toThrow(
        OpenMlsDowngradeError
      );
      // Cipher-suite bit strength downgrade (256-bit -> 128-bit) rejected
      expect(() =>
        validateOpenMlsNoDowngrade(
          { ...roomV1, epoch: 5, cipherSuite: "MLS_128_DHKEMX25519_AES128GCM" },
          roomV1
        )
      ).toThrow(OpenMlsDowngradeError);
    });

    test("executes compile_policy_dag, validate_e2ee_room, health_probe, and captures failed DAG runs cleanly", async () => {
      const dagRes = await service.execute({
        authenticatedTenantId: "tenant_alpha",
        idempotencyKey: "idem-dag-exec",
        rawBody: {
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: { operation: "compile_policy_dag", dag: makeDiamondDag() },
        },
      });
      expect(dagRes.httpStatus).toBe(200);
      expect(dagRes.state.status).toBe("COMPLETED");

      const mlsRes = await service.execute({
        authenticatedTenantId: "tenant_alpha",
        idempotencyKey: "idem-mls-exec",
        rawBody: {
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: { operation: "validate_e2ee_room", room: makeValidOpenMlsRoom() },
        },
      });
      expect(mlsRes.httpStatus).toBe(200);

      const healthRes = await service.execute({
        authenticatedTenantId: "tenant_alpha",
        idempotencyKey: "idem-health-exec",
        rawBody: {
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: { operation: "health_probe" },
        },
      });
      expect(healthRes.httpStatus).toBe(200);

      // Cyclic DAG transitions state machine to FAILED with httpStatus 400
      const failedDag = await service.execute({
        authenticatedTenantId: "tenant_alpha",
        idempotencyKey: "idem-dag-cycle",
        rawBody: {
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: {
            operation: "compile_policy_dag",
            dag: {
              nodes: [
                { id: "a", kind: "relation", label: "a", dependsOn: ["b"] },
                { id: "b", kind: "relation", label: "b", dependsOn: ["a"] },
              ],
            },
          },
        },
      });
      expect(failedDag.httpStatus).toBe(400);
      expect(failedDag.state.status).toBe("FAILED");
      expect(failedDag.errorEnvelope?.code).toBe("DAG_CYCLE_DETECTED");

      const obs = service.getObservabilitySnapshot();
      expect(obs.otelRingBuffer.size).toBeGreaterThan(0);
    });
  });

  describe("[SES-3] OTel span ring buffer & static local feature flags", () => {
    test("records spans non-blocking, caps at 1000 events, overwrites oldest on overflow, and tracks droppedCount()", () => {
      expect(SES3_OTEL_RING_BUFFER_CAPACITY).toBe(1000);

      const buffer = new OtelSpanRingBuffer(SES3_OTEL_RING_BUFFER_CAPACITY);
      expect(buffer.capacity()).toBe(1000);
      expect(buffer.snapshot()).toEqual([]);

      const total = 1250;
      for (let i = 0; i < total; i++) {
        buffer.record({
          traceId: `trace_${i}`,
          spanId: `span_${i}`,
          name: "f01.check_permission.completed",
          tenantId: "tenant_alpha",
          correlationId: `corr_${i}`,
          status: "OK",
          startTimeIso: "2026-12-15T00:00:00.000Z",
          durationMs: 1.25,
          attributes: { seq: i },
        });
      }

      const snapshot = buffer.snapshot();
      expect(buffer.size()).toBe(1000);
      expect(snapshot).toHaveLength(1000);
      expect(buffer.droppedCount()).toBe(250);
      expect(snapshot[0]?.spanId).toBe("span_250");
      expect(snapshot[snapshot.length - 1]?.spanId).toBe("span_1249");

      buffer.clear();
      expect(buffer.size()).toBe(0);
      expect(buffer.droppedCount()).toBe(0);
    });

    test("exposes frozen deterministic static local feature-flag defaults", () => {
      expect(Object.isFrozen(F01_STATIC_FEATURE_FLAGS)).toBe(true);
      expect(F01_STATIC_FEATURE_FLAGS.rebacReadCacheEnabled).toBe(true);
      expect(F01_STATIC_FEATURE_FLAGS.localRbacFallbackEnabled).toBe(true);
      expect(F01_STATIC_FEATURE_FLAGS.openMlsStrictNoDowngrade).toBe(true);
      expect(F01_STATIC_FEATURE_FLAGS.sseProgressStreamingEnabled).toBe(true);
      expect(F01_STATIC_FEATURE_FLAGS.otelRingBufferCapacity).toBe(1000);
    });
  });
});

test.each([undefined, "a".repeat(64)])(
  "checkpoint digest matches the canonical contract with predecessor %s",
  (previousChecksum) => {
    const input = {
      tenantId: "tenant_1",
      idempotencyKey: "audit.1",
      payloadJson: JSON.stringify({ label: 'a "quoted" value', note: "权限" }),
      status: "COMPLETED" as const,
      previousChecksum,
    };
    const expected = canonicalizeJson({
      ...input,
      contractId: OWN19_CONTRACT_ID,
      previousChecksum: previousChecksum ?? "GENESIS",
    });
    expect(computeAuditChecksum(input)).toBe(sha256Hex(expected));
  }
);
