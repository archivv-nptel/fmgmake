import { Batch14OperationsPanel } from "../../../../../modules/fmgmake/f67/Batch14OperationsPanel";

export default async function FmgMakeBatch14WorkspacePage(props: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await props.params;
  return <Batch14OperationsPanel workspaceId={workspaceId} />;
}
