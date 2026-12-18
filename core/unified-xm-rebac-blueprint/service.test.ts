import { describe, expect, test } from "vitest";
import { computeDeterministicId, createUnifiedXmRebacBlueprintService } from "./index";

describe("UnifiedXmRebacBlueprintService", () => {
  test("builds deterministic CloudEvents v1.0 envelopes with FNV-1a IDs and platform routing", () => {
    const service = createUnifiedXmRebacBlueprintService();
    service.registerRebacGrant({
      tenantId: "tenant-alpha",
      actorId: "svc-growth",
      relation: "emit",
      resourceType: "xm_signal",
      grantedAt: "2026-12-18T10:00:00.000Z",
    });

    const first = service.emitXmEvent({
      tenantId: "tenant-alpha",
      actorId: "svc-growth",
      relation: "emit",
      resourceType: "xm_signal",
      eventType: "r22.p1.lead.scored",
      platform: "P1",
      payload: { leadId: "ld-101", score: 92 },
      occurredAt: "2026-12-18T10:05:00.000Z",
    });

    expect(first.allowed).toBe(true);
    expect(first.status).toBe("delivered");
    expect(first.outcomes.map((item) => item.partner)).toEqual(["R07", "R16"]);

    const envelope = first.outcomes[0]?.envelope;
    expect(envelope?.specversion).toBe("1.0");
    expect(envelope?.type).toBe("r22.p1.lead.scored");
    expect(envelope?.source).toBe("urn:r22:xm-spine:p1");
    expect(envelope?.id).toMatch(/^evt_[0-9a-f]{16}$/);

    const deterministicCheck = computeDeterministicId("evt", [
      "tenant-alpha",
      "P1",
      "R07",
      "r22.p1.lead.scored",
      "2026-12-18T10:05:00.000Z",
      JSON.stringify({ leadId: "ld-101", score: 92 }),
    ]);
    expect(envelope?.id).toBe(deterministicCheck);
  });

  test("enforces global ReBAC permission tuples before emitting events", () => {
    const service = createUnifiedXmRebacBlueprintService();

    const denied = service.emitXmEvent({
      tenantId: "tenant-alpha",
      actorId: "actor-ungranted",
      relation: "emit",
      resourceType: "experiment_exposure",
      eventType: "r22.p6.experiment.assigned",
      platform: "P6",
      payload: { variant: "B" },
    });

    expect(denied.allowed).toBe(false);
    expect(denied.status).toBe("denied");
    expect(denied.reason).toBe("rebac_denied");
    expect(denied.outcomes).toHaveLength(0);
    expect(service.getDeliveredEvents("tenant-alpha")).toHaveLength(0);
  });

  test("strips or blocks PHI on non-HIPAA partners while preserving PHI for authorized P7 HIPAA targets", () => {
    const service = createUnifiedXmRebacBlueprintService();
    service.registerRebacGrant({
      tenantId: "tenant-med",
      actorId: "clinician-1",
      relation: "clinical_emit",
      resourceType: "patient_intake",
      hipaaAuthorized: true,
    });

    const strippedResult = service.emitXmEvent({
      tenantId: "tenant-med",
      actorId: "clinician-1",
      relation: "clinical_emit",
      resourceType: "patient_intake",
      eventType: "r22.p7.intake.completed",
      platform: "P7",
      targetPartners: ["R07", "R33"],
      payload: {
        visitId: "v-42",
        patientName: "Asha Rao",
        mrn: "MRN-8821",
        diagnosis: "hypertension",
      },
      hipaaMode: "strip",
      occurredAt: "2026-12-18T11:00:00.000Z",
    });

    expect(strippedResult.allowed).toBe(true);
    expect(strippedResult.status).toBe("delivered");

    const r07Outcome = strippedResult.outcomes.find((o) => o.partner === "R07");
    const r33Outcome = strippedResult.outcomes.find((o) => o.partner === "R33");

    expect(r07Outcome?.strippedPhiFields).toEqual(["diagnosis", "mrn", "patientName"]);
    expect(r07Outcome?.envelope?.hipaasanitized).toBe(true);
    expect(r07Outcome?.envelope?.data).toEqual({ visitId: "v-42" });

    expect(r33Outcome?.strippedPhiFields).toEqual([]);
    expect(r33Outcome?.envelope?.hipaasanitized).toBe(false);
    expect(r33Outcome?.envelope?.data).toEqual({
      diagnosis: "hypertension",
      mrn: "MRN-8821",
      patientName: "Asha Rao",
      visitId: "v-42",
    });

    const blockedResult = service.emitXmEvent({
      tenantId: "tenant-med",
      actorId: "clinician-1",
      relation: "clinical_emit",
      resourceType: "patient_intake",
      eventType: "r22.p7.intake.blocked",
      platform: "P7",
      targetPartners: ["R21"],
      payload: { visitId: "v-43", ssn: "000-11-2222" },
      hipaaMode: "block",
    });

    expect(blockedResult.allowed).toBe(false);
    expect(blockedResult.status).toBe("blocked");
    expect(blockedResult.outcomes[0]?.reason).toBe("phi_blocked_for_non_hipaa_partner");
  });

  test("queues events in local outbox when partner is down and serves L1 cache until drained", () => {
    const service = createUnifiedXmRebacBlueprintService();
    service.registerRebacGrant({
      tenantId: "tenant-ops",
      actorId: "exp-engine",
      relation: "emit",
      resourceType: "flag_eval",
    });

    service.setPartnerHealth("tenant-ops", "R21", "down", "upstream_503");

    const emitResult = service.emitXmEvent({
      tenantId: "tenant-ops",
      actorId: "exp-engine",
      relation: "emit",
      resourceType: "flag_eval",
      eventType: "r22.p6.flag.evaluated",
      platform: "P6",
      payload: { flagKey: "checkout_v2", enabled: true },
      occurredAt: "2026-12-18T12:00:00.000Z",
    });

    expect(emitResult.status).toBe("partial");
    const r21Outcome = emitResult.outcomes.find((o) => o.partner === "R21");
    const r26Outcome = emitResult.outcomes.find((o) => o.partner === "R26");
    expect(r21Outcome?.status).toBe("queued");
    expect(r26Outcome?.status).toBe("delivered");

    const degradedSync = service.getTenantSyncStatus("tenant-ops");
    expect(degradedSync.outboxDepth).toBe(1);
    expect(degradedSync.l1Summary.servingFromL1Cache).toBe(true);
    expect(degradedSync.l1Summary.deliveredCount).toBe(1);
    expect(degradedSync.l1Summary.queuedCount).toBe(1);

    const skippedDrain = service.drainOutbox("tenant-ops");
    expect(skippedDrain.drainedCount).toBe(0);
    expect(skippedDrain.remainingCount).toBe(1);
    expect(skippedDrain.skippedPartners).toEqual(["R21"]);

    service.setPartnerHealth("tenant-ops", "R21", "healthy", "recovered");
    const drained = service.drainOutbox("tenant-ops");
    expect(drained.drainedCount).toBe(1);
    expect(drained.remainingCount).toBe(0);

    const healthySync = service.getTenantSyncStatus("tenant-ops");
    expect(healthySync.outboxDepth).toBe(0);
    expect(healthySync.l1Summary.servingFromL1Cache).toBe(false);
    expect(healthySync.l1Summary.deliveredCount).toBe(2);
    expect(healthySync.l1Summary.byPartner.R21).toBe(1);
  });

  test("enforces strict tenant isolation across grants, partner health, outbox, and L1 projections", () => {
    const service = createUnifiedXmRebacBlueprintService();
    service.registerRebacGrant({
      tenantId: "tenant-a",
      actorId: "actor-shared",
      relation: "emit",
      resourceType: "xm_event",
    });
    service.setPartnerHealth("tenant-a", "R07", "down", "maintenance");

    service.emitXmEvent({
      tenantId: "tenant-a",
      actorId: "actor-shared",
      relation: "emit",
      resourceType: "xm_event",
      eventType: "r22.p1.campaign.sent",
      platform: "P1",
      targetPartners: ["R07"],
      payload: { campaignId: "cmp-9" },
    });

    const deniedTenantB = service.emitXmEvent({
      tenantId: "tenant-b",
      actorId: "actor-shared",
      relation: "emit",
      resourceType: "xm_event",
      eventType: "r22.p1.campaign.sent",
      platform: "P1",
      targetPartners: ["R07"],
      payload: { campaignId: "cmp-9" },
    });

    expect(deniedTenantB.allowed).toBe(false);
    expect(deniedTenantB.status).toBe("denied");

    const tenantBStatus = service.getTenantSyncStatus("tenant-b");
    expect(tenantBStatus.outboxDepth).toBe(0);
    expect(tenantBStatus.rebacGrantCount).toBe(0);
    expect(tenantBStatus.l1Summary.deliveredCount).toBe(0);
    expect(tenantBStatus.partnerHealth.find((p) => p.partner === "R07")?.status).toBe("healthy");
  });

  test("rejects non-r22 event types and requires hipaaAuthorized for PHI on P7 targets", () => {
    const service = createUnifiedXmRebacBlueprintService();
    service.registerRebacGrant({
      tenantId: "tenant-strict",
      actorId: "nurse-basic",
      relation: "emit",
      resourceType: "clinical_note",
      hipaaAuthorized: false,
    });

    expect(() =>
      service.emitXmEvent({
        tenantId: "tenant-strict",
        actorId: "nurse-basic",
        relation: "emit",
        resourceType: "clinical_note",
        eventType: "custom.invalid.event",
        platform: "P7",
        payload: { noteId: "n-1" },
      })
    ).toThrow("eventType must use the r22.* namespace");

    const blockedP7 = service.emitXmEvent({
      tenantId: "tenant-strict",
      actorId: "nurse-basic",
      relation: "emit",
      resourceType: "clinical_note",
      eventType: "r22.p7.note.saved",
      platform: "P7",
      targetPartners: ["R37"],
      payload: { noteId: "n-1", diagnosis: "asthma" },
    });

    expect(blockedP7.allowed).toBe(false);
    expect(blockedP7.status).toBe("blocked");
    expect(blockedP7.outcomes[0]?.reason).toBe("hipaa_authorization_required");
  });
});
