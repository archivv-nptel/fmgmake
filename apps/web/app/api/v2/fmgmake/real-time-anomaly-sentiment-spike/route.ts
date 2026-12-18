import { defaultAnomalyService, handleGet, handlePost } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGet(request, defaultAnomalyService);
}

export async function POST(request: Request): Promise<Response> {
  return handlePost(request, defaultAnomalyService);
}
