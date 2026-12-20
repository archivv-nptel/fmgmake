import { handleF36Get, handleF36Post } from "../../../../../modules/fmgmake/f36/feature-handlers";
import { getBatch8ProductionDeps } from "../../../../../modules/fmgmake/f36/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF36Get(request, getBatch8ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF36Post(request, getBatch8ProductionDeps());
}
