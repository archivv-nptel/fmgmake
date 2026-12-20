import { handleF49Get, handleF49Post } from "../../../../../modules/fmgmake/f49/feature-handlers";
import { getBatch10ProductionDeps } from "../../../../../modules/fmgmake/f49/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF49Get(request, getBatch10ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF49Post(request, getBatch10ProductionDeps());
}
