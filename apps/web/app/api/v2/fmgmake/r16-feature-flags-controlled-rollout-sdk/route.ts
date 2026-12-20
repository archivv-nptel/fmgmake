import { handleFeatureFlagsRequest } from "../../../../../modules/fmgmake/f25/feature-handlers";
import { getBatch5ProductionDeps } from "../../../../../modules/fmgmake/f25/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleFeatureFlagsRequest(request, getBatch5ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleFeatureFlagsRequest(request, getBatch5ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleFeatureFlagsRequest(request, getBatch5ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleFeatureFlagsRequest(request, getBatch5ProductionDeps());
}
