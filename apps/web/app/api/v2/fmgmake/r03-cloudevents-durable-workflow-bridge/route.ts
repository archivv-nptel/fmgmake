import { handleCloudEventsBridgeRequest } from "../../../../../modules/fmgmake/f13/feature-handlers";
import { getBatch3ProductionDeps } from "../../../../../modules/fmgmake/f13/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleCloudEventsBridgeRequest(request, getBatch3ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleCloudEventsBridgeRequest(request, getBatch3ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleCloudEventsBridgeRequest(request, getBatch3ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleCloudEventsBridgeRequest(request, getBatch3ProductionDeps());
}
