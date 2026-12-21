import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";
import { authenticateRequest } from "@/app/api/v1/auth";
import { hasOrganizationIdAndAccess } from "@/modules/api/v2/organizations/[organizationId]/lib/utils";
import { tupleReader } from "@/modules/fmgmake/f01/runtime";
import { DELETE, GET, PATCH, POST } from "./route";

vi.unmock("node:crypto");
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/api/v2/organizations/[organizationId]/lib/utils", () => ({
  hasOrganizationIdAndAccess: vi.fn(),
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));
vi.mock("@/app/api/v3/lib/audit", () => ({ buildV3AuditLog: vi.fn(), queueV3AuditLog: vi.fn() }));
const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  fmgMakeRebacTuple: {
    upsert: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  rebacReplay: { findUnique: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock("@formbricks/database", () => ({
  prisma: { ...db, $transaction: (run: (tx: typeof db) => Promise<unknown>) => run(db) },
}));

const tenantId = "tenant";
const data = {
  objectType: "survey",
  objectId: "a",
  subjectType: "user",
  subjectId: "person",
  relation: "editor",
};
const key = {
  type: "apiKey" as const,
  apiKeyId: "key",
  organizationId: tenantId,
  workspacePermissions: [],
  organizationAccess: { accessControl: { read: true, write: true } },
};
const call = (method: "POST" | "GET" | "DELETE" | "PATCH", query = "", body?: unknown, receipt?: string) => {
  const headers = new Headers({ "x-api-key": "test", "content-type": "application/json" });
  if (receipt) headers.set("idempotency-key", receipt);
  return { GET, POST, DELETE, PATCH }[method](
    new NextRequest("http://localhost/api/v2/fmgmake/rebac" + query, {
      method,
      headers,
      body: JSON.stringify(body),
    }),
    {}
  );
};

const rows = db.fmgMakeRebacTuple;
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(authenticateRequest).mockResolvedValue(key);
  vi.mocked(hasOrganizationIdAndAccess).mockResolvedValue(true);
  db.$queryRaw.mockResolvedValue([{ id: tenantId }]);
  db.rebacReplay.findUnique.mockResolvedValue(null);
  rows.upsert.mockImplementation(({ create }) => ({ ...create, id: "row" }));
});

test("rejects forged tenant scope, invalid keys, partial deletes and revoked grants before touching storage", async () => {
  const patch = { id: "row", relation: "viewer" };
  expect((await call("POST", "", { ...data, tenantId: "foreign" })).status).toBe(403);
  expect((await call("PATCH", "?tenantId=foreign", patch)).status).toBe(403);
  expect((await call("GET", "?id=row&tenantId=foreign")).status).toBe(403);
  expect((await call("DELETE", "?id=row&tenantId=foreign")).status).toBe(403);
  expect((await call("DELETE", "?objectId=a")).status).toBe(400);
  expect((await call("POST", "", data, "bad,receipt")).status).toBe(400);
  expect((await call("PATCH", "", patch, "bad,receipt")).status).toBe(400);
  expect((await call("DELETE", "?id=row", undefined, "bad,receipt")).status).toBe(400);
  vi.mocked(hasOrganizationIdAndAccess).mockResolvedValue(false);
  expect((await call("POST", "", data)).status).toBe(403);
  expect(db.$queryRaw).not.toHaveBeenCalled();
  expect(rows.findFirst).not.toHaveBeenCalled();
});

test("keeps the first signed response for an identical request and rejects a different operation for the same key", async () => {
  const first = await call("POST", "", data, "one");
  expect(first.status).toBe(201);
  const result = await first.json();
  expect(result.tuple).toMatchObject({
    ...data,
    tenantId,
    zedToken: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  const receipt = db.rebacReplay.create.mock.calls[0][0].data;
  expect(receipt).toMatchObject({ tenantId, key: "one", result });
  db.rebacReplay.findUnique.mockResolvedValue(receipt);
  const replay = await call("POST", "", data, "one");
  expect(replay.headers.get("x-idempotency-replay")).toBe("true");
  expect(await replay.json()).toEqual(result);
  expect((await call("DELETE", "?id=row", undefined, "one")).status).toBe(409);
  expect(rows.upsert).toHaveBeenCalledTimes(1);
  expect(rows.deleteMany).not.toHaveBeenCalled();
  expect(db.rebacReplay.create).toHaveBeenCalledTimes(1);
});

test("never authorizes a signed tuple belonging to another object, even when a repository returns it", async () => {
  const { tuple } = await (await call("POST", "", data)).json();
  rows.findMany.mockResolvedValue([tuple]);
  const decision = async (id: string) =>
    (await (await call("GET", "?objectId=" + id + "&subjectId=person")).json()).allowed;
  expect(await decision("a")).toBe(true);
  expect(await decision("b")).toBe(false);
  expect(rows.findMany).toHaveBeenLastCalledWith({
    where: { tenantId, objectType: "survey", objectId: "b", subjectType: "user", subjectId: "person" },
    take: 4,
  });
});

test("never signs over modified fields when changing an existing relation", async () => {
  const { tuple } = await (await call("POST", "", data)).json();
  rows.findFirst.mockResolvedValue({ ...tuple, subjectId: "changed" });
  rows.updateMany.mockResolvedValue({ count: 1 });
  expect((await call("PATCH", "", { id: "row", relation: "owner" }, "upgrade")).status).toBe(404);
  expect(rows.updateMany).not.toHaveBeenCalled();
  expect(db.rebacReplay.create).not.toHaveBeenCalled();
});

test("changes the signature only for a verified row, scopes the update and hides missing rows", async () => {
  const { tuple } = await (await call("POST", "", data)).json();
  const patch = { id: "row", relation: "viewer" };
  rows.findFirst.mockResolvedValueOnce(null);
  expect((await call("GET", "?id=row")).status).toBe(404);
  rows.findFirst.mockResolvedValue(tuple);
  rows.updateMany.mockImplementation(({ data: change }) => {
    rows.findFirst.mockResolvedValue({ ...tuple, ...change });
    return { count: 1 };
  });
  const result = await call("PATCH", "", patch);
  expect(result.status).toBe(200);
  const updated = (await result.json()).tuple;
  expect(updated.relation).toBe("viewer");
  expect(updated.zedToken).not.toEqual(tuple.zedToken);
  expect(await tupleReader().verifyZedToken(updated)).toBe(true);
  expect(rows.updateMany).toHaveBeenCalledWith({
    where: { tenantId, id: "row" },
    data: { relation: "viewer", zedToken: updated.zedToken },
  });
  expect((await (await call("GET", "?id=row")).json()).item).toEqual(updated);
  rows.updateMany.mockResolvedValue({ count: 0 });
  expect((await call("PATCH", "", patch)).status).toBe(404);
  db.$queryRaw.mockResolvedValue([]);
  expect((await call("POST", "", data)).status).toBe(404);
});

test("uses a tenant-scoped, ordered cursor and revokes only the selected tuple", async () => {
  const { tuple } = await (await call("POST", "", data)).json();
  rows.findMany.mockResolvedValue([
    { ...tuple, id: "b" },
    { ...tuple, id: "c" },
  ]);
  const page = await call("GET", "?cursor=a&limit=1");
  expect(page.headers.get("cache-control")).toContain("no-store");
  expect(await page.json()).toEqual({ tenantId, items: [{ ...tuple, id: "b" }], nextCursor: "b" });
  expect(rows.findMany).toHaveBeenCalledWith({
    where: { tenantId, id: { gt: "a" } },
    orderBy: { id: "asc" },
    take: 2,
  });
  rows.findMany.mockResolvedValue([]);
  expect(await (await call("GET")).json()).toEqual({ tenantId, items: [], nextCursor: null });
  rows.deleteMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
  expect(await (await call("DELETE", "?id=row")).json()).toEqual({ tenantId, id: "row", revoked: false });
  expect(rows.deleteMany).toHaveBeenCalledWith({ where: { tenantId, id: "row" } });
  expect(await (await call("DELETE", "?objectId=a&subjectId=person&relation=editor")).json()).toEqual({
    tenantId,
    revoked: true,
  });
  expect(rows.deleteMany).toHaveBeenLastCalledWith({ where: { ...data, tenantId } });
});
