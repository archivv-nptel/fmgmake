import { GET as handleGet, POST as handlePost } from "./handlers";

export function GET(request: Request): Promise<Response> {
  return handleGet(request);
}

export function POST(request: Request): Promise<Response> {
  return handlePost(request);
}
