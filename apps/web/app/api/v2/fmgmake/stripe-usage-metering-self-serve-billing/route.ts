import { handleBillingMeteringRequest } from "../../../../../modules/fmgmake/f20/feature-handlers";
import { getBatch4ProductionDeps } from "../../../../../modules/fmgmake/f20/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleBillingMeteringRequest(request, getBatch4ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleBillingMeteringRequest(request, getBatch4ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleBillingMeteringRequest(request, getBatch4ProductionDeps());
}
