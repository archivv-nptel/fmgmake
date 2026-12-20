import { Batch8OperationsPanel } from "../../../../../modules/fmgmake/f39/Batch8OperationsPanel";

export default async function FmgMakeBatch8WorkspacePage(props: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await props.params;
  return <Batch8OperationsPanel workspaceId={workspaceId} />;
}
