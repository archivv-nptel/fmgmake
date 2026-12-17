import { describe, expect, test } from "vitest";
import {
  type ActorContext,
  InMemoryEnterpriseSsoRepository,
  type OidcIdpConfig,
  R22_F27_CLOUDEVENT_TYPE,
  R22_F27_OWNERSHIP,
  SCIM_PROPAGATION_SLA_MS,
  SCIM_SYNC_TABLE_NAME,
  type SamlIdpConfig,
  createEnterpriseSsoService,
} from "./index";

const VALID_PEM_CERT = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA7V5exampleKeyMaterial",
  "-----END CERTIFICATE-----",
].join("\n");

function makeActor(tenantId: string, actorId = "admin-1"): ActorContext {
  return {
    actorId,
    actorTenantId: tenantId,
    roles: ["enterprise_admin"],
  };
}

function makeValidSamlConfig(tenantId = "tenant-a", idpId = "idp-saml-1"): SamlIdpConfig {
  return {
    protocol: "SAML_2_0",
    idpId,
    tenantId,
    displayName: "Okta SAML Prod",
    entityId: "https://idp.example.com/saml/metadata",
    ssoUrl: "https://idp.example.com/saml/sso",
    sloUrl: "https://idp.example.com/saml/slo",
    x509Certificate: VALID_PEM_CERT,
    nameIdFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
    clockSkewSeconds: 60,
  };
}

function makeValidOidcConfig(tenantId = "tenant-a", idpId = "idp-oidc-1"): OidcIdpConfig {
  return {
    protocol: "OIDC",
    idpId,
    tenantId,
    displayName: "Entra OIDC Prod",
    issuer: "https://login.example.com/tenant-a/v2.0",
    clientId: "client-12345",
    authorizationEndpoint: "https://login.example.com/oauth2/v2.0/authorize",
    tokenEndpoint: "https://login.example.com/oauth2/v2.0/token",
    jwksUri: "https://login.example.com/discovery/v2.0/keys",
    scopes: ["openid", "profile", "email"],
  };
}

describe("R22-F27 Enterprise SSO, SCIM-to-ReBAC & Immutable Audit Log", () => {
  test("exposes canonical R22-F27 ownership and table constants", () => {
    expect(R22_F27_OWNERSHIP.owner).toBe("R22");
    expect(R22_F27_OWNERSHIP.ownershipCode).toBe("OWN-19");
    expect(R22_F27_OWNERSHIP.contract).toBe("contracts.auth.rebac.grpc.v1");
    expect(SCIM_SYNC_TABLE_NAME).toBe("fmgmake_enterprise_scim_sync_f27");
    expect(R22_F27_CLOUDEVENT_TYPE).toBe("com.meridian.r22.sso_saml_oidc_scim_immutable_audit_log.v1");
  });

  test("validates and registers a valid SAML 2.0 IdP configuration", () => {
    const service = createEnterpriseSsoService();
    const result = service.registerIdpConfig(makeActor("tenant-a"), makeValidSamlConfig("tenant-a"));

    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.record?.healthStatus).toBe("HEALTHY");
    expect(result.auditEntryHash).toBeDefined();
    expect(result.cloudEventId).toBeDefined();
  });

  test("rejects invalid SAML 2.0 configuration with non-HTTPS endpoints and bad PEM", () => {
    const service = createEnterpriseSsoService();
    const badConfig: SamlIdpConfig = {
      ...makeValidSamlConfig("tenant-a"),
      entityId: "http://insecure.example.com/entity",
      ssoUrl: "http://insecure.example.com/sso",
      x509Certificate: "not-a-pem-cert",
    };

    const result = service.registerIdpConfig(makeActor("tenant-a"), badConfig);
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("INVALID_IDP_CONFIG");
    expect(result.errors).toHaveLength(3);
  });

  test("validates and registers a valid OIDC IdP configuration", () => {
    const service = createEnterpriseSsoService();
    const result = service.registerIdpConfig(makeActor("tenant-a"), makeValidOidcConfig("tenant-a"));

    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.warnings).toHaveLength(0);
  });

  test("rejects OIDC configuration missing openid scope or HTTPS jwksUri", () => {
    const service = createEnterpriseSsoService();
    const badOidc: OidcIdpConfig = {
      ...makeValidOidcConfig("tenant-a"),
      jwksUri: "http://insecure.example.com/jwks",
      scopes: ["profile"],
    };

    const result = service.registerIdpConfig(makeActor("tenant-a"), badOidc);
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("INVALID_IDP_CONFIG");
    expect(result.errors).toHaveLength(2);
    expect(result.warnings).toHaveLength(1);
  });

  test("[SES-1] enforces ReBAC tenant isolation on cross-tenant IdP registration", () => {
    const service = createEnterpriseSsoService();
    const result = service.registerIdpConfig(
      makeActor("tenant-b", "intruder-1"),
      makeValidSamlConfig("tenant-a")
    );

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("TENANT_ISOLATION_VIOLATION");
    expect(result.auditEntryHash).toBeDefined();
  });

  test("maps SCIM 2.0 users and groups atomically into fmgmake_enterprise_scim_sync_f27 ReBAC tuples", () => {
    const service = createEnterpriseSsoService();
    const actor = makeActor("tenant-a");
    service.registerIdpConfig(actor, makeValidSamlConfig("tenant-a", "idp-1"));

    const syncResult = service.syncScimToRebac(actor, {
      tenantId: "tenant-a",
      idpId: "idp-1",
      batchId: "batch-001",
      simulatedPropagationMs: 12,
      users: [
        {
          externalId: "u-1",
          userName: "alice@example.com",
          active: true,
          email: "alice@example.com",
          roles: ["editor", "auditor"],
        },
        {
          externalId: "u-2",
          userName: "bob@example.com",
          active: false,
          email: "bob@example.com",
          roles: ["editor"],
        },
      ],
      groups: [
        {
          externalId: "g-eng",
          displayName: "Engineering",
          rebacRelation: "member",
          resourceNamespace: "workspace",
          resourceObject: "tenant:tenant-a:workspace:eng",
          memberExternalIds: ["u-1", "u-2"],
        },
      ],
    });

    expect(syncResult.ok).toBe(true);
    expect(syncResult.committed).toBe(true);
    expect(syncResult.tableName).toBe("fmgmake_enterprise_scim_sync_f27");
    expect(syncResult.tuplesWritten).toBe(3);
    expect(syncResult.slaCompliant).toBe(true);

    const tuplesResponse = service.listTenantTuples(actor, "tenant-a");
    expect(tuplesResponse.ok).toBe(true);
    if (tuplesResponse.ok) {
      expect(tuplesResponse.tuples).toHaveLength(3);
    }
  });

  test("rolls back SCIM sync atomically when a group violates [SES-1] tenant namespace", () => {
    const service = createEnterpriseSsoService();
    const actor = makeActor("tenant-a");
    service.registerIdpConfig(actor, makeValidSamlConfig("tenant-a", "idp-1"));

    service.syncScimToRebac(actor, {
      tenantId: "tenant-a",
      idpId: "idp-1",
      batchId: "batch-good",
      simulatedPropagationMs: 8,
      users: [
        {
          externalId: "u-1",
          userName: "alice@example.com",
          active: true,
          email: "alice@example.com",
          roles: ["viewer"],
        },
      ],
      groups: [],
    });

    const failedSync = service.syncScimToRebac(actor, {
      tenantId: "tenant-a",
      idpId: "idp-1",
      batchId: "batch-bad",
      simulatedPropagationMs: 9,
      users: [
        {
          externalId: "u-1",
          userName: "alice@example.com",
          active: true,
          email: "alice@example.com",
          roles: ["admin"],
        },
      ],
      groups: [
        {
          externalId: "g-cross",
          displayName: "Cross Tenant Group",
          rebacRelation: "owner",
          resourceNamespace: "workspace",
          resourceObject: "tenant:tenant-b:workspace:secret",
          memberExternalIds: ["u-1"],
        },
      ],
    });

    expect(failedSync.ok).toBe(false);
    expect(failedSync.committed).toBe(false);
    expect(failedSync.errorCode).toBe("SCIM_BATCH_VALIDATION_FAILED");
    expect(failedSync.activeTupleCount).toBe(1);
  });

  test("revokes ReBAC tuples atomically when a SCIM user is deactivated", () => {
    const service = createEnterpriseSsoService();
    const actor = makeActor("tenant-a");
    service.registerIdpConfig(actor, makeValidSamlConfig("tenant-a", "idp-1"));

    service.syncScimToRebac(actor, {
      tenantId: "tenant-a",
      idpId: "idp-1",
      batchId: "batch-1",
      simulatedPropagationMs: 10,
      users: [
        {
          externalId: "u-1",
          userName: "alice@example.com",
          active: true,
          email: "alice@example.com",
          roles: ["editor"],
        },
      ],
      groups: [],
    });

    const revokeResult = service.syncScimToRebac(actor, {
      tenantId: "tenant-a",
      idpId: "idp-1",
      batchId: "batch-2",
      simulatedPropagationMs: 11,
      users: [
        {
          externalId: "u-1",
          userName: "alice@example.com",
          active: false,
          email: "alice@example.com",
          roles: ["editor"],
        },
      ],
      groups: [],
    });

    expect(revokeResult.ok).toBe(true);
    expect(revokeResult.tuplesWritten).toBe(0);
    expect(revokeResult.tuplesRevoked).toBe(1);
    expect(revokeResult.activeTupleCount).toBe(0);
  });

  test("[SES-2] allows assertions on healthy IdP and fails closed on degraded IdP", () => {
    const service = createEnterpriseSsoService();
    const actor = makeActor("tenant-a");
    service.registerIdpConfig(actor, makeValidSamlConfig("tenant-a", "idp-1"));

    const healthyCheck = service.evaluateIdpAssertion(actor, {
      tenantId: "tenant-a",
      idpId: "idp-1",
      subjectId: "u-1",
      assertionId: "assert-001",
      issuedAtIso: "2026-12-17T18:00:00.000Z",
    });
    expect(healthyCheck.allowed).toBe(true);
    expect(healthyCheck.fallbackMode).toBe("NONE");

    service.setIdpHealthStatus(actor, "tenant-a", "idp-1", "DEGRADED", "Upstream JWKS timeout");

    const degradedCheck = service.evaluateIdpAssertion(actor, {
      tenantId: "tenant-a",
      idpId: "idp-1",
      subjectId: "u-1",
      assertionId: "assert-002",
      issuedAtIso: "2026-12-17T18:01:00.000Z",
    });
    expect(degradedCheck.allowed).toBe(false);
    expect(degradedCheck.fallbackMode).toBe("FAIL_CLOSED");
    expect(degradedCheck.healthStatus).toBe("DEGRADED");
    expect(degradedCheck.cloudEventId).toBeDefined();
  });

  test("[SES-2] fails closed when evaluating assertion against unregistered IdP", () => {
    const service = createEnterpriseSsoService();
    const result = service.evaluateIdpAssertion(makeActor("tenant-a"), {
      tenantId: "tenant-a",
      idpId: "idp-missing",
      subjectId: "u-1",
      assertionId: "assert-404",
      issuedAtIso: "2026-12-17T18:00:00.000Z",
    });

    expect(result.allowed).toBe(false);
    expect(result.fallbackMode).toBe("FAIL_CLOSED");
    expect(result.healthStatus).toBe("UNAVAILABLE");
  });

  test("verifies immutable hash-chained audit log integrity across multiple operations", () => {
    const service = createEnterpriseSsoService();
    const actor = makeActor("tenant-a");

    service.registerIdpConfig(actor, makeValidOidcConfig("tenant-a", "idp-oidc"));
    service.setIdpHealthStatus(actor, "tenant-a", "idp-oidc", "HEALTHY", "Verified");
    service.evaluateIdpAssertion(actor, {
      tenantId: "tenant-a",
      idpId: "idp-oidc",
      subjectId: "u-9",
      assertionId: "assert-9",
      issuedAtIso: "2026-12-17T18:05:00.000Z",
    });

    const verification = service.verifyAuditLogChain(actor, "tenant-a");
    expect(verification.valid).toBe(true);
    expect(verification.checkedCount).toBe(3);
  });

  test("detects tampering in immutable hash-chained audit log and emits CloudEvent", () => {
    const repo = new InMemoryEnterpriseSsoRepository();
    const service = createEnterpriseSsoService(repo);
    const actor = makeActor("tenant-a");

    service.registerIdpConfig(actor, makeValidSamlConfig("tenant-a", "idp-1"));
    service.setIdpHealthStatus(actor, "tenant-a", "idp-1", "DEGRADED", "Timeout");

    const tampered = repo.tamperAuditEntryForTesting("tenant-a", 1, "Tampered audit payload");
    expect(tampered).toBe(true);

    const verification = service.verifyAuditLogChain(actor, "tenant-a");
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtSequence).toBe(1);

    const events = service.getCloudEvents("tenant-a");
    const tamperEvents = events.filter((event) => event.data["action"] === "AUDIT_CHAIN_TAMPER_DETECTED");
    expect(tamperEvents).toHaveLength(1);
    expect(tamperEvents[0]?.type).toBe(R22_F27_CLOUDEVENT_TYPE);
  });

  test("tracks < 50ms SCIM-to-ReBAC propagation SLA and flags latency breaches", () => {
    const service = createEnterpriseSsoService();
    const actor = makeActor("tenant-a");
    service.registerIdpConfig(actor, makeValidSamlConfig("tenant-a", "idp-1"));

    service.syncScimToRebac(actor, {
      tenantId: "tenant-a",
      idpId: "idp-1",
      batchId: "fast-batch",
      simulatedPropagationMs: 14,
      users: [
        {
          externalId: "u-1",
          userName: "alice@example.com",
          active: true,
          email: "alice@example.com",
          roles: ["viewer"],
        },
      ],
      groups: [],
    });

    const summaryBeforeBreach = service.getSlaSummary("tenant-a");
    expect(summaryBeforeBreach.targetMs).toBe(SCIM_PROPAGATION_SLA_MS);
    expect(summaryBeforeBreach.slaCompliant).toBe(true);
    expect(summaryBeforeBreach.withinSlaCount).toBe(1);

    service.syncScimToRebac(actor, {
      tenantId: "tenant-a",
      idpId: "idp-1",
      batchId: "slow-batch",
      simulatedPropagationMs: 68,
      users: [
        {
          externalId: "u-1",
          userName: "alice@example.com",
          active: true,
          email: "alice@example.com",
          roles: ["viewer"],
        },
      ],
      groups: [],
    });

    const summaryAfterBreach = service.getSlaSummary("tenant-a");
    expect(summaryAfterBreach.totalSyncs).toBe(2);
    expect(summaryAfterBreach.breachedSlaCount).toBe(1);
    expect(summaryAfterBreach.maxLatencyMs).toBe(68);
    expect(summaryAfterBreach.slaCompliant).toBe(false);
  });
});
