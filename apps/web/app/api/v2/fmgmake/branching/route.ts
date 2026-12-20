import {
  handleBranchingDelete,
  handleBranchingGet,
  handleBranchingPatch,
  handleBranchingPost,
} from "../../../../../modules/fmgmake/f05/feature-handlers";
import { getBatch1ProductionDeps } from "../../../../../modules/fmgmake/f05/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleBranchingGet(request, getBatch1ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleBranchingPost(request, getBatch1ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleBranchingPatch(request, getBatch1ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleBranchingDelete(request, getBatch1ProductionDeps());
}
