import { beforeEach, describe, expect, test } from "vitest";
import { resetDefaultEnterpriseSsoService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/sso-saml-oidc-scim-immutable-audit-log";

const VALID_PEM_CERT = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA7V5exampleKeyMaterial",
  "-----END CERTIFICATE-----",
].join("\n");

function postJson(payload: Record<string, unknown>): Request {
  return new Request(BASE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

describe("/api/v2/fmgmake/sso-saml-oidc-scim-immutable-audit-log route", () => {
  beforeEach(() => {
    resetDefaultEnterpriseSsoService();
  });

  test("GET returns R22-F27 ownership metadata, table model, and SLA summary", async () => {
    const response = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(response.status).toBe(200);

    const body: unknown = await response.json();
    expect(body).toMatchObject({
      ok: true,
      tableName: "fmgmake_enterprise_scim_sync_f27",
      cloudEventType: "com.meridian.r22.sso_saml_oidc_scim_immutable_audit_log.v1",
      ownership: {
        owner: "R22",
        ownershipCode: "OWN-19",
        featureId: "R22-F27",
      },
    });
  });

  test("POST register_idp validates and registers a SAML 2.0 IdP configuration", async () => {
    const response = await POST(
      postJson({
        action: "register_idp",
        actor: {
          actorId: "admin-1",
          actorTenantId: "tenant-alpha",
          roles: ["enterprise_admin"],
        },
        config: {
          protocol: "SAML_2_0",
          idpId: "idp-saml-prod",
          tenantId: "tenant-alpha",
          displayName: "Okta Prod",
          entityId: "https://idp.example.com/entity",
          ssoUrl: "https://idp.example.com/sso",
          x509Certificate: VALID_PEM_CERT,
          nameIdFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
        },
      })
    );

    expect(response.status).toBe(201);
    const body: unknown = await response.json();
    expect(body).toMatchObject({
      ok: true,
      record: { healthStatus: "HEALTHY" },
    });
  });

  test("POST scim_sync maps SCIM users/groups into ReBAC tuples within SLA", async () => {
    const actor = {
      actorId: "admin-1",
      actorTenantId: "tenant-alpha",
      roles: ["enterprise_admin"],
    };

    await POST(
      postJson({
        action: "register_idp",
        actor,
        config: {
          protocol: "OIDC",
          idpId: "idp-oidc-1",
          tenantId: "tenant-alpha",
          displayName: "Entra OIDC",
          issuer: "https://login.example.com/v2.0",
          clientId: "client-abc",
          authorizationEndpoint: "https://login.example.com/authorize",
          tokenEndpoint: "https://login.example.com/token",
          jwksUri: "https://login.example.com/keys",
          scopes: ["openid", "email"],
        },
      })
    );

    const syncResponse = await POST(
      postJson({
        action: "scim_sync",
        actor,
        sync: {
          tenantId: "tenant-alpha",
          idpId: "idp-oidc-1",
          batchId: "batch-route-1",
          simulatedPropagationMs: 15,
          users: [
            {
              externalId: "u-1",
              userName: "alice@example.com",
              active: true,
              email: "alice@example.com",
              roles: ["editor"],
            },
          ],
          groups: [
            {
              externalId: "g-1",
              displayName: "Core",
              rebacRelation: "member",
              resourceNamespace: "workspace",
              resourceObject: "tenant:tenant-alpha:workspace:core",
              memberExternalIds: ["u-1"],
            },
          ],
        },
      })
    );

    expect(syncResponse.status).toBe(200);
    const body: unknown = await syncResponse.json();
    expect(body).toMatchObject({
      ok: true,
      committed: true,
      tableName: "fmgmake_enterprise_scim_sync_f27",
      tuplesWritten: 2,
      slaCompliant: true,
    });
  });

  test("POST set_idp_health + evaluate_assertion enforces [SES-2] fail-closed on degraded IdP", async () => {
    const actor = {
      actorId: "admin-1",
      actorTenantId: "tenant-alpha",
      roles: ["enterprise_admin"],
    };

    await POST(
      postJson({
        action: "register_idp",
        actor,
        config: {
          protocol: "SAML_2_0",
          idpId: "idp-1",
          tenantId: "tenant-alpha",
          displayName: "SAML IdP",
          entityId: "https://idp.example.com/entity",
          ssoUrl: "https://idp.example.com/sso",
          x509Certificate: VALID_PEM_CERT,
          nameIdFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
        },
      })
    );

    const healthResponse = await POST(
      postJson({
        action: "set_idp_health",
        actor,
        tenantId: "tenant-alpha",
        idpId: "idp-1",
        healthStatus: "DEGRADED",
        reason: "IdP signing endpoint unreachable",
      })
    );
    expect(healthResponse.status).toBe(200);

    const evalResponse = await POST(
      postJson({
        action: "evaluate_assertion",
        actor,
        assertion: {
          tenantId: "tenant-alpha",
          idpId: "idp-1",
          subjectId: "u-1",
          assertionId: "assert-1",
          issuedAtIso: "2026-12-17T18:10:00.000Z",
        },
      })
    );
    expect(evalResponse.status).toBe(403);
    const body: unknown = await evalResponse.json();
    expect(body).toMatchObject({
      allowed: false,
      fallbackMode: "FAIL_CLOSED",
      healthStatus: "DEGRADED",
    });
  });

  test("POST verify_audit verifies immutable audit chain after route operations", async () => {
    const actor = {
      actorId: "admin-1",
      actorTenantId: "tenant-alpha",
      roles: ["enterprise_admin"],
    };

    await POST(
      postJson({
        action: "register_idp",
        actor,
        config: {
          protocol: "SAML_2_0",
          idpId: "idp-audit",
          tenantId: "tenant-alpha",
          displayName: "Audit IdP",
          entityId: "https://idp.example.com/entity",
          ssoUrl: "https://idp.example.com/sso",
          x509Certificate: VALID_PEM_CERT,
          nameIdFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
        },
      })
    );

    const verifyResponse = await POST(
      postJson({
        action: "verify_audit",
        actor,
        tenantId: "tenant-alpha",
      })
    );

    expect(verifyResponse.status).toBe(200);
    const body: unknown = await verifyResponse.json();
    expect(body).toMatchObject({
      valid: true,
      tenantId: "tenant-alpha",
      checkedCount: 1,
    });
  });

  test("POST enforces [SES-1] tenant isolation and rejects unknown actions", async () => {
    const crossTenantResponse = await POST(
      postJson({
        action: "register_idp",
        actor: {
          actorId: "intruder",
          actorTenantId: "tenant-beta",
          roles: ["admin"],
        },
        config: {
          protocol: "SAML_2_0",
          idpId: "idp-1",
          tenantId: "tenant-alpha",
          displayName: "Target IdP",
          entityId: "https://idp.example.com/entity",
          ssoUrl: "https://idp.example.com/sso",
          x509Certificate: VALID_PEM_CERT,
          nameIdFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
        },
      })
    );
    expect(crossTenantResponse.status).toBe(403);

    const unknownActionResponse = await POST(
      postJson({
        action: "unsupported_op",
        actor: {
          actorId: "admin-1",
          actorTenantId: "tenant-alpha",
          roles: ["admin"],
        },
      })
    );
    expect(unknownActionResponse.status).toBe(400);
  });
});
