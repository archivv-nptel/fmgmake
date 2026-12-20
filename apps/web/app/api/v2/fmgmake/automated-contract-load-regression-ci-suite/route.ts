import { handleCiSuiteRequest } from "../../../../../modules/fmgmake/f15/feature-handlers";
import { getBatch3ProductionDeps } from "../../../../../modules/fmgmake/f15/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleCiSuiteRequest(request, getBatch3ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleCiSuiteRequest(request, getBatch3ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleCiSuiteRequest(request, getBatch3ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleCiSuiteRequest(request, getBatch3ProductionDeps());
}
