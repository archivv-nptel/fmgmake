import { handleF47Get, handleF47Post } from "../../../../../modules/fmgmake/f47/feature-handlers";
import { getBatch10ProductionDeps } from "../../../../../modules/fmgmake/f47/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF47Get(request, getBatch10ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF47Post(request, getBatch10ProductionDeps());
}
