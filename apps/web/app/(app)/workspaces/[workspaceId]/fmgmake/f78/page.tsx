import { Batch16OperationsPanel } from "@/modules/fmgmake/f78/Batch16OperationsPanel";

export default async function FmgMakeBatch16Page({
  params,
}: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await params;
  return <Batch16OperationsPanel workspaceId={workspaceId} />;
}
