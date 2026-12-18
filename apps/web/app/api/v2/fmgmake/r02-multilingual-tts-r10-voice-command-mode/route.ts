import { handleGet, handlePost } from "./handlers";

export function GET(request: Request): Response {
  return handleGet(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePost(request);
}
