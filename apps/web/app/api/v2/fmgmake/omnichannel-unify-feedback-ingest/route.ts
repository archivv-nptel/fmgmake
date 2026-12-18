import { handleGetOmnichannelVocIngest, handlePostOmnichannelVocIngest } from "./handlers";

export function GET(request: Request): Response {
  return handleGetOmnichannelVocIngest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostOmnichannelVocIngest(request);
}
