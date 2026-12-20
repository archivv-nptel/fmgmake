import { Batch15OperationsPanel } from "@/modules/fmgmake/f75/Batch15OperationsPanel";

export default async function FmgMakeBatch15Page({
  params,
}: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await params;
  return <Batch15OperationsPanel workspaceId={workspaceId} />;
}
