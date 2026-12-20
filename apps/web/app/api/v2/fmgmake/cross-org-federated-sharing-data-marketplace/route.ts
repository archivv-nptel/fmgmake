import { handleF37Get, handleF37Post } from "../../../../../modules/fmgmake/f37/feature-handlers";
import { getBatch8ProductionDeps } from "../../../../../modules/fmgmake/f37/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF37Get(request, getBatch8ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF37Post(request, getBatch8ProductionDeps());
}
