import { handleF42Get, handleF42Post } from "../../../../../modules/fmgmake/f42/feature-handlers";
import { getBatch9ProductionDeps } from "../../../../../modules/fmgmake/f42/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF42Get(request, getBatch9ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF42Post(request, getBatch9ProductionDeps());
}
