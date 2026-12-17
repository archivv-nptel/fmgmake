import { describe, expect, test } from "vitest";
import {
  ALLOWED_OPENMLS_CIPHERSUITES,
  F09_CONTRACT_VERSION,
  OpenMlsDowngradeError,
  RebacTenantIsolationRequestSchema,
  assertValidOpenMlsContext,
  canonicalJsonStringify,
  computeAuditChecksum,
  sha256Hex,
} from "../../../../../../../../auth/rebac/r22_authzed_rebac_tenant_isolation_schema";

describe("R22-F09 schema, pure-TS SHA-256, OpenMLS guard, and audit checksums", () => {
  test("computes exact FIPS 180-4 SHA-256 digests and deterministic canonical JSON", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(canonicalJsonStringify({ b: 2, a: 1 })).toBe(canonicalJsonStringify({ a: 1, b: 2 }));
  });

  test("validates OWN-19 version 2.0.0 schema and rejects malformed payloads", () => {
    const valid = RebacTenantIsolationRequestSchema.safeParse({
      schemaVersion: F09_CONTRACT_VERSION,
      policyVersion: "own19-v2",
      checks: [
        {
          checkId: "chk_1",
          subjectType: "user",
          subjectId: "usr_42",
          resourceType: "survey",
          resourceId: "srv_101",
          resourceTenantId: "tenant_alpha",
          permission: "export",
        },
      ],
    });
    expect(valid.success).toBe(true);

    const badVersion = RebacTenantIsolationRequestSchema.safeParse({
      schemaVersion: "1.0.0",
      checks: [
        {
          checkId: "chk_1",
          subjectType: "user",
          subjectId: "usr_42",
          resourceType: "survey",
          resourceId: "srv_101",
          resourceTenantId: "tenant_alpha",
          permission: "read",
        },
      ],
    });
    expect(badVersion.success).toBe(false);
  });

  test("enforces OpenMLS ciphersuite allowlist and audit checksum tamper detection", () => {
    for (const suite of ALLOWED_OPENMLS_CIPHERSUITES) {
      expect(() =>
        assertValidOpenMlsContext({
          groupId: "grp_rebac_01",
          epoch: 3,
          ciphersuite: suite,
          keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
        })
      ).not.toThrow();
    }

    expect(() =>
      assertValidOpenMlsContext({
        groupId: "grp_rebac_01",
        epoch: 3,
        ciphersuite: "MLS_INSECURE_CBC",
        keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
      })
    ).toThrow(OpenMlsDowngradeError);

    const h1 = computeAuditChecksum({
      id: "f09_1",
      tenant_id: "t1",
      idempotency_key: "k1",
      status: "COMPLETED",
      payload_json: '{"ok":true}',
    });
    const h2 = computeAuditChecksum({
      id: "f09_1",
      tenant_id: "t1",
      idempotency_key: "k1",
      status: "FAILED",
      payload_json: '{"ok":true}',
    });
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).not.toBe(h2);
  });
});
