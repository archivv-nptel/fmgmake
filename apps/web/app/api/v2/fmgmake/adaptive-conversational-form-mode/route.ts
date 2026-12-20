import { handleF45Get, handleF45Post } from "../../../../../modules/fmgmake/f45/feature-handlers";
import { getBatch9ProductionDeps } from "../../../../../modules/fmgmake/f45/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF45Get(request, getBatch9ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF45Post(request, getBatch9ProductionDeps());
}
