import { handleE2eeVaultRequest } from "../../../../../modules/fmgmake/f18/feature-handlers";
import { getBatch4ProductionDeps } from "../../../../../modules/fmgmake/f18/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleE2eeVaultRequest(request, getBatch4ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleE2eeVaultRequest(request, getBatch4ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleE2eeVaultRequest(request, getBatch4ProductionDeps());
}
