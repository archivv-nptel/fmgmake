import { defaultPollService, handleDelete, handleGet, handlePost } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGet(request, defaultPollService);
}

export async function POST(request: Request): Promise<Response> {
  return handlePost(request, defaultPollService);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDelete(request, defaultPollService);
}
