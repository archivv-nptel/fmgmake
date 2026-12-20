import { handleF35Get, handleF35Post } from "../../../../../modules/fmgmake/f35/feature-handlers";
import { getBatch7ProductionDeps } from "../../../../../modules/fmgmake/f35/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF35Get(request, getBatch7ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF35Post(request, getBatch7ProductionDeps());
}
