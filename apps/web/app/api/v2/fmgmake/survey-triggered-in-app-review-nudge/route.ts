import { handleGetReviewNudge, handlePostReviewNudge } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGetReviewNudge(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostReviewNudge(request);
}
