import { handleF39Get, handleF39Post } from "../../../../../modules/fmgmake/f39/feature-handlers";
import { getBatch8ProductionDeps } from "../../../../../modules/fmgmake/f39/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF39Get(request, getBatch8ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF39Post(request, getBatch8ProductionDeps());
}
