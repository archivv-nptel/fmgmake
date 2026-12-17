import { handleGetRequest, handlePostRequest } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGetRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostRequest(request);
}
