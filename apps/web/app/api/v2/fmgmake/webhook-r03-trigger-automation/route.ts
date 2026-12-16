import { NextRequest } from "next/server";
import { handleGet, handlePost } from "./handlers";

export async function GET(req: NextRequest): Promise<Response> {
  return handleGet(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handlePost(req);
}
