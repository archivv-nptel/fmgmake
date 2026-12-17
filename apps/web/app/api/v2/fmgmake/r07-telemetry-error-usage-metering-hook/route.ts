import { createR07TelemetryHookHandlers, getR07TelemetryHookService } from "./handlers";

export async function GET(request: Request): Promise<Response> {
  const { handleGet } = createR07TelemetryHookHandlers(getR07TelemetryHookService());
  return handleGet(request);
}

export async function POST(request: Request): Promise<Response> {
  const { handlePost } = createR07TelemetryHookHandlers(getR07TelemetryHookService());
  return handlePost(request);
}
