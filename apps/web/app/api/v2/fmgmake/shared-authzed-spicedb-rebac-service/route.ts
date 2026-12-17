import type { NextRequest } from "next/server";
import { createF01RouteHandlers } from "./handlers";

const defaultHandlers = createF01RouteHandlers();

export const GET = (request: NextRequest): Promise<Response> => defaultHandlers.GET(request);
export const POST = (request: NextRequest): Promise<Response> => defaultHandlers.POST(request);
export const OPTIONS = (): Promise<Response> => defaultHandlers.OPTIONS();
