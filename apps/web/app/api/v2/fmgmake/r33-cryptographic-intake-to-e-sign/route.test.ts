import { describe, expect, test } from "vitest";
import { IntakeEsignService } from "../../../../../../../core/intake-esign";
import { resetIntakeEsignServiceForTests } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign";

function actorHeaders(tenantId: string, actorId: string, role = "admin"): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": actorId,
    "x-actor-role": role,
  };
}

function sampleIngestBody(complianceProfile: "eIDAS" | "ESIGN" | "HIPAA" = "ESIGN") {
  return {
    action: "ingest",
    payload: {
      submissionId: "sub_route_01",
      formId: "form_intake_01",
      submittedAtMs: 1_760_100_000_000,
      complianceProfile,
      documentTitle: "Master Intake Authorization",
      signers: [
        {
          signerId: "signer_route_1",
          fullName: "Kabir Mehta",
          email: "kabir@example.com",
          role: "applicant",
        },
      ],
      fields: {
        applicantName: "Kabir Mehta",
        acceptedTerms: true,
      },
    },
  };
}

describe("r33-cryptographic-intake-to-e-sign route (R22-F46)", () => {
  test("POST ingests an intake webhook and GET retrieves the sealed envelope", async () => {
    resetIntakeEsignServiceForTests(new IntakeEsignService({ nowMs: () => 1_760_100_001_000 }));

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-1", "actor-1"),
        body: JSON.stringify(sampleIngestBody("eIDAS")),
      })
    );

    expect(postRes.status).toBe(201);
    const created: {
      envelope: {
        envelopeId: string;
        state: string;
        payloadSeal: string;
        manifest: { complianceProfile: string };
      };
    } = await postRes.json();

    expect(created.envelope.state).toBe("sent_for_signature");
    expect(created.envelope.payloadSeal).toMatch(/^fnv1a128:[0-9a-f]{32}$/);
    expect(created.envelope.manifest.complianceProfile).toBe("eIDAS");

    const getRes = await GET(
      new Request(`${BASE_URL}?envelopeId=${created.envelope.envelopeId}`, {
        method: "GET",
        headers: actorHeaders("tenant-1", "actor-1", "viewer"),
      })
    );
    expect(getRes.status).toBe(200);
    const fetched: { envelope: { envelopeId: string }; r33Health: string } = await getRes.json();
    expect(fetched.envelope.envelopeId).toBe(created.envelope.envelopeId);
    expect(fetched.r33Health).toBe("healthy");
  });

  test("supports R33 degraded/down outbox queuing and replay drain via POST", async () => {
    let clock = 1_760_100_002_000;
    resetIntakeEsignServiceForTests(new IntakeEsignService({ nowMs: () => clock, baseRetryDelayMs: 5_000 }));

    const downRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-1", "actor-1", "admin"),
        body: JSON.stringify({ action: "set_health", health: "down" }),
      })
    );
    expect(downRes.status).toBe(200);

    const ingestRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-1", "actor-1", "operator"),
        body: JSON.stringify(sampleIngestBody("HIPAA")),
      })
    );
    expect(ingestRes.status).toBe(201);
    const queued: { envelope: { envelopeId: string; state: string } } = await ingestRes.json();
    expect(queued.envelope.state).toBe("queued_outbox");

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-1", "actor-1", "admin"),
        body: JSON.stringify({ action: "set_health", health: "healthy" }),
      })
    );
    clock += 5_000;

    const drainRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-1", "actor-1", "operator"),
        body: JSON.stringify({ action: "drain_outbox" }),
      })
    );
    expect(drainRes.status).toBe(200);
    const drained: { result: { dispatched: string[] } } = await drainRes.json();
    expect(drained.result.dispatched).toEqual([queued.envelope.envelopeId]);
  });

  test("marks a dispatched envelope as signed via POST", async () => {
    resetIntakeEsignServiceForTests(new IntakeEsignService({ nowMs: () => 1_760_100_003_000 }));

    const ingestRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-1", "actor-1"),
        body: JSON.stringify(sampleIngestBody()),
      })
    );
    const created: { envelope: { envelopeId: string } } = await ingestRes.json();

    const signRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-1", "actor-1", "operator"),
        body: JSON.stringify({
          action: "mark_signed",
          envelopeId: created.envelope.envelopeId,
          signerId: "signer_route_1",
        }),
      })
    );
    expect(signRes.status).toBe(200);
    const signed: {
      envelope: { state: string; auditTrail: Array<{ action: string }> };
    } = await signRes.json();
    expect(signed.envelope.state).toBe("signed");
    expect(signed.envelope.auditTrail).toHaveLength(2);
  });

  test("DELETE voids an envelope and updates its lifecycle state", async () => {
    resetIntakeEsignServiceForTests(new IntakeEsignService({ nowMs: () => 1_760_100_004_000 }));

    const ingestRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-1", "actor-1"),
        body: JSON.stringify(sampleIngestBody()),
      })
    );
    const created: { envelope: { envelopeId: string } } = await ingestRes.json();

    const deleteRes = await DELETE(
      new Request(`${BASE_URL}?envelopeId=${created.envelope.envelopeId}&reason=cancelled`, {
        method: "DELETE",
        headers: actorHeaders("tenant-1", "actor-1", "operator"),
      })
    );
    expect(deleteRes.status).toBe(200);
    const voided: { envelope: { state: string } } = await deleteRes.json();
    expect(voided.envelope.state).toBe("voided");
  });

  test("enforces tenant isolation on GET and DELETE requests", async () => {
    resetIntakeEsignServiceForTests(new IntakeEsignService({ nowMs: () => 1_760_100_005_000 }));

    const ingestRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-1", "actor-1"),
        body: JSON.stringify(sampleIngestBody()),
      })
    );
    const created: { envelope: { envelopeId: string } } = await ingestRes.json();

    const crossTenantGet = await GET(
      new Request(`${BASE_URL}?envelopeId=${created.envelope.envelopeId}`, {
        method: "GET",
        headers: actorHeaders("tenant-2", "actor-2"),
      })
    );
    expect(crossTenantGet.status).toBe(404);

    const crossTenantDelete = await DELETE(
      new Request(`${BASE_URL}?envelopeId=${created.envelope.envelopeId}`, {
        method: "DELETE",
        headers: actorHeaders("tenant-2", "actor-2"),
      })
    );
    expect(crossTenantDelete.status).toBe(404);
  });

  test("rejects invalid payloads with 400 and missing ReBAC headers with 401", async () => {
    resetIntakeEsignServiceForTests();

    const unauthRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(unauthRes.status).toBe(401);

    const badPostRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-1", "actor-1"),
        body: JSON.stringify({ action: "ingest", payload: { submissionId: "" } }),
      })
    );
    expect(badPostRes.status).toBe(400);
  });
});
