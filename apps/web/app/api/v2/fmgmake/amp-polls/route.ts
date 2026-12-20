import {
  handleAmpPollsDelete,
  handleAmpPollsGet,
  handleAmpPollsPatch,
  handleAmpPollsPost,
} from "../../../../../modules/fmgmake/f06/feature-handlers";
import { getBatch2ProductionDeps } from "../../../../../modules/fmgmake/f06/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleAmpPollsGet(request, getBatch2ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleAmpPollsPost(request, getBatch2ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleAmpPollsPatch(request, getBatch2ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleAmpPollsDelete(request, getBatch2ProductionDeps());
}
