import { handleF27Get, handleF27Post } from "../../../../../modules/fmgmake/f27/feature-handlers";
import { getBatch6ProductionDeps } from "../../../../../modules/fmgmake/f27/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF27Get(request, getBatch6ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF27Post(request, getBatch6ProductionDeps());
}
