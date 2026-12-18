import { handleGetBoardRequest, handlePostBoardRequest } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGetBoardRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostBoardRequest(request);
}
