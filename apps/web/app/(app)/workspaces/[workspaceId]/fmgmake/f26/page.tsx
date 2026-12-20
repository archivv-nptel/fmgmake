import { Batch6OperationsPanel } from "../../../../../modules/fmgmake/f26/Batch6OperationsPanel";

export default async function FmgMakeBatch6WorkspacePage(props: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await props.params;
  return <Batch6OperationsPanel workspaceId={workspaceId} />;
}
