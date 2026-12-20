import { handleF40Get, handleF40Post } from "../../../../../modules/fmgmake/f40/feature-handlers";
import { getBatch8ProductionDeps } from "../../../../../modules/fmgmake/f40/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF40Get(request, getBatch8ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF40Post(request, getBatch8ProductionDeps());
}
