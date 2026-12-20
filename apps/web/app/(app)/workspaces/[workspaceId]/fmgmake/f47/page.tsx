import { Batch10OperationsPanel } from "../../../../../modules/fmgmake/f47/Batch10OperationsPanel";

export default async function FmgMakeBatch10WorkspacePage(props: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await props.params;
  return <Batch10OperationsPanel workspaceId={workspaceId} />;
}
