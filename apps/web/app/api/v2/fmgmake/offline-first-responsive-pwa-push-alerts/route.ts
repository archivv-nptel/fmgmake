import { handleF34Get, handleF34Post } from "../../../../../modules/fmgmake/f34/feature-handlers";
import { getBatch7ProductionDeps } from "../../../../../modules/fmgmake/f34/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF34Get(request, getBatch7ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF34Post(request, getBatch7ProductionDeps());
}
