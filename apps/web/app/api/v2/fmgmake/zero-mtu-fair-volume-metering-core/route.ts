import { handleF44Get, handleF44Post } from "../../../../../modules/fmgmake/f44/feature-handlers";
import { getBatch9ProductionDeps } from "../../../../../modules/fmgmake/f44/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF44Get(request, getBatch9ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF44Post(request, getBatch9ProductionDeps());
}
