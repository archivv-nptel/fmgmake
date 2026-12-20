import { handleSdkGrantsRequest } from "../../../../../modules/fmgmake/f16/feature-handlers";
import { getBatch4ProductionDeps } from "../../../../../modules/fmgmake/f16/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleSdkGrantsRequest(request, getBatch4ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleSdkGrantsRequest(request, getBatch4ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleSdkGrantsRequest(request, getBatch4ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleSdkGrantsRequest(request, getBatch4ProductionDeps());
}
