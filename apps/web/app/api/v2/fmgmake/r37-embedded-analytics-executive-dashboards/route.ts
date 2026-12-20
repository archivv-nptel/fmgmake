import { handleBiDashboardsRequest } from "../../../../../modules/fmgmake/f23/feature-handlers";
import { getBatch5ProductionDeps } from "../../../../../modules/fmgmake/f23/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleBiDashboardsRequest(request, getBatch5ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleBiDashboardsRequest(request, getBatch5ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleBiDashboardsRequest(request, getBatch5ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleBiDashboardsRequest(request, getBatch5ProductionDeps());
}
