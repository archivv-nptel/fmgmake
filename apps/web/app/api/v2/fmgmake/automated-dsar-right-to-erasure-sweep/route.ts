import { handleDsarGet, handleDsarPost } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleDsarGet(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleDsarPost(request);
}
