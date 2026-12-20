import { handleF41Get, handleF41Post } from "../../../../../modules/fmgmake/f41/feature-handlers";
import { getBatch9ProductionDeps } from "../../../../../modules/fmgmake/f41/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF41Get(request, getBatch9ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF41Post(request, getBatch9ProductionDeps());
}
