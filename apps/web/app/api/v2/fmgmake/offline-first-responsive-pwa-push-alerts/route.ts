import { handleDelete, handleGet, handlePost } from "./handlers";

export function GET(request: Request): Response {
  return handleGet(request);
}

export function POST(request: Request): Promise<Response> {
  return handlePost(request);
}

export function DELETE(request: Request): Response {
  return handleDelete(request);
}
