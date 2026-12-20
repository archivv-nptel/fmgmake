import {
  handleAiRouterDelete,
  handleAiRouterGet,
  handleAiRouterPatch,
  handleAiRouterPost,
} from "../../../../../modules/fmgmake/f10/feature-handlers";
import { getBatch2ProductionDeps } from "../../../../../modules/fmgmake/f10/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleAiRouterGet(request, getBatch2ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleAiRouterPost(request, getBatch2ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleAiRouterPatch(request, getBatch2ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleAiRouterDelete(request, getBatch2ProductionDeps());
}
