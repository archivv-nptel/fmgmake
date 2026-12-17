import { handleGetVaultState, handlePostVaultOperation } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGetVaultState(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostVaultOperation(request);
}
