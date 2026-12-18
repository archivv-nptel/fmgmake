import { handleGetStorageCatalog, handlePostStorageOperation } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGetStorageCatalog(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostStorageOperation(request);
}
