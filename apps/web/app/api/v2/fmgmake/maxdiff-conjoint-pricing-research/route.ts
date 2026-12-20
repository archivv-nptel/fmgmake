import { handleF50Get, handleF50Post } from "../../../../../modules/fmgmake/f50/feature-handlers";
import { getBatch10ProductionDeps } from "../../../../../modules/fmgmake/f50/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF50Get(request, getBatch10ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF50Post(request, getBatch10ProductionDeps());
}
