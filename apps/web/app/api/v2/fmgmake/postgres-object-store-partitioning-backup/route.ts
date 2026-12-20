import { handleStoragePartitionRequest } from "../../../../../modules/fmgmake/f17/feature-handlers";
import { getBatch4ProductionDeps } from "../../../../../modules/fmgmake/f17/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleStoragePartitionRequest(request, getBatch4ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleStoragePartitionRequest(request, getBatch4ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleStoragePartitionRequest(request, getBatch4ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleStoragePartitionRequest(request, getBatch4ProductionDeps());
}
