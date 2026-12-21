import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { getAuthzedClient, getRevisionedClient } from "@/lib/authzed/client";
import { createValidOpenMlsRoomRequest } from "../../../../core/shared/contracts/fixtures";
import { SharedAuthzedRebacAdapter } from "../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";
import {
  IdempotencyConflictError,
  SharedAuthzedRebacService,
} from "../../../../core/shared/shared_authzed_spicedb_rebac_service_service";
import { checkpointStore } from "./store";

const tenantId = randomUUID();
const otherTenant = randomUUID();
const resource = { objectType: "organization", objectId: tenantId };
const subject = { objectType: "user", objectId: randomUUID() };
const change = { resource, relation: "owner", subject };
const check = { resource, permission: "manage", subject };
const adapter = () => new SharedAuthzedRebacAdapter({ authzedClient: getRevisionedClient() });
const service = () => new SharedAuthzedRebacService({ adapter: adapter(), store: checkpointStore });
const request = (idempotencyKey: string, payload: unknown) => ({
  authenticatedTenantId: tenantId,
  idempotencyKey,
  rawBody: { schemaVersion: "v1", tenant_id: tenantId, payload },
});

describe("OWN-19 across service instances", () => {
  beforeAll(async () => {
    await prisma.organization.createMany({
      data: [tenantId, otherTenant].map((id) => ({ id, name: "ReBAC fixture" })),
    });
  });
  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: { in: [tenantId, otherTenant] } } });
  });
  test("carries real ZedTokens without granting rights to another tenant or the application", async () => {
    const writer = adapter();
    const { zedToken } = await writer.writeRelationships({
      tenantId,
      updates: [{ operation: "touch", relationship: change }],
      correlationId: "grant",
    });
    try {
      expect(zedToken).not.toMatch(/^zt_/);
      for (const consistency of ["at_least_as_fresh", "at_exact_snapshot"] as const) {
        const decision = await adapter().checkPermission({
          tenantId,
          check: { ...check, consistency, zedToken },
          correlationId: "read",
        });
        expect(decision).toMatchObject({ allowed: true, degradedFallbackUsed: false });
      }
      const foreign = await adapter().checkPermission({
        tenantId: otherTenant,
        check,
        correlationId: "foreign",
      });
      expect(foreign).toMatchObject({ allowed: false, degradedFallbackUsed: false });
      expect(await getAuthzedClient().checkPermission(check)).toEqual({ allowed: false });
    } finally {
      await writer.writeRelationships({
        tenantId,
        updates: [{ operation: "delete", relationship: change }],
        correlationId: "revoke",
      });
    }
    expect(
      await adapter().checkPermission({
        tenantId,
        check: { ...check, consistency: "fully_consistent" },
        correlationId: "after",
      })
    ).toMatchObject({ allowed: false, degradedFallbackUsed: false });
  });
  test("reserves a key before a side effect, replays after restart, and detects corruption", async () => {
    const data = request("one", {
      operation: "compile_policy_dag",
      dag: { nodes: [{ id: "n", kind: "check", label: "test", dependsOn: [] }] },
    });
    const attempts = await Promise.allSettled([service().execute(data), service().execute(data)]);
    const completed = attempts.filter((attempt) => attempt.status === "fulfilled" && !attempt.value.replayed);
    expect(completed).toHaveLength(1);
    const replay = await service().execute(data);
    expect(replay).toMatchObject({ httpStatus: 200, replayed: true });
    const id = replay.state.id;
    expect(await service().getStateForTenant(otherTenant, { id })).toBeNull();
    await prisma.rebacCheckpoint.update({
      where: { id },
      data: { payloadJson: replay.state.payload_json + " " },
    });
    await expect(service().execute(data)).rejects.toThrow(IdempotencyConflictError);
    await expect(service().getStateForTenant(tenantId, { id })).rejects.toThrow(IdempotencyConflictError);
  });
  test("remembers the room epoch after a restart", async () => {
    const { payload } = createValidOpenMlsRoomRequest({ tenantId });
    const room = { ...payload.room, tenantId, epoch: 6 };
    const result = await service().execute(request("new", { ...payload, room }));
    expect(result.httpStatus).toBe(200);
    const rollback = await service().execute(request("old", { ...payload, room: { ...room, epoch: 5 } }));
    expect(rollback.state.status).toBe("FAILED");
  });

  test("arbitrates batch conflicts per row and preserves the checksum winner and tenant boundary", async () => {
    const make = (key: string, tenant = tenantId) => ({
      id: randomUUID(),
      tenant_id: tenant,
      idempotency_key: key,
      status: "PENDING" as const,
      audit_checksum: "a".repeat(64),
      payload_json: JSON.stringify({ label: "tenant's record 👋", key }),
    });
    const winner = make("user's key");
    const other = make("second");
    const foreign = make(winner.idempotency_key, otherTenant);
    await checkpointStore.upsert(winner);
    const reserved = await Promise.allSettled([
      checkpointStore.upsert(make(winner.idempotency_key)),
      checkpointStore.upsert(other),
      checkpointStore.upsert(foreign),
    ]);
    expect(reserved).toEqual([
      { status: "rejected", reason: expect.any(IdempotencyConflictError) },
      { status: "fulfilled", value: other },
      { status: "fulfilled", value: foreign },
    ]);
    const next = { ...other, status: "VALIDATED" as const, audit_checksum: "b".repeat(64) };
    const changed = await Promise.allSettled([
      checkpointStore.upsert({ ...winner, status: "FAILED" }, "c".repeat(64)),
      checkpointStore.upsert(next, other.audit_checksum),
      checkpointStore.upsert({ ...foreign, tenant_id: tenantId, status: "FAILED" }, foreign.audit_checksum),
    ]);
    expect(changed).toEqual([
      { status: "rejected", reason: expect.any(IdempotencyConflictError) },
      { status: "fulfilled", value: next },
      { status: "rejected", reason: expect.any(IdempotencyConflictError) },
    ]);
    for (const record of [winner, next, foreign]) {
      expect(
        await checkpointStore.getByTenantAndIdempotencyKey(record.tenant_id, record.idempotency_key)
      ).toEqual(record);
    }
  });
});
