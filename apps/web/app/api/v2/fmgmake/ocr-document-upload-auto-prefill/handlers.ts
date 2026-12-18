import { z } from "zod";
import {
  type ActorContext,
  OcrPrefillError,
  createOcrPrefillService,
} from "../../../../../../../core/ocr-prefill";

const ocrPrefillService = createOcrPrefillService();

const templateSchema = z.enum(["id_card", "insurance_card", "w9_form"]);

const uploadRequestSchema = z.object({
  action: z.literal("upload").optional(),
  formId: z.string().min(1),
  template: templateSchema,
  fileName: z.string().min(1),
  mimeType: z.string().min(1),
  documentBase64: z.string().min(1),
  ocrText: z.string().optional(),
  isBlurry: z.boolean().optional(),
  blurScore: z.number().min(0).max(1).optional(),
  fieldConfidences: z.record(z.string(), z.number().min(0).max(1)).optional(),
  fieldMappings: z.record(z.string(), z.string().min(1)).optional(),
});

const verifyRequestSchema = z.object({
  action: z.literal("verify"),
  prefillId: z.string().min(1),
  confirmedFields: z.array(z.string().min(1)),
  corrections: z.record(z.string(), z.string()).optional(),
});

const postRequestSchema = z.union([verifyRequestSchema, uploadRequestSchema]);

const deleteQuerySchema = z.object({
  prefillId: z.string().min(1),
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function extractActorContext(request: Request): ActorContext | null {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const rolesHeader = request.headers.get("x-actor-roles") ?? "";

  if (tenantId.length === 0 || actorId.length === 0) {
    return null;
  }

  const roles = rolesHeader
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  return { tenantId, actorId, roles };
}

function handleError(error: unknown): Response {
  if (error instanceof OcrPrefillError) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  return jsonResponse({ error: "Internal server error", code: "INTERNAL_ERROR" }, 500);
}

async function parseJsonBody(
  request: Request
): Promise<{ readonly ok: true; readonly data: unknown } | { readonly ok: false }> {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

export async function GET(request: Request): Promise<Response> {
  const actor = extractActorContext(request);
  if (actor === null) {
    return jsonResponse({ error: "Missing x-tenant-id or x-actor-id header", code: "UNAUTHORIZED" }, 401);
  }

  const url = new URL(request.url);
  const prefillId = url.searchParams.get("prefillId");
  const formId = url.searchParams.get("formId") ?? undefined;

  try {
    if (prefillId !== null && prefillId.trim().length > 0) {
      const record = ocrPrefillService.getPrefillRecord(actor, prefillId.trim());
      return jsonResponse({ record }, 200);
    }
    const records = ocrPrefillService.listPrefillRecords(actor, formId);
    return jsonResponse({ records }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  const actor = extractActorContext(request);
  if (actor === null) {
    return jsonResponse({ error: "Missing x-tenant-id or x-actor-id header", code: "UNAUTHORIZED" }, 401);
  }

  const parsedJson = await parseJsonBody(request);
  if (!parsedJson.ok) {
    return jsonResponse({ error: "Request body must be valid JSON", code: "VALIDATION_ERROR" }, 400);
  }

  const validated = postRequestSchema.safeParse(parsedJson.data);
  if (!validated.success) {
    return jsonResponse(
      {
        error: "Invalid request payload",
        code: "VALIDATION_ERROR",
        issues: validated.error.issues,
      },
      400
    );
  }

  try {
    if (validated.data.action === "verify") {
      const verifyData = validated.data;
      const record = ocrPrefillService.verifyPrefillFields(actor, {
        prefillId: verifyData.prefillId,
        confirmedFields: verifyData.confirmedFields,
        ...(verifyData.corrections !== undefined ? { corrections: verifyData.corrections } : {}),
      });
      return jsonResponse({ record }, 200);
    }

    const uploadData = validated.data;
    const record = ocrPrefillService.processDocumentUpload(actor, {
      formId: uploadData.formId,
      template: uploadData.template,
      fileName: uploadData.fileName,
      mimeType: uploadData.mimeType,
      documentBase64: uploadData.documentBase64,
      ...(uploadData.ocrText !== undefined ? { ocrText: uploadData.ocrText } : {}),
      ...(uploadData.isBlurry !== undefined ? { isBlurry: uploadData.isBlurry } : {}),
      ...(uploadData.blurScore !== undefined ? { blurScore: uploadData.blurScore } : {}),
      ...(uploadData.fieldConfidences !== undefined ? { fieldConfidences: uploadData.fieldConfidences } : {}),
      ...(uploadData.fieldMappings !== undefined ? { fieldMappings: uploadData.fieldMappings } : {}),
    });
    return jsonResponse({ record }, 201);
  } catch (error) {
    return handleError(error);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const actor = extractActorContext(request);
  if (actor === null) {
    return jsonResponse({ error: "Missing x-tenant-id or x-actor-id header", code: "UNAUTHORIZED" }, 401);
  }

  const url = new URL(request.url);
  const queryResult = deleteQuerySchema.safeParse({
    prefillId: url.searchParams.get("prefillId") ?? "",
  });

  if (!queryResult.success) {
    return jsonResponse(
      {
        error: "prefillId query parameter is required",
        code: "VALIDATION_ERROR",
      },
      400
    );
  }

  try {
    const result = ocrPrefillService.deletePrefillRecord(actor, queryResult.data.prefillId);
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
