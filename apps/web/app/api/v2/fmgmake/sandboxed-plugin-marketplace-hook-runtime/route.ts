import { handleF32Get, handleF32Post } from "../../../../../modules/fmgmake/f32/feature-handlers";
import { getBatch7ProductionDeps } from "../../../../../modules/fmgmake/f32/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF32Get(request, getBatch7ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF32Post(request, getBatch7ProductionDeps());
}
