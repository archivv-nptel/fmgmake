import { Batch11OperationsPanel } from "../../../../../modules/fmgmake/f52/Batch11OperationsPanel";

export default async function FmgMakeBatch11WorkspacePage(props: {
  readonly params: Promise<{ readonly workspaceId: string }>;
}) {
  const { workspaceId } = await props.params;
  return <Batch11OperationsPanel workspaceId={workspaceId} />;
}
