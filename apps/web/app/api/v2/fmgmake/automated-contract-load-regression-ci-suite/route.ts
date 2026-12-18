import { handleGetCiSuite, handlePostCiSuite } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGetCiSuite(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostCiSuite(request);
}
