import { handleF38Get, handleF38Post } from "../../../../../modules/fmgmake/f38/feature-handlers";
import { getBatch8ProductionDeps } from "../../../../../modules/fmgmake/f38/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleF38Get(request, getBatch8ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF38Post(request, getBatch8ProductionDeps());
}
