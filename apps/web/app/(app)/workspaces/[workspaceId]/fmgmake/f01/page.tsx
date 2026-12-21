import { notFound } from "next/navigation";
import { getSession } from "@/modules/auth/lib/session";
import { Batch1OperationsPanel } from "@/modules/fmgmake/f01/Batch1OperationsPanel";
import { organizationForWorkspace } from "@/modules/rebac/access";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";

export default async function RebacPage({ params }: { readonly params: Promise<{ workspaceId: string }> }) {
  const [{ workspaceId }, session] = await Promise.all([params, getSession()]);
  if (!session?.user.id) notFound();
  const organizationId = await organizationForWorkspace(session.user.id, workspaceId);
  if (!organizationId) notFound();
  return (
    <PageContentWrapper>
      <Batch1OperationsPanel key={workspaceId} organizationId={organizationId} workspaceId={workspaceId} />
    </PageContentWrapper>
  );
}
