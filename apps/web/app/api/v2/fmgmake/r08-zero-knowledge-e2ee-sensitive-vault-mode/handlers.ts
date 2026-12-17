import {
  type CipherSuite,
  type RebacPermission,
  type RebacRelation,
  type VaultOperationResult,
  type WrappedDekMetadata,
  ZeroKnowledgeE2eeVaultService,
} from "../../../../../../../security/e2ee/index";

const service = new ZeroKnowledgeE2eeVaultService();

export function getE2eeVaultService(): ZeroKnowledgeE2eeVaultService {
  return service;
}

export function resetE2eeVaultService(): void {
  service.reset();
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRebacPermission(value: unknown): value is RebacPermission {
  return (
    value === "vault:read_envelope" ||
    value === "vault:decrypt_metadata" ||
    value === "vault:write_envelope" ||
    value === "vault:rotate_key" ||
    value === "vault:revoke"
  );
}

function isRebacRelation(value: unknown): value is RebacRelation {
  return (
    value === "owner" ||
    value === "vault_admin" ||
    value === "editor" ||
    value === "decryptor" ||
    value === "viewer"
  );
}

function isCipherSuite(value: unknown): value is CipherSuite {
  return value === "AES-256-GCM" || value === "XCHACHA20-POLY1305";
}

function mapCodeToHttpStatus(code: VaultOperationResult<unknown>["code"], successStatus = 200): number {
  switch (code) {
    case "OK":
      return successStatus;
    case "INVALID_INPUT":
    case "PLAINTEXT_REJECTED":
      return 400;
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT":
      return 409;
    case "VAULT_REVOKED":
      return 410;
  }
}

function parseEnvelope(raw: unknown): WrappedDekMetadata | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const cipherSuite = raw["cipherSuite"];
  if (!isCipherSuite(cipherSuite)) {
    return undefined;
  }
  const keyVersion = raw["keyVersion"];
  const ciphertextByteLength = raw["ciphertextByteLength"];
  if (typeof keyVersion !== "number" || typeof ciphertextByteLength !== "number") {
    return undefined;
  }

  return {
    ...raw,
    kekKeyId: asString(raw["kekKeyId"]),
    wrappedDekCiphertext: asString(raw["wrappedDekCiphertext"]),
    keyVersion,
    cipherSuite,
    ivHex: asString(raw["ivHex"]),
    authTagHex: asString(raw["authTagHex"]),
    ciphertextSha256: asString(raw["ciphertextSha256"]),
    ciphertextByteLength,
  };
}

function resolvePermission(raw: unknown): RebacPermission {
  return isRebacPermission(raw) ? raw : "vault:decrypt_metadata";
}

function handleGetAction(params: {
  action: string;
  organizationId: string;
  vaultId: string;
  actorId: string;
  permissionParam: string | null;
}): Response {
  const { action, organizationId, vaultId, actorId, permissionParam } = params;
  switch (action) {
    case "status": {
      const vaults = service.listVaults(organizationId);
      const auditChain = service.verifyAuditLedger(organizationId);
      return jsonResponse(
        {
          ok: true,
          code: "OK",
          adapter: service.getAdapterMetadata(),
          organizationId,
          vaultCount: vaults.length,
          vaults,
          auditChain,
        },
        200
      );
    }
    case "audit": {
      const entries = service.getAuditLedger(organizationId, vaultId.length > 0 ? vaultId : undefined);
      return jsonResponse({ ok: true, code: "OK", organizationId, entries }, 200);
    }
    case "verify_audit": {
      const verification = service.verifyAuditLedger(organizationId);
      return jsonResponse(
        { ok: verification.valid, code: verification.valid ? "OK" : "CONFLICT", verification },
        verification.valid ? 200 : 409
      );
    }
    case "check_permission": {
      const rebac = service.checkPermission({
        organizationId,
        vaultId,
        subjectId: actorId,
        permission: resolvePermission(permissionParam),
      });
      return jsonResponse(
        { ok: rebac.allowed, code: rebac.allowed ? "OK" : "FORBIDDEN", rebac },
        rebac.allowed ? 200 : 403
      );
    }
    case "vault": {
      const result = service.accessVaultEnvelope({
        organizationId,
        vaultId,
        actorId,
        permission: resolvePermission(permissionParam),
      });
      return jsonResponse(result, mapCodeToHttpStatus(result.code));
    }
    default:
      return jsonResponse(
        { ok: false, code: "INVALID_INPUT", message: `Unsupported GET action '${action}'` },
        400
      );
  }
}

export async function handleGetVaultState(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organizationId") ?? "";
  if (organizationId.trim().length === 0) {
    return jsonResponse(
      {
        ok: false,
        code: "INVALID_INPUT",
        message: "Fail-closed: organizationId query parameter is required",
      },
      400
    );
  }

  return handleGetAction({
    action: url.searchParams.get("action") ?? "status",
    organizationId,
    vaultId: url.searchParams.get("vaultId") ?? "",
    actorId: url.searchParams.get("actorId") ?? "",
    permissionParam: url.searchParams.get("permission"),
  });
}

function parseInitialRelations(
  raw: unknown
): Array<{ readonly subjectId: string; readonly relation: RebacRelation }> {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: Array<{ readonly subjectId: string; readonly relation: RebacRelation }> = [];
  for (const item of raw) {
    if (isRecord(item) && typeof item["subjectId"] === "string" && isRebacRelation(item["relation"])) {
      result.push({ subjectId: item["subjectId"], relation: item["relation"] });
    }
  }
  return result;
}

function handleStoreEnvelopeAction(
  parsedBody: Record<string, unknown>,
  organizationId: string,
  vaultId: string,
  actorId: string
): Response {
  const envelope = parseEnvelope(parsedBody["envelope"]);
  if (envelope === undefined) {
    return jsonResponse(
      { ok: false, code: "INVALID_INPUT", message: "Valid wrapped DEK envelope metadata is required" },
      400
    );
  }
  const result = service.storeVaultEnvelope({
    ...parsedBody,
    organizationId,
    vaultId,
    actorId,
    resourceName: asString(parsedBody["resourceName"]),
    envelope,
    initialRelations: parseInitialRelations(parsedBody["initialRelations"]),
  });
  return jsonResponse(result, mapCodeToHttpStatus(result.code, 201));
}

function handleRelationAction(
  action: "grant_relation" | "revoke_relation",
  parsedBody: Record<string, unknown>,
  organizationId: string,
  vaultId: string,
  actorId: string
): Response {
  const rawRelation = parsedBody["relation"];
  if (!isRebacRelation(rawRelation)) {
    return jsonResponse(
      { ok: false, code: "INVALID_INPUT", message: "Valid ReBAC relation is required" },
      400
    );
  }
  const input = {
    organizationId,
    vaultId,
    actorId,
    subjectId: asString(parsedBody["subjectId"]),
    relation: rawRelation,
  };
  const result = action === "grant_relation" ? service.grantRelation(input) : service.revokeRelation(input);
  return jsonResponse(result, mapCodeToHttpStatus(result.code));
}

function dispatchPostAction(
  action: string,
  parsedBody: Record<string, unknown>,
  organizationId: string,
  vaultId: string,
  actorId: string
): Response {
  switch (action) {
    case "store_envelope":
      return handleStoreEnvelopeAction(parsedBody, organizationId, vaultId, actorId);
    case "access_envelope": {
      const result = service.accessVaultEnvelope({
        organizationId,
        vaultId,
        actorId,
        permission: resolvePermission(parsedBody["permission"]),
      });
      return jsonResponse(result, mapCodeToHttpStatus(result.code));
    }
    case "grant_relation":
    case "revoke_relation":
      return handleRelationAction(action, parsedBody, organizationId, vaultId, actorId);
    case "rotate_key": {
      const result = service.rotateVaultKey({
        ...parsedBody,
        organizationId,
        vaultId,
        actorId,
        newKekKeyId: asString(parsedBody["newKekKeyId"]),
        newWrappedDekCiphertext: asString(parsedBody["newWrappedDekCiphertext"]),
        newIvHex: asString(parsedBody["newIvHex"]),
        newAuthTagHex: asString(parsedBody["newAuthTagHex"]),
        newCiphertextSha256: asString(parsedBody["newCiphertextSha256"]),
        reason: asString(parsedBody["reason"]),
      });
      return jsonResponse(result, mapCodeToHttpStatus(result.code));
    }
    case "revoke_vault": {
      const result = service.revokeVault({
        organizationId,
        vaultId,
        actorId,
        reason: asString(parsedBody["reason"]),
      });
      return jsonResponse(result, mapCodeToHttpStatus(result.code));
    }
    case "check_permission": {
      const rebac = service.checkPermission({
        organizationId,
        vaultId,
        subjectId: asString(parsedBody["subjectId"]) || actorId,
        permission: resolvePermission(parsedBody["permission"]),
      });
      return jsonResponse(
        { ok: rebac.allowed, code: rebac.allowed ? "OK" : "FORBIDDEN", rebac },
        rebac.allowed ? 200 : 403
      );
    }
    default:
      return jsonResponse(
        { ok: false, code: "INVALID_INPUT", message: `Unsupported POST action '${action}'` },
        400
      );
  }
}

export async function handlePostVaultOperation(request: Request): Promise<Response> {
  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse(
      { ok: false, code: "INVALID_INPUT", message: "Request body must be valid JSON" },
      400
    );
  }

  if (!isRecord(parsedBody)) {
    return jsonResponse(
      { ok: false, code: "INVALID_INPUT", message: "Request body must be a JSON object" },
      400
    );
  }

  const organizationId = asString(parsedBody["organizationId"]);
  if (organizationId.trim().length === 0) {
    return jsonResponse(
      { ok: false, code: "INVALID_INPUT", message: "Fail-closed: organizationId is required" },
      400
    );
  }

  return dispatchPostAction(
    asString(parsedBody["action"]),
    parsedBody,
    organizationId,
    asString(parsedBody["vaultId"]),
    asString(parsedBody["actorId"])
  );
}
