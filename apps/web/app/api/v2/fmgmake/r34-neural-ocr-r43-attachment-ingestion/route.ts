import { handleF30Get, handleF30Post } from "../../../../../modules/fmgmake/f30/feature-handlers";
import { getBatch6ProductionDeps } from "../../../../../modules/fmgmake/f30/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF30Get(request, getBatch6ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF30Post(request, getBatch6ProductionDeps());
}
