import { handleF31Get, handleF31Post } from "../../../../../modules/fmgmake/f31/feature-handlers";
import { getBatch7ProductionDeps } from "../../../../../modules/fmgmake/f31/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF31Get(request, getBatch7ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF31Post(request, getBatch7ProductionDeps());
}
