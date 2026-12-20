import { handleF33Get, handleF33Post } from "../../../../../modules/fmgmake/f33/feature-handlers";
import { getBatch7ProductionDeps } from "../../../../../modules/fmgmake/f33/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF33Get(request, getBatch7ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF33Post(request, getBatch7ProductionDeps());
}
