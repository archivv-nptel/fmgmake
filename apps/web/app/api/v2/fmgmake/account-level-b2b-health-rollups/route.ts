import { handleF48Get, handleF48Post } from "../../../../../modules/fmgmake/f48/feature-handlers";
import { getBatch10ProductionDeps } from "../../../../../modules/fmgmake/f48/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF48Get(request, getBatch10ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF48Post(request, getBatch10ProductionDeps());
}
