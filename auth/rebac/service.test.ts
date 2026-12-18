import { describe, expect, test } from "vitest";
import {
  R22_F09_CLOUD_EVENT_TYPE,
  R22_F09_CONTRACT_TIER,
  R22_F09_FEATURE_ID,
  R22_F09_STORAGE_MODEL,
  RebacDomainError,
  computeZedToken,
  createAuthzedRebacService,
  fnv1a32Hex,
  formatZanzibarTuple,
} from "./index";
import type { ActorContext } from "./index";

const TENANT_A_ACTOR: ActorContext = {
  actorId: "actor-alpha",
  tenantId: "tenant-alpha",
  roles: ["rebac_admin"],
};

const TENANT_B_ACTOR: ActorContext = {
  actorId: "actor-beta",
  tenantId: "tenant-beta",
  roles: ["rebac_admin"],
};

describe("AuthzedRebacService (R22-F09)", () => {
  test("writes Zanzibar-style tuples and advances deterministic FNV-1a ZedToken", () => {
    const service = createAuthzedRebacService();
    const expectedZanzibar = formatZanzibarTuple("document", "doc-101", "editor", "user", "alice");

    const written = service.writeTuple({
      tenantId: "tenant-alpha",
      objectType: "document",
      objectId: "doc-101",
      relation: "editor",
      subjectType: "user",
      subjectId: "alice",
      actor: TENANT_A_ACTOR,
    });

    expect(written.tuple.zanzibarString).toBe("document:doc-101#editor@user:alice");
    expect(written.tuple.zanzibarString).toBe(expectedZanzibar);
    expect(written.zedToken).toBe(computeZedToken("tenant-alpha", 1, 1, expectedZanzibar));
    expect(fnv1a32Hex("zanzibar")).toHaveLength(8);
    expect(written.event.type).toBe(R22_F09_CLOUD_EVENT_TYPE);
  });

  test("evaluates permissions across relation hierarchy and supports tuple deletion", () => {
    const service = createAuthzedRebacService();
    const written = service.writeTuple({
      tenantId: "tenant-alpha",
      objectType: "workspace",
      objectId: "ws-1",
      relation: "editor",
      subjectType: "user",
      subjectId: "bob",
      actor: TENANT_A_ACTOR,
    });

    const readCheck = service.checkPermission({
      tenantId: "tenant-alpha",
      objectType: "workspace",
      objectId: "ws-1",
      permission: "viewer",
      subjectType: "user",
      subjectId: "bob",
      actor: TENANT_A_ACTOR,
    });
    const adminCheck = service.checkPermission({
      tenantId: "tenant-alpha",
      objectType: "workspace",
      objectId: "ws-1",
      permission: "admin",
      subjectType: "user",
      subjectId: "bob",
      actor: TENANT_A_ACTOR,
    });

    expect(readCheck.allowed).toBe(true);
    expect(readCheck.permissionCategory).toBe("read");
    expect(adminCheck.allowed).toBe(false);
    expect(adminCheck.permissionCategory).toBe("mutate");

    const deleted = service.deleteTuple(written.tuple.tupleId, TENANT_A_ACTOR);
    expect(deleted.deletedTupleId).toBe(written.tuple.tupleId);

    const postDeleteCheck = service.checkPermission({
      tenantId: "tenant-alpha",
      objectType: "workspace",
      objectId: "ws-1",
      permission: "viewer",
      subjectType: "user",
      subjectId: "bob",
      actor: TENANT_A_ACTOR,
    });
    expect(postDeleteCheck.allowed).toBe(false);
  });

  test("enforces cross-tenant isolation and records fmgmake_reliability_incidents_f09 incident", () => {
    const service = createAuthzedRebacService();

    let caughtError: unknown = null;
    try {
      service.writeTuple({
        tenantId: "tenant-alpha",
        objectType: "secret",
        objectId: "sec-9",
        relation: "owner",
        subjectType: "user",
        subjectId: "mallory",
        actor: TENANT_B_ACTOR,
      });
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(RebacDomainError);
    if (caughtError instanceof RebacDomainError) {
      expect(caughtError.status).toBe(403);
      expect(caughtError.code).toBe("CROSS_TENANT_FORBIDDEN");
      expect(caughtError.incidentId).toBeDefined();
    }

    const incidents = service.getAllIncidents();
    expect(incidents).toHaveLength(1);
    expect(incidents[0]?.storageModel).toBe(R22_F09_STORAGE_MODEL);
    expect(incidents[0]?.featureId).toBe(R22_F09_FEATURE_ID);
    expect(incidents[0]?.contractTier).toBe(R22_F09_CONTRACT_TIER);
    expect(incidents[0]?.category).toBe("cross_tenant_idor");
  });

  test("blocks cross-tenant tuple deletion with 403 and preserves tuple", () => {
    const service = createAuthzedRebacService();
    const written = service.writeTuple({
      tenantId: "tenant-alpha",
      objectType: "project",
      objectId: "prj-7",
      relation: "viewer",
      subjectType: "user",
      subjectId: "carol",
      actor: TENANT_A_ACTOR,
    });

    expect(() => service.deleteTuple(written.tuple.tupleId, TENANT_B_ACTOR)).toThrow(RebacDomainError);

    const telemetry = service.getTelemetry("tenant-alpha", TENANT_A_ACTOR);
    expect(telemetry.tuples).toHaveLength(1);
    expect(telemetry.incidents).toHaveLength(1);
    expect(telemetry.incidents[0]?.category).toBe("cross_tenant_idor");
  });

  test("SES-2 degraded mode fails closed on mutating permissions while allowing verified read-only cache hits", () => {
    const service = createAuthzedRebacService();
    service.writeTuple({
      tenantId: "tenant-alpha",
      objectType: "ledger",
      objectId: "ldg-42",
      relation: "editor",
      subjectType: "user",
      subjectId: "dave",
      actor: TENANT_A_ACTOR,
    });

    const warmRead = service.checkPermission({
      tenantId: "tenant-alpha",
      objectType: "ledger",
      objectId: "ldg-42",
      permission: "viewer",
      subjectType: "user",
      subjectId: "dave",
      actor: TENANT_A_ACTOR,
    });
    expect(warmRead.allowed).toBe(true);

    service.setDegradedMode(true, "spicedb-quorum-degraded", TENANT_A_ACTOR);

    const degradedRead = service.checkPermission({
      tenantId: "tenant-alpha",
      objectType: "ledger",
      objectId: "ldg-42",
      permission: "viewer",
      subjectType: "user",
      subjectId: "dave",
      actor: TENANT_A_ACTOR,
    });
    expect(degradedRead.allowed).toBe(true);
    expect(degradedRead.degradedMode).toBe(true);
    expect(degradedRead.cacheHit).toBe(true);

    const degradedMutate = service.checkPermission({
      tenantId: "tenant-alpha",
      objectType: "ledger",
      objectId: "ldg-42",
      permission: "editor",
      subjectType: "user",
      subjectId: "dave",
      actor: TENANT_A_ACTOR,
    });
    expect(degradedMutate.allowed).toBe(false);
    expect(degradedMutate.degradedMode).toBe(true);
    expect(degradedMutate.reason).toBe("degraded_mode_fail_closed_mutation");
    expect(degradedMutate.incidentId).toBeDefined();
  });

  test("SES-2 degraded mode blocks tuple writes and denies uncached reads", () => {
    const service = createAuthzedRebacService();
    service.setDegradedMode(true, "upstream-timeout", TENANT_A_ACTOR);

    expect(() =>
      service.writeTuple({
        tenantId: "tenant-alpha",
        objectType: "doc",
        objectId: "doc-99",
        relation: "viewer",
        subjectType: "user",
        subjectId: "erin",
        actor: TENANT_A_ACTOR,
      })
    ).toThrow(RebacDomainError);

    const uncachedRead = service.checkPermission({
      tenantId: "tenant-alpha",
      objectType: "doc",
      objectId: "doc-99",
      permission: "viewer",
      subjectType: "user",
      subjectId: "erin",
      actor: TENANT_A_ACTOR,
    });
    expect(uncachedRead.allowed).toBe(false);
    expect(uncachedRead.cacheHit).toBe(false);
    expect(uncachedRead.reason).toBe("degraded_mode_read_cache_miss");
  });
});
