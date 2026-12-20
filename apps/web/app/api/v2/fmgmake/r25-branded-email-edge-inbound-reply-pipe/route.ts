import { handleF26Get, handleF26Post } from "../../../../../modules/fmgmake/f26/feature-handlers";
import { getBatch6ProductionDeps } from "../../../../../modules/fmgmake/f26/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF26Get(request, getBatch6ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF26Post(request, getBatch6ProductionDeps());
}
