import { handleHybridSearchRequest } from "../../../../../modules/fmgmake/f14/feature-handlers";
import { getBatch3ProductionDeps } from "../../../../../modules/fmgmake/f14/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleHybridSearchRequest(request, getBatch3ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleHybridSearchRequest(request, getBatch3ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleHybridSearchRequest(request, getBatch3ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleHybridSearchRequest(request, getBatch3ProductionDeps());
}
