import { z } from "zod";
import {
  CONTRACT_ID,
  CONTRACT_TIER,
  DesktopServiceError,
  FEATURE_ID,
  STORAGE_MODEL,
  standaloneDesktopService,
} from "../../../../../../../core/standalone-desktop";
import type { ActorContext, StandaloneDesktopService } from "../../../../../../../core/standalone-desktop";

const DesktopPlatformSchema = z.enum(["win11", "macos14", "ubuntu24"]);
const UpdateChannelSchema = z.enum(["stable", "canary", "airgapped"]);
const DeploymentRoleSchema = z.enum(["field_research", "clinical_kiosk"]);

const EnrollDeviceActionSchema = z.object({
  action: z.literal("enroll_device"),
  tenantId: z.string().min(1).optional(),
  deviceId: z.string().min(1).max(128).optional(),
  label: z.string().min(1).max(160),
  platform: DesktopPlatformSchema,
  tauriVersion: z.string().min(1).max(32).optional(),
  appVersion: z.string().min(1).max(64),
  updateChannel: UpdateChannelSchema,
  deploymentRole: DeploymentRoleSchema,
  coldLaunchMs: z.number().nonnegative(),
  idleRamMb: z.number().nonnegative(),
  keyRotationDays: z.number().int().min(1).max(365).optional(),
  whisperModel: z.string().min(1).max(64).optional(),
  pendingRecordings: z.number().int().nonnegative().optional(),
  queuedAudioSeconds: z.number().nonnegative().optional(),
});

const VerifyReleaseActionSchema = z.object({
  action: z.literal("verify_release"),
  tenantId: z.string().min(1).optional(),
  platform: DesktopPlatformSchema,
  channel: UpdateChannelSchema,
  version: z.string().min(1).max(64),
  signatureDigest: z.string().min(1).max(128),
  notarized: z.boolean(),
});

const SyncVaultCheckpointActionSchema = z.object({
  action: z.literal("sync_vault_checkpoint"),
  tenantId: z.string().min(1).optional(),
  deviceId: z.string().min(1).max(128),
  rotateVaultKey: z.boolean().optional(),
  processedRecordingsDelta: z.number().int().nonnegative().optional(),
  failedRecordingsDelta: z.number().int().nonnegative().optional(),
  pendingRecordings: z.number().int().nonnegative().optional(),
  queuedAudioSeconds: z.number().nonnegative().optional(),
  coldLaunchMs: z.number().nonnegative().optional(),
  idleRamMb: z.number().nonnegative().optional(),
});

const SetDegradedModeActionSchema = z.object({
  action: z.literal("set_degraded_mode"),
  tenantId: z.string().min(1).optional(),
  enabled: z.boolean(),
  reason: z.string().min(1).max(300),
});

const PostBodySchema = z.discriminatedUnion("action", [
  EnrollDeviceActionSchema,
  VerifyReleaseActionSchema,
  SyncVaultCheckpointActionSchema,
  SetDegradedModeActionSchema,
]);

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-feature-id": FEATURE_ID,
      "x-contract-tier": CONTRACT_TIER,
    },
  });
}

function extractActorContext(request: Request): ActorContext {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  if (actorId.length === 0 || tenantId.length === 0 || roles.length === 0) {
    throw new DesktopServiceError(
      "UNAUTHORIZED",
      401,
      "Missing required SES-1 headers: x-actor-id, x-tenant-id, x-actor-roles"
    );
  }

  return { actorId, tenantId, roles };
}

function handleError(error: unknown): Response {
  if (error instanceof DesktopServiceError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
        featureId: FEATURE_ID,
        contractTier: CONTRACT_TIER,
        contractId: CONTRACT_ID,
      },
      error.statusCode
    );
  }
  return jsonResponse(
    {
      error: "Unexpected standalone desktop application error",
      code: "INTERNAL_ERROR",
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
    },
    500
  );
}

export function handleGet(
  request: Request,
  service: StandaloneDesktopService = standaloneDesktopService
): Response {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const tenantId = url.searchParams.get("tenantId") ?? undefined;
    const deviceId = url.searchParams.get("deviceId") ?? undefined;
    const snapshot = service.getOverview(actor, { tenantId, deviceId });
    return jsonResponse(snapshot, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  service: StandaloneDesktopService = standaloneDesktopService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse(
        {
          error: "Request body must be valid JSON",
          code: "VALIDATION_ERROR",
          featureId: FEATURE_ID,
        },
        400
      );
    }

    const parsed = PostBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid request payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
          featureId: FEATURE_ID,
        },
        400
      );
    }

    const payload = parsed.data;
    if (payload.tenantId !== undefined && payload.tenantId !== actor.tenantId) {
      throw new DesktopServiceError("FORBIDDEN", 403, "Cross-tenant write denied by SES-1 ReBAC policy");
    }

    switch (payload.action) {
      case "enroll_device": {
        const result = service.enrollDevice(actor, payload);
        return jsonResponse(
          {
            featureId: FEATURE_ID,
            contractTier: CONTRACT_TIER,
            storageModel: STORAGE_MODEL,
            action: payload.action,
            device: result.device,
            event: result.event,
          },
          201
        );
      }
      case "verify_release": {
        const result = service.verifyRelease(actor, payload);
        return jsonResponse(
          {
            featureId: FEATURE_ID,
            contractTier: CONTRACT_TIER,
            action: payload.action,
            verification: result.verification,
            event: result.event,
          },
          200
        );
      }
      case "sync_vault_checkpoint": {
        const result = service.syncVaultCheckpoint(actor, payload);
        return jsonResponse(
          {
            featureId: FEATURE_ID,
            contractTier: CONTRACT_TIER,
            action: payload.action,
            device: result.device,
            event: result.event,
          },
          200
        );
      }
      case "set_degraded_mode": {
        const result = service.setDegradedMode(actor, payload);
        return jsonResponse(
          {
            featureId: FEATURE_ID,
            contractTier: CONTRACT_TIER,
            action: payload.action,
            degradedMode: result.degradedMode,
            affectedDevices: result.affectedDevices,
            event: result.event,
          },
          200
        );
      }
    }
  } catch (error) {
    return handleError(error);
  }
}

export function handleDelete(
  request: Request,
  service: StandaloneDesktopService = standaloneDesktopService
): Response {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const deviceId = url.searchParams.get("deviceId")?.trim() ?? "";

    if (deviceId.length === 0) {
      return jsonResponse(
        {
          error: "Missing required query parameter: deviceId",
          code: "VALIDATION_ERROR",
          featureId: FEATURE_ID,
        },
        400
      );
    }

    const result = service.decommissionDevice(actor, deviceId);
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        contractTier: CONTRACT_TIER,
        storageModel: STORAGE_MODEL,
        decommissioned: true,
        device: result.device,
        event: result.event,
      },
      200
    );
  } catch (error) {
    return handleError(error);
  }
}
