import { Batch13OperationsPanel } from "../../../../../modules/fmgmake/f64/Batch13OperationsPanel";

export default async function FmgMakeBatch13WorkspacePage(props: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await props.params;
  return <Batch13OperationsPanel workspaceId={workspaceId} />;
}
