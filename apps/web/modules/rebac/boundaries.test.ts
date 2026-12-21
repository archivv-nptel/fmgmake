import { beforeEach, expect, test, vi } from "vitest";
import { createValidOpenMlsRoomRequest } from "../../../../core/shared/contracts/fixtures";
import {
  SharedAuthzedRebacAdapter,
  StandaloneLocalRbacEvaluator,
} from "../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";
import {
  IdempotencyConflictError,
  SchemaValidationError,
  SharedAuthzedRebacService,
} from "../../../../core/shared/shared_authzed_spicedb_rebac_service_service";
import { localGraph } from "./local-graph";
import { checkpointStore } from "./store";

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  rebacGraph: { createMany: vi.fn(), update: vi.fn(), findUnique: vi.fn() },
  rebacRoom: { createMany: vi.fn(), update: vi.fn() },
  rebacCheckpoint: { createMany: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
}));
vi.mock("@formbricks/database", () => ({
  prisma: { ...db, $transaction: (run: (tx: typeof db) => Promise<unknown>) => run(db) },
}));

const tenantId = "acme";
const resource = { objectType: "organization", objectId: "org" };
const subject = { objectType: "user", objectId: "member" };
const check = { resource, subject, permission: "read" };
const grant = { operation: "touch" as const, relationship: { resource, relation: "member", subject } };
beforeEach(() => vi.resetAllMocks());

test("opaque subject and resource ids cannot turn into relationship delimiters", () => {
  const graph = new StandaloneLocalRbacEvaluator();
  graph.grantRole(tenantId, "organization", "org#owner@user:one", "owner", "user", "two");
  expect(
    graph.checkPermission(tenantId, { ...check, subject: { ...subject, objectId: "one#owner@user:two" } })
  ).toBe(false);
  graph.grantRole(tenantId, "organization", "org#sub@unit", "member", "user", "member");
  graph.grantRole(tenantId, "team", "team", "organization", "organization", "org#sub@unit");
  graph.grantRole(tenantId, "team", "team", "admin", "user", "member");
  expect(
    graph.checkPermission(tenantId, {
      resource: { objectType: "team", objectId: "team" },
      permission: "member",
      subject,
    })
  ).toBe(true);
});

test("losing the parent relationship removes product, admin and dashboard membership", () => {
  const graph = new StandaloneLocalRbacEvaluator();
  const team = { objectType: "team", objectId: "team" };
  graph.grantRole(tenantId, "organization", "org", "member", "user", "member");
  graph.grantRole(tenantId, "team", "team", "organization", "organization", "org");
  graph.grantRole(tenantId, "team", "team", "admin", "user", "member");
  const access = () =>
    ["member", "dashboard_member", "manage"].map((permission) =>
      graph.checkPermission(tenantId, { resource: team, subject, permission })
    );
  expect(access()).toEqual([true, true, true]);
  graph.revokeRole(tenantId, "team", "team", "organization", "organization", "org");
  expect(access()).toEqual([false, false, false]);
});

test("a team reference without the member userset cannot authorize workspace writes", () => {
  const graph = new StandaloneLocalRbacEvaluator();
  graph.grantRole(tenantId, "organization", "org", "member", "user", "member");
  graph.grantRole(tenantId, "team", "team", "organization", "organization", "org");
  graph.grantRole(tenantId, "team", "team", "admin", "user", "member");
  const write = () =>
    graph.checkPermission(tenantId, {
      resource: { objectType: "workspace", objectId: "ws" },
      subject,
      permission: "write",
    });
  graph.grantRole(tenantId, "workspace", "ws", "writer_team", "team", "team");
  expect(write()).toBe(false);
  graph.grantRole(tenantId, "workspace", "ws", "writer_team", "team", "team", "member");
  expect(write()).toBe(true);
});

test("an in-flight decision spanning a Watch change cannot populate the next generation", async () => {
  let generation: number | null = 1;
  const remote = vi
    .fn()
    .mockImplementationOnce(async () => {
      generation = 2;
      return { allowed: true, zedToken: "prior" };
    })
    .mockResolvedValue({ allowed: false, zedToken: "revoked" });
  const adapter = new SharedAuthzedRebacAdapter({
    authzedClient: {
      checkPermission: remote,
      writeRelationships: vi.fn(),
      cacheGeneration: () => generation,
    },
  });
  const read = () =>
    adapter.checkPermission({
      tenantId,
      correlationId: "test",
      check: { ...check, consistency: "minimize_latency" },
    });
  expect(await read()).toMatchObject({ cached: false, zedToken: "prior" });
  expect(await read()).toMatchObject({ allowed: false, cached: false, zedToken: "revoked" });
  expect(await read()).toMatchObject({ allowed: false, cached: true });
  generation = null;
  expect(await read()).toMatchObject({ cached: false });
  expect(await read()).toMatchObject({ cached: false });
  expect(remote).toHaveBeenCalledTimes(4);
});

test("resolves local permissions only from the tenant row and refuses mismatched revisions", async () => {
  const graph = db.rebacGraph;
  const adapter = new SharedAuthzedRebacAdapter({ standaloneLocalOnly: true, localGraph });
  const read = (zedToken?: string) =>
    adapter.checkPermission({ tenantId, check: { ...check, zedToken }, correlationId: "read" });
  graph.findUnique.mockResolvedValueOnce(null);
  expect(await read()).toMatchObject({ allowed: false, zedToken: "local_0" });
  db.$queryRaw.mockResolvedValue([{ tuples: [] }]);
  graph.update.mockResolvedValue({ revision: 3 });
  expect(await adapter.writeRelationships({ tenantId, correlationId: "write", updates: [grant] })).toEqual({
    writtenCount: 1,
    zedToken: "local_3",
    degradedFallbackUsed: false,
  });
  const { where, data } = graph.update.mock.calls[0][0];
  expect(where).toEqual({ tenantId });
  expect(data.revision).toEqual({ increment: 1 });
  graph.findUnique.mockResolvedValue({ revision: 3, tuples: data.tuples });
  expect(await read("local_2")).toMatchObject({ allowed: false });
  expect(await read("local_3")).toMatchObject({ allowed: true, cached: false });
  expect(graph.findUnique).toHaveBeenLastCalledWith({ where: { tenantId } });
});

test("refuses to grow a full graph without committing an oversize write", async () => {
  const graph = new StandaloneLocalRbacEvaluator();
  for (let i = 0; i < 4096; i++) graph.grantRole(tenantId, "organization", "org", "member", "user", "u" + i);
  db.$queryRaw.mockResolvedValue([{ tuples: graph.listTuples(tenantId) }]);
  await expect(localGraph.write(tenantId, [grant])).rejects.toThrow("capacity exceeded");
  expect(db.rebacGraph.update).not.toHaveBeenCalled();
});

test("losing a reservation or a checksum race is a conflict, never an upsert of the winning record", async () => {
  const record = {
    id: "receipt",
    tenant_id: tenantId,
    idempotency_key: "key",
    status: "PENDING" as const,
    payload_json: "{}",
    audit_checksum: "a".repeat(64),
  };
  const repo = db.rebacCheckpoint;
  repo.createMany.mockResolvedValue({ count: 0 });
  await expect(checkpointStore.upsert(record)).rejects.toThrow(IdempotencyConflictError);
  expect(repo.updateMany).not.toHaveBeenCalled();
  repo.updateMany.mockResolvedValue({ count: 0 });
  const previous = "b".repeat(64);
  await expect(checkpointStore.upsert(record, previous)).rejects.toThrow(IdempotencyConflictError);
  expect(repo.updateMany.mock.calls[0][0].where).toEqual({
    id: record.id,
    tenantId,
    idempotencyKey: "key",
    auditChecksum: previous,
  });
  const row = repo.createMany.mock.calls[0][0].data[0];
  repo.findUnique.mockResolvedValueOnce(null).mockResolvedValue(row);
  expect(await checkpointStore.getById("receipt", "foreign")).toBeNull();
  expect(repo.findUnique).toHaveBeenCalledWith({ where: { id: "receipt", tenantId: "foreign" } });
  expect(await checkpointStore.getByTenantAndIdempotencyKey(tenantId, "key")).toEqual(record);
  expect(repo.findUnique).toHaveBeenLastCalledWith({
    where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: "key" } },
  });
  repo.findMany.mockResolvedValue([row]);
  expect(await checkpointStore.listByTenant(tenantId)).toEqual([record]);
  expect(repo.findMany).toHaveBeenCalledWith({ where: { tenantId }, orderBy: { id: "asc" }, take: 100 });
  repo.findUnique.mockResolvedValue({ ...row, auditChecksum: "truncated" });
  await expect(checkpointStore.getById("receipt", tenantId)).rejects.toThrow();
});

test("checks the current room under its row lock and never writes a stale epoch", async () => {
  const {
    payload: { room },
  } = createValidOpenMlsRoomRequest({ tenantId });
  db.$queryRaw.mockResolvedValue([{ metadata: JSON.stringify({ ...room, epoch: 9 }) }]);
  await expect(checkpointStore.advanceRoom?.({ ...room, epoch: 8 })).rejects.toThrow();
  expect(db.rebacRoom.update).not.toHaveBeenCalled();
  const next = { ...room, epoch: 10 };
  await checkpointStore.advanceRoom?.(next);
  expect(db.rebacRoom.update).toHaveBeenCalledWith({
    where: { tenantId_roomId: { tenantId, roomId: room.roomId } },
    data: { metadata: JSON.stringify(next) },
  });
});

test("only an assignment to an accessible workspace or directory administration grants directory access", () => {
  const graph = new StandaloneLocalRbacEvaluator();
  const directory = { objectType: "feedback_directory", objectId: "dir" };
  const assignment = { objectType: "feedback_directory_assignment", objectId: "a" };
  const decide = (permission: string, actor = subject, target = directory) =>
    graph.checkPermission(tenantId, { resource: target, permission, subject: actor });
  const key = { objectType: "api_key", objectId: "key" };
  const mcp = { objectType: "mcp_grant", objectId: "agent" };
  graph.grantRole(tenantId, "feedback_directory", "dir", "organization", "organization", "org");
  graph.grantRole(tenantId, "feedback_directory", "dir", "assignment", "feedback_directory_assignment", "a");
  graph.grantRole(tenantId, "feedback_directory_assignment", "a", "directory", "feedback_directory", "dir");
  graph.grantRole(tenantId, "feedback_directory_assignment", "a", "workspace", "workspace", "ws");
  graph.grantRole(tenantId, "organization", "org", "member", "user", "member");
  graph.grantRole(tenantId, "workspace", "ws", "writer", "api_key", "key");
  graph.grantRole(tenantId, "workspace", "ws", "mcp_grant", "mcp_grant", "agent");
  expect(decide("read")).toBe(false);
  expect(decide("read", key)).toBe(true);
  expect(decide("write", key)).toBe(true);
  expect(decide("manage", key)).toBe(false);
  expect(decide("dashboard_read", key, assignment)).toBe(true);
  expect(decide("mcp_reach", mcp)).toBe(true);
  graph.revokeRole(tenantId, "feedback_directory_assignment", "a", "workspace", "workspace", "ws");
  expect(decide("write", key)).toBe(false);
  expect(decide("mcp_reach", mcp)).toBe(false);
  graph.grantRole(tenantId, "organization", "org", "manager", "user", "member");
  expect(decide("administrator")).toBe(true);
  expect(decide("manage")).toBe(true);
  expect(decide("read", subject, assignment)).toBe(true);
  expect(decide("dashboard_read", subject, assignment)).toBe(false);
});

test("a key cannot acquire user-only ownership and a user cannot act as a raw workspace key", () => {
  const graph = new StandaloneLocalRbacEvaluator();
  graph.grantRole(tenantId, "organization", "org", "owner", "api_key", "key");
  graph.grantRole(tenantId, "workspace", "ws", "manager", "user", "member");
  expect(
    graph.checkPermission(tenantId, {
      resource,
      permission: "manage",
      subject: { objectType: "api_key", objectId: "key" },
    })
  ).toBe(false);
  expect(
    graph.checkPermission(tenantId, {
      resource: { objectType: "workspace", objectId: "ws" },
      permission: "write",
      subject,
    })
  ).toBe(false);
});

test("an unhealthy or inaccessible schema cannot report success even if an earlier check passed", async () => {
  const readSchema = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("unavailable"));
  const adapter = new SharedAuthzedRebacAdapter({
    authzedClient: { readSchema, checkPermission: vi.fn(), writeRelationships: vi.fn() },
  });
  expect(await adapter.probeHealth()).toMatchObject({ healthy: true, degradedFallbackUsed: false });
  expect(await adapter.probeHealth()).toMatchObject({ healthy: false, degradedFallbackUsed: true });
  const probe = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("unreachable"));
  const remote = new SharedAuthzedRebacAdapter({ healthProbe: probe });
  expect(await remote.probeHealth()).toMatchObject({ healthy: false, degradedFallbackUsed: true });
  expect(await remote.probeHealth()).toMatchObject({ healthy: false, degradedFallbackUsed: true });
});

test("strict provider mode never degrades to the local evaluator", async () => {
  const localEvaluator = new StandaloneLocalRbacEvaluator();
  localEvaluator.grantRole(tenantId, "organization", "org", "member", "user", "member");
  const input = { tenantId, check, correlationId: "strict" };
  const unconfigured = new SharedAuthzedRebacAdapter({
    localEvaluator,
    allowReadFallback: false,
    standaloneLocalOnly: false,
  });
  await expect(unconfigured.checkPermission(input)).rejects.toMatchObject({
    name: "Own19ProviderUnavailableError",
  });
  const remote = new SharedAuthzedRebacAdapter({
    localEvaluator,
    allowReadFallback: false,
    authzedClient: {
      checkPermission: vi.fn().mockRejectedValue(new Error("denied")),
      writeRelationships: vi.fn(),
    },
  });
  await expect(remote.checkPermission(input)).rejects.toMatchObject({
    name: "Own19ProviderUnavailableError",
  });
});

const pendingRecord = (key: string, tenant = tenantId) => ({
  id: "receipt-" + key,
  tenant_id: tenant,
  idempotency_key: key,
  status: "PENDING" as const,
  payload_json: "{}",
  audit_checksum: "a".repeat(64),
});

test("bounds concurrent statements, correlates unordered results and separates tenants", async () => {
  const records = Array.from({ length: 33 }, (_, i) => pendingRecord(String(i)));
  const foreign = pendingRecord("different", "another-tenant");
  db.$queryRaw.mockResolvedValue(
    records
      .slice(0, 32)
      .reverse()
      .map(({ id }) => ({ id }))
  );
  db.rebacCheckpoint.createMany.mockResolvedValue({ count: 1 });
  const saved = await Promise.all([...records, foreign].map((row) => checkpointStore.upsert(row)));
  expect(saved).toEqual([...records, foreign]);
  expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  const [, tenant, rows] = db.$queryRaw.mock.calls[0];
  expect(tenant).toBe(tenantId);
  expect(JSON.parse(rows)).toEqual(records.slice(0, 32));
  expect(db.rebacCheckpoint.createMany).toHaveBeenCalledTimes(2);
  expect(db.rebacCheckpoint.createMany).toHaveBeenCalledWith({
    data: [expect.objectContaining({ tenantId: foreign.tenant_id, id: foreign.id })],
    skipDuplicates: true,
  });
});

test("isolates reservation conflicts from updates and rejects identical pending row ids", async () => {
  const left = pendingRecord("left");
  const right = pendingRecord("right");
  const next = pendingRecord("advance");
  db.$queryRaw.mockResolvedValue([{ id: right.id }]);
  db.rebacCheckpoint.updateMany.mockResolvedValue({ count: 1 });
  const results = await Promise.allSettled([
    checkpointStore.upsert(left),
    checkpointStore.upsert(right),
    checkpointStore.upsert(right),
    checkpointStore.upsert(next, "b".repeat(64)),
  ]);
  expect(results).toEqual([
    { status: "rejected", reason: expect.any(IdempotencyConflictError) },
    { status: "fulfilled", value: right },
    { status: "rejected", reason: expect.any(IdempotencyConflictError) },
    { status: "fulfilled", value: next },
  ]);
  expect(db.rebacCheckpoint.updateMany).toHaveBeenCalledTimes(1);
});

test("a failed statement fails every waiting caller and a later retry can reserve the same keys", async () => {
  const records = [pendingRecord("left"), pendingRecord("right")];
  const failure = new Error("database unavailable");
  db.$queryRaw.mockRejectedValueOnce(failure).mockResolvedValueOnce(records.map(({ id }) => ({ id })));
  const reserve = () => records.map((row) => checkpointStore.upsert(row));
  expect(await Promise.allSettled(reserve())).toEqual(
    records.map(() => ({ status: "rejected", reason: failure }))
  );
  expect(await Promise.all(reserve())).toEqual(records);
  expect(db.$queryRaw).toHaveBeenCalledTimes(2);
});

test.each(["key\0value", "key\ud800"])(
  "rejects keys that PostgreSQL cannot store before reading a receipt (%j)",
  async (key) => {
    const service = new SharedAuthzedRebacService({
      adapter: new SharedAuthzedRebacAdapter({ standaloneLocalOnly: true }),
      store: checkpointStore,
    });
    await expect(
      service.execute({
        authenticatedTenantId: tenantId,
        idempotencyKey: key,
        rawBody: createValidOpenMlsRoomRequest({ tenantId }),
      })
    ).rejects.toThrow(SchemaValidationError);
    expect(db.rebacCheckpoint.findUnique).not.toHaveBeenCalled();
  }
);
