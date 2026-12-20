import {
  handleRebacIsolationDelete,
  handleRebacIsolationGet,
  handleRebacIsolationPatch,
  handleRebacIsolationPost,
} from "../../../../../modules/fmgmake/f09/feature-handlers";
import { getBatch2ProductionDeps } from "../../../../../modules/fmgmake/f09/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleRebacIsolationGet(request, getBatch2ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleRebacIsolationPost(request, getBatch2ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleRebacIsolationPatch(request, getBatch2ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleRebacIsolationDelete(request, getBatch2ProductionDeps());
}
