import { handleF43Get, handleF43Post } from "../../../../../modules/fmgmake/f43/feature-handlers";
import { getBatch9ProductionDeps } from "../../../../../modules/fmgmake/f43/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF43Get(request, getBatch9ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF43Post(request, getBatch9ProductionDeps());
}
