import { handleGetOcrIngestion, handlePostOcrIngestion } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGetOcrIngestion(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostOcrIngestion(request);
}
