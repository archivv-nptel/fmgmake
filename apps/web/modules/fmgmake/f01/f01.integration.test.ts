import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { localGraph } from "@/modules/rebac/local-graph";
import { commitTuple, tupleReader } from "./runtime";

const tenantId = randomUUID();
const otherTenant = randomUUID();
const resource = { objectType: "organization", objectId: tenantId };
const subject = { objectType: "user", objectId: randomUUID() };
const data = { ...resource, subjectType: "user", subjectId: subject.objectId, relation: "viewer" as const };
const change = { action: "create" as const, data };

beforeAll(async () => {
  await prisma.organization.createMany({
    data: [tenantId, otherTenant].map((id) => ({ id, name: "ReBAC isolation" })),
  });
});
afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: [tenantId, otherTenant] } } });
});

test("locks receipt and tuple together across concurrent sessions, refuses key conflicts and foreign ids", async () => {
  const key = randomUUID();
  const results = await Promise.all([commitTuple(tenantId, key, change), commitTuple(tenantId, key, change)]);
  expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
  expect(results[0].body).toEqual(results[1].body);
  const row = await prisma.fmgMakeRebacTuple.findFirstOrThrow({ where: { tenantId } });
  expect(await commitTuple(tenantId, key, { action: "delete", data: { id: row.id } })).toMatchObject({
    status: 409,
  });
  expect(await commitTuple(otherTenant, key, { action: "delete", data: { id: row.id } })).toMatchObject({
    body: { revoked: false },
  });
  expect(await tupleReader().checkPermission({ ...data, tenantId, requiredRelation: "viewer" })).toBe(true);
  expect(
    await tupleReader().checkPermission({ ...data, tenantId: otherTenant, requiredRelation: "viewer" })
  ).toBe(false);
  await prisma.fmgMakeRebacTuple.update({ where: { id: row.id }, data: { relation: "owner" } });
  expect(await tupleReader().checkPermission({ ...data, tenantId, requiredRelation: "owner" })).toBe(false);
});
test("expires the requested receipt even when more than a batch of keys is stale", async () => {
  const key = randomUUID();
  const expired = new Date(Date.now() - 86_401_000);
  const values = Array.from({ length: 120 }, () => ({
    tenantId: otherTenant,
    key: randomUUID(),
    digest: "stale",
    result: {},
    createdAt: expired,
  }));
  await prisma.rebacReplay.createMany({ data: [...values, { ...values[0], key }] });
  const result = await commitTuple(otherTenant, key, change);
  expect(result).toMatchObject({ status: 201, replayed: false });
  expect(await commitTuple(otherTenant, key, change)).toMatchObject({
    status: 201,
    replayed: true,
    body: result.body,
  });
  expect(
    await prisma.rebacReplay.count({ where: { tenantId: otherTenant, createdAt: { lte: expired } } })
  ).toBe(0);
});

test("rolls back an invalid relation change without recording success or discarding either tuple", async () => {
  const objectId = randomUUID();
  for (const relation of ["viewer", "owner"] as const) {
    await commitTuple(tenantId, null, { action: "create", data: { ...data, objectId, relation } });
  }
  const row = await prisma.fmgMakeRebacTuple.findFirstOrThrow({
    where: { tenantId, objectId, relation: "viewer" },
  });
  const key = randomUUID();
  await expect(
    commitTuple(tenantId, key, { action: "patch", data: { id: row.id, relation: "owner" } })
  ).rejects.toMatchObject({ code: "P2002" });
  expect(await prisma.rebacReplay.count({ where: { tenantId, key } })).toBe(0);
  expect(await prisma.fmgMakeRebacTuple.count({ where: { tenantId, objectId } })).toBe(2);
});
test("standalone graph serializes writes, isolates tenants and rejects outdated revisions", async () => {
  const actors = [subject, { ...subject, objectId: randomUUID() }];
  const revisions = await Promise.all(
    actors.map((actor) =>
      localGraph.write(tenantId, [
        { operation: "touch", relationship: { subject: actor, resource, relation: "member" } },
      ])
    )
  );
  expect(revisions.map((r) => r.zedToken).sort()).toEqual(["local_1", "local_2"]);
  for (const actor of actors) {
    const check = { subject: actor, resource, permission: "read" };
    expect(await localGraph.check(tenantId, check)).toEqual({ allowed: true, zedToken: "local_2" });
    expect(await localGraph.check(otherTenant, check)).toMatchObject({ allowed: false });
    expect(await localGraph.check(tenantId, { ...check, zedToken: "local_1" })).toMatchObject({
      allowed: false,
    });
  }
});
