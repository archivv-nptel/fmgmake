import { v1 } from "@authzed/authzed-node";
import { expect, test, vi } from "vitest";
import { createRevisionedClient } from "./revisioned";

const resource = { objectType: "organization", objectId: "org" };
const subject = { objectType: "user", objectId: "person" };
const check = { resource, subject, permission: "read" };
function harness() {
  const checkPermission = vi.fn();
  const writeRelationships = vi.fn();
  const client = createRevisionedClient({ promises: { checkPermission, writeRelationships } });
  return { client, checkPermission, writeRelationships };
}

test.each([
  ["minimize_latency", "minimizeLatency"],
  ["fully_consistent", "fullyConsistent"],
  ["at_least_as_fresh", "atLeastAsFresh"],
  ["at_exact_snapshot", "atExactSnapshot"],
] as const)(
  "preserves %s reads and returns only the revision supplied by SpiceDB",
  async (consistency, kind) => {
    const { client, checkPermission } = harness();
    const historic = consistency.startsWith("at_");
    if (historic) {
      await expect(client.checkPermission({ ...check, consistency })).rejects.toThrow("ZedToken");
      expect(checkPermission).not.toHaveBeenCalled();
    }
    checkPermission.mockResolvedValueOnce({
      permissionship: v1.CheckPermissionResponse_Permissionship.HAS_PERMISSION,
      checkedAt: { token: "returned" },
    });
    expect(
      await client.checkPermission({ ...check, consistency, zedToken: historic ? "requested" : undefined })
    ).toEqual({ allowed: true, zedToken: "returned" });
    expect(checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        consistency: { requirement: { oneofKind: kind, [kind]: historic ? { token: "requested" } : true } },
        subject: { object: subject, optionalRelation: "" },
      })
    );
  }
);

test("requires revisions, refuses conditional permissions and preserves write deadlines and relations", async () => {
  const { client, checkPermission, writeRelationships } = harness();
  checkPermission.mockResolvedValueOnce({}).mockResolvedValueOnce({
    permissionship: v1.CheckPermissionResponse_Permissionship.CONDITIONAL_PERMISSION,
    checkedAt: { token: "conditional" },
  });
  await expect(client.checkPermission(check)).rejects.toThrow("read revision");
  expect(await client.checkPermission(check)).toEqual({ allowed: false, zedToken: "conditional" });
  const relationship = { resource, relation: "member", subject };
  const updates = [
    { operation: "touch" as const, relationship },
    {
      operation: "delete" as const,
      relationship: { ...relationship, subject: { ...subject, relation: "member" } },
    },
  ];
  writeRelationships.mockResolvedValueOnce({}).mockResolvedValueOnce({ writtenAt: { token: "committed" } });
  await expect(client.writeRelationships(updates)).rejects.toThrow("write revision");
  expect(await client.writeRelationships(updates, { deadline: 100 })).toEqual({ writtenAt: "committed" });
  const [request, , options] = writeRelationships.mock.calls[1];
  expect(request.updates).toMatchObject([
    {
      operation: v1.RelationshipUpdate_Operation.TOUCH,
      relationship: { subject: { object: subject, optionalRelation: "" } },
    },
    {
      operation: v1.RelationshipUpdate_Operation.DELETE,
      relationship: { subject: { object: subject, optionalRelation: "member" } },
    },
  ]);
  expect(options).toEqual({ deadline: 100 });
});
