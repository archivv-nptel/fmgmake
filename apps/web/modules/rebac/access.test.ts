import { beforeEach, expect, test, vi } from "vitest";
import { organizationForWorkspace } from "./access";

const { can, workspace } = vi.hoisted(() => ({ can: vi.fn(), workspace: vi.fn() }));
vi.mock("@/lib/authorization", () => ({ can }));
vi.mock("@formbricks/database", () => ({ prisma: { workspace: { findUnique: workspace } } }));
beforeEach(() => vi.resetAllMocks());

test("never reads a workspace until the actor can manage it", async () => {
  for (const id of [undefined, null, "", "bad,id", "x".repeat(129)])
    expect(await organizationForWorkspace("actor", id)).toBeNull();
  expect(can).not.toHaveBeenCalled();
  can.mockResolvedValue(false);
  expect(await organizationForWorkspace("actor", "foreign")).toBeNull();
  expect(workspace).not.toHaveBeenCalled();
});

test("derives the parent from the database and requires organization authority independently", async () => {
  can
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  workspace.mockResolvedValueOnce(null).mockResolvedValue({ organizationId: "verified" });
  expect(await organizationForWorkspace("actor", "removed")).toBeNull();
  expect(await organizationForWorkspace("actor", "work")).toBeNull();
  expect(await organizationForWorkspace("actor", "work")).toEqual("verified");
  expect(can).toHaveBeenLastCalledWith({ type: "user", id: "actor" }, "organization.manage_access", {
    type: "organization",
    id: "verified",
  });
});
