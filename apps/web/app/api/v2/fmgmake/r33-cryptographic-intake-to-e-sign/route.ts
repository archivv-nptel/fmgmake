import { handleF46Get, handleF46Post } from "../../../../../modules/fmgmake/f46/feature-handlers";
import { getBatch10ProductionDeps } from "../../../../../modules/fmgmake/f46/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF46Get(request, getBatch10ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF46Post(request, getBatch10ProductionDeps());
}
