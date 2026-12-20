import {
  handleProbingDelete,
  handleProbingGet,
  handleProbingPatch,
  handleProbingPost,
} from "../../../../../modules/fmgmake/f03/feature-handlers";
import { getBatch1ProductionDeps } from "../../../../../modules/fmgmake/f03/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleProbingGet(request, getBatch1ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleProbingPost(request, getBatch1ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleProbingPatch(request, getBatch1ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleProbingDelete(request, getBatch1ProductionDeps());
}
