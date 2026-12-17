import { beforeEach, describe, expect, test } from "vitest";
import { resetE2eeVaultService } from "./handlers";
import { GET, POST } from "./route";

const ROUTE_URL = "https://meridian.local/api/v2/fmgmake/r08-zero-knowledge-e2ee-sensitive-vault-mode";

const VALID_ENVELOPE = {
  kekKeyId: "kms-tenant-a-v1",
  wrappedDekCiphertext: "d3JhcHBlZC1kZWstY2lwaGVydGV4dC12MS16ZXJvLWtub3dsZWRnZQ==",
  keyVersion: 1,
  cipherSuite: "AES-256-GCM",
  ivHex: "a1b2c3d4e5f60718293a4b5c",
  authTagHex: "0123456789abcdef0123456789abcdef",
  ciphertextSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ciphertextByteLength: 2048,
};

function createPostRequest(body: Record<string, unknown>): Request {
  return new Request(ROUTE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("API Route /api/v2/fmgmake/r08-zero-knowledge-e2ee-sensitive-vault-mode", () => {
  beforeEach(() => {
    resetE2eeVaultService();
  });

  test("GET fails closed with 400 when organizationId is omitted", async () => {
    const response = await GET(new Request(ROUTE_URL));
    const json = (await response.json()) as { ok: boolean; code: string };

    expect(response.status).toBe(400);
    expect(json.ok).toBe(false);
    expect(json.code).toBe("INVALID_INPUT");
  });

  test("POST store_envelope creates vault with 201 and GET returns tenant status", async () => {
    const postRes = await POST(
      createPostRequest({
        action: "store_envelope",
        organizationId: "org-100",
        vaultId: "vault-100",
        actorId: "user-admin",
        resourceName: "sensitive-financial-docs",
        envelope: VALID_ENVELOPE,
      })
    );
    const postJson = (await postRes.json()) as {
      ok: boolean;
      cloudEvent: { type: string };
      auditEntry: { tableName: string };
    };

    expect(postRes.status).toBe(201);
    expect(postJson.ok).toBe(true);
    expect(postJson.cloudEvent.type).toBe("com.meridian.r22.r08_zero_knowledge_e2ee_sensitive_vault_mode.v1");
    expect(postJson.auditEntry.tableName).toBe("fmgmake_security_audit_ledger_f18");

    const getRes = await GET(new Request(`${ROUTE_URL}?organizationId=org-100&action=status`));
    const getJson = (await getRes.json()) as {
      ok: boolean;
      vaultCount: number;
      vaults: unknown[];
      adapter: { ownershipId: string; contract: string };
    };

    expect(getRes.status).toBe(200);
    expect(getJson.ok).toBe(true);
    expect(getJson.vaultCount).toBe(1);
    expect(getJson.vaults).toHaveLength(1);
    expect(getJson.adapter.ownershipId).toBe("OWN-19");
    expect(getJson.adapter.contract).toBe("contracts.auth.rebac.grpc.v1");
  });

  test("POST store_envelope rejects plaintext key payloads with 400", async () => {
    const response = await POST(
      createPostRequest({
        action: "store_envelope",
        organizationId: "org-100",
        vaultId: "vault-bad",
        actorId: "user-admin",
        resourceName: "unsafe-vault",
        envelope: {
          ...VALID_ENVELOPE,
          plaintextKey: "LEAKED_KEY_MATERIAL",
        },
      })
    );
    const json = (await response.json()) as { ok: boolean; code: string };

    expect(response.status).toBe(400);
    expect(json.ok).toBe(false);
    expect(json.code).toBe("PLAINTEXT_REJECTED");
  });

  test("POST access_envelope enforces ReBAC authorization and tenant isolation", async () => {
    await POST(
      createPostRequest({
        action: "store_envelope",
        organizationId: "org-100",
        vaultId: "vault-200",
        actorId: "owner-a",
        resourceName: "vault-200",
        envelope: VALID_ENVELOPE,
      })
    );

    const unauthorized = await POST(
      createPostRequest({
        action: "access_envelope",
        organizationId: "org-100",
        vaultId: "vault-200",
        actorId: "intruder-b",
      })
    );
    expect(unauthorized.status).toBe(403);

    const crossTenant = await POST(
      createPostRequest({
        action: "access_envelope",
        organizationId: "org-999",
        vaultId: "vault-200",
        actorId: "owner-a",
      })
    );
    expect(crossTenant.status).toBe(404);

    const authorized = await POST(
      createPostRequest({
        action: "access_envelope",
        organizationId: "org-100",
        vaultId: "vault-200",
        actorId: "owner-a",
      })
    );
    const authJson = (await authorized.json()) as {
      ok: boolean;
      rebac: { allowed: boolean; withinSla: boolean };
    };
    expect(authorized.status).toBe(200);
    expect(authJson.ok).toBe(true);
    expect(authJson.rebac.allowed).toBe(true);
    expect(authJson.rebac.withinSla).toBe(true);
  });

  test("POST rotate_key and revoke_vault enforce lifecycle transitions and 410 after revocation", async () => {
    await POST(
      createPostRequest({
        action: "store_envelope",
        organizationId: "org-100",
        vaultId: "vault-lifecycle",
        actorId: "owner-a",
        resourceName: "lifecycle-vault",
        envelope: VALID_ENVELOPE,
      })
    );

    const rotateRes = await POST(
      createPostRequest({
        action: "rotate_key",
        organizationId: "org-100",
        vaultId: "vault-lifecycle",
        actorId: "owner-a",
        newKekKeyId: "kms-tenant-a-v2",
        newWrappedDekCiphertext: "cm90YXRlZC1kZWstY2lwaGVydGV4dC12Mi1zZWN1cmU=",
        newIvHex: "11223344556677889900aabb",
        newAuthTagHex: "fedcba9876543210fedcba9876543210",
        newCiphertextSha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
        reason: "scheduled key rotation",
      })
    );
    const rotateJson = (await rotateRes.json()) as {
      ok: boolean;
      data: { envelope: { keyVersion: number } };
    };
    expect(rotateRes.status).toBe(200);
    expect(rotateJson.ok).toBe(true);
    expect(rotateJson.data.envelope.keyVersion).toBe(2);

    const revokeRes = await POST(
      createPostRequest({
        action: "revoke_vault",
        organizationId: "org-100",
        vaultId: "vault-lifecycle",
        actorId: "owner-a",
        reason: "compromise containment",
      })
    );
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await POST(
      createPostRequest({
        action: "access_envelope",
        organizationId: "org-100",
        vaultId: "vault-lifecycle",
        actorId: "owner-a",
      })
    );
    const afterRevokeJson = (await afterRevoke.json()) as {
      ok: boolean;
      code: string;
    };
    expect(afterRevoke.status).toBe(410);
    expect(afterRevokeJson.ok).toBe(false);
    expect(afterRevokeJson.code).toBe("VAULT_REVOKED");
  });

  test("GET verify_audit validates immutable hash-chained security audit ledger", async () => {
    await POST(
      createPostRequest({
        action: "store_envelope",
        organizationId: "org-audit",
        vaultId: "vault-a1",
        actorId: "owner-a",
        resourceName: "audited",
        envelope: VALID_ENVELOPE,
      })
    );
    await POST(
      createPostRequest({
        action: "access_envelope",
        organizationId: "org-audit",
        vaultId: "vault-a1",
        actorId: "owner-a",
      })
    );

    const verifyRes = await GET(new Request(`${ROUTE_URL}?organizationId=org-audit&action=verify_audit`));
    const verifyJson = (await verifyRes.json()) as {
      ok: boolean;
      verification: { valid: boolean; checkedEntries: number; tableName: string };
    };

    expect(verifyRes.status).toBe(200);
    expect(verifyJson.ok).toBe(true);
    expect(verifyJson.verification.valid).toBe(true);
    expect(verifyJson.verification.checkedEntries).toBe(2);
    expect(verifyJson.verification.tableName).toBe("fmgmake_security_audit_ledger_f18");
  });
});
