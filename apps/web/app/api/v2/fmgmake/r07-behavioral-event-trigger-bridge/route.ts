import { DELETE as handleDelete, GET as handleGet, POST as handlePost } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGet(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePost(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDelete(request);
}
