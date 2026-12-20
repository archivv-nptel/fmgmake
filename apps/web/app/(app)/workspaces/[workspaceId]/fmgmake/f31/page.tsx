import { Batch7OperationsPanel } from "../../../../../modules/fmgmake/f31/Batch7OperationsPanel";

export default async function FmgMakeBatch7WorkspacePage(props: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await props.params;
  return <Batch7OperationsPanel workspaceId={workspaceId} />;
}
