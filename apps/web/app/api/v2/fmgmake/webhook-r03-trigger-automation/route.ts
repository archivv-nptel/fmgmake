import { handleDelete, handleGet, handlePost } from "./handlers";

export function GET(request: Request): Promise<Response> {
  return handleGet(request);
}

export function POST(request: Request): Promise<Response> {
  return handlePost(request);
}

export function DELETE(request: Request): Promise<Response> {
  return handleDelete(request);
}
