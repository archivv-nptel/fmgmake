import { Batch9OperationsPanel } from "../../../../../modules/fmgmake/f41/Batch9OperationsPanel";

export default async function FmgMakeBatch9WorkspacePage(props: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await props.params;
  return <Batch9OperationsPanel workspaceId={workspaceId} />;
}
