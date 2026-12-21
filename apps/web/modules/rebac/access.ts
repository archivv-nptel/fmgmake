import "server-only";
import { prisma } from "@formbricks/database";
import { can } from "@/lib/authorization";

// A workspace id is a selector. The account, organization and authority are server-derived.
export const organizationForWorkspace = async (userId: string, workspaceId?: string | null) => {
  if (!workspaceId || !/^[a-z0-9_-]{1,128}$/i.test(workspaceId)) return null;
  const actor = { type: "user" as const, id: userId };
  if (!(await can(actor, "workspace.manage", { type: "workspace", id: workspaceId }))) return null;
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { organizationId: true },
  });
  if (!workspace) return null;
  const { organizationId } = workspace;
  return (await can(actor, "organization.manage_access", { type: "organization", id: organizationId }))
    ? organizationId
    : null;
};
