import { Batch12OperationsPanel } from "../../../../../modules/fmgmake/f60/Batch12OperationsPanel";

export default async function FmgMakeBatch12WorkspacePage(props: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await props.params;
  return <Batch12OperationsPanel workspaceId={workspaceId} />;
}
