import { handleMcpServerRequest } from "../../../../../modules/fmgmake/f12/feature-handlers";
import { getBatch3ProductionDeps } from "../../../../../modules/fmgmake/f12/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleMcpServerRequest(request, getBatch3ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleMcpServerRequest(request, getBatch3ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleMcpServerRequest(request, getBatch3ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleMcpServerRequest(request, getBatch3ProductionDeps());
}
