import { handleF29Get, handleF29Post } from "../../../../../modules/fmgmake/f29/feature-handlers";
import { getBatch6ProductionDeps } from "../../../../../modules/fmgmake/f29/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF29Get(request, getBatch6ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF29Post(request, getBatch6ProductionDeps());
}
