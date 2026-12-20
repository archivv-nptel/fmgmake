import {
  handleRebacDelete,
  handleRebacGet,
  handleRebacPatch,
  handleRebacPost,
} from "../../../../../modules/fmgmake/f01/feature-handlers";
import { getBatch1ProductionDeps } from "../../../../../modules/fmgmake/f01/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleRebacGet(request, getBatch1ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleRebacPost(request, getBatch1ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleRebacPatch(request, getBatch1ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleRebacDelete(request, getBatch1ProductionDeps());
}
