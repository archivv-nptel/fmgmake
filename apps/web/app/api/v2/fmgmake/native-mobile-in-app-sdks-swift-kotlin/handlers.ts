import { NextResponse } from "next/server";
import {
  NativeMobileSdkError,
  NativeMobileSdksService,
  type NativeSdkPlatform,
  type RecordTelemetryInput,
  type RegisterSurveyManifestInput,
  type SdkHandshakeInput,
  type SyncOfflineQueueInput,
  isNativeSdkPlatform,
} from "../../../../../../../core/native-mobile-sdks";

type PostActionBody =
  | ({ readonly action: "register_survey_manifest" } & RegisterSurveyManifestInput)
  | ({ readonly action: "handshake_sdk" } & SdkHandshakeInput)
  | ({ readonly action: "sync_offline_queue" } & SyncOfflineQueueInput)
  | ({ readonly action: "record_telemetry" } & RecordTelemetryInput);

const defaultService = new NativeMobileSdksService();

function errorResponse(error: unknown): NextResponse {
  if (error instanceof NativeMobileSdkError) {
    return NextResponse.json(
      { ok: false, code: error.code, error: error.message },
      { status: error.statusCode }
    );
  }
  const message = error instanceof Error ? error.message : "Unexpected server error";
  return NextResponse.json({ ok: false, code: "INTERNAL_ERROR", error: message }, { status: 500 });
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePostAction(rawBody: unknown): PostActionBody | null {
  if (!isObjectRecord(rawBody) || typeof rawBody["action"] !== "string") {
    return null;
  }
  const action = rawBody["action"];
  if (
    action === "register_survey_manifest" ||
    action === "handshake_sdk" ||
    action === "sync_offline_queue" ||
    action === "record_telemetry"
  ) {
    return rawBody as unknown as PostActionBody;
  }
  return null;
}

function dispatchPostAction(service: NativeMobileSdksService, body: PostActionBody): NextResponse {
  if (body.action === "register_survey_manifest") {
    const manifest = service.registerSurveyManifest(body);
    return NextResponse.json({ ok: true, data: manifest }, { status: 201 });
  }
  if (body.action === "handshake_sdk") {
    const handshake = service.handshakeSdk(body);
    return NextResponse.json(
      { ok: true, data: handshake },
      { status: 200, headers: { ETag: handshake.etag } }
    );
  }
  if (body.action === "sync_offline_queue") {
    const result = service.syncOfflineQueue(body);
    return NextResponse.json({ ok: true, data: result }, { status: 200 });
  }
  const telemetry = service.recordTelemetry(body);
  return NextResponse.json({ ok: true, data: telemetry }, { status: 200 });
}

export function createNativeMobileSdksHandlers(service: NativeMobileSdksService = defaultService): {
  readonly GET: (request: Request) => Promise<NextResponse>;
  readonly POST: (request: Request) => Promise<NextResponse>;
} {
  async function GET(request: Request): Promise<NextResponse> {
    try {
      const url = new URL(request.url);
      const tenantId = url.searchParams.get("tenantId")?.trim() ?? "";
      if (tenantId.length === 0) {
        return NextResponse.json(
          { ok: false, code: "INVALID_INPUT", error: "Query parameter tenantId is required." },
          { status: 400 }
        );
      }

      const rawPlatform = url.searchParams.get("platform");
      let platformFilter: NativeSdkPlatform | undefined;
      if (rawPlatform !== null && rawPlatform.trim().length > 0) {
        if (!isNativeSdkPlatform(rawPlatform.trim())) {
          return NextResponse.json(
            { ok: false, code: "UNSUPPORTED_PLATFORM", error: `Unsupported platform: ${rawPlatform}` },
            { status: 400 }
          );
        }
        platformFilter = rawPlatform.trim() as NativeSdkPlatform;
      }

      const report = service.getSdkHealth(tenantId, platformFilter);
      return NextResponse.json({ ok: true, data: report }, { status: 200 });
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function POST(request: Request): Promise<NextResponse> {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { ok: false, code: "INVALID_JSON", error: "Request body must be valid JSON." },
        { status: 400 }
      );
    }

    const parsed = parsePostAction(rawBody);
    if (!parsed) {
      return NextResponse.json(
        {
          ok: false,
          code: "INVALID_ACTION",
          error:
            "Missing or unsupported action. Expected register_survey_manifest, handshake_sdk, sync_offline_queue, or record_telemetry.",
        },
        { status: 400 }
      );
    }

    try {
      return dispatchPostAction(service, parsed);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { GET, POST };
}

const defaultHandlers = createNativeMobileSdksHandlers(defaultService);

export const handleGet = defaultHandlers.GET;
export const handlePost = defaultHandlers.POST;
