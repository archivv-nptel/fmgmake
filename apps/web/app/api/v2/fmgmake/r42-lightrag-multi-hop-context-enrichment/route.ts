import { handleF28Get, handleF28Post } from "../../../../../modules/fmgmake/f28/feature-handlers";
import { getBatch6ProductionDeps } from "../../../../../modules/fmgmake/f28/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF28Get(request, getBatch6ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF28Post(request, getBatch6ProductionDeps());
}
