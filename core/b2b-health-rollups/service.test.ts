import { describe, expect, test } from "vitest";
import {
  B2bHealthRollupError,
  B2bHealthRollupService,
  createDeterministicId,
  isPublicFreeMailDomain,
} from "./index";
import type { TerritoryActor } from "./types";

const ADMIN_ACTOR: TerritoryActor = {
  actorId: "admin-1",
  territories: [],
  isAdmin: true,
};

const NA_ACTOR: TerritoryActor = {
  actorId: "rep-na",
  territories: ["NA-WEST", "NA-EAST"],
  isAdmin: false,
};

const EMEA_ACTOR: TerritoryActor = {
  actorId: "rep-emea",
  territories: ["EMEA"],
  isAdmin: false,
};

describe("B2bHealthRollupService", () => {
  test("generates deterministic pure-TS FNV-1a IDs without Node crypto", () => {
    const first = createDeterministicId("b2b_acct", "crm-100:NA-WEST");
    const second = createDeterministicId("b2b_acct", "crm-100:NA-WEST");
    const different = createDeterministicId("b2b_acct", "crm-101:NA-WEST");

    expect(first).toBe(second);
    expect(first).toMatch(/^b2b_acct_[0-9a-f]{16}$/);
    expect(first).not.toBe(different);
  });

  test("auto-matches corporate email domains and ignores public free-mail domains", () => {
    const service = new B2bHealthRollupService();
    const acme = service.registerAccount(NA_ACTOR, {
      crmAccountId: "r26-acme",
      name: "Acme Corp",
      domains: ["acme.io", "gmail.com"],
      territory: "NA-WEST",
      arrUsd: 250000,
    });

    expect(acme.domains).toEqual(["acme.io"]);
    expect(isPublicFreeMailDomain("gmail.com")).toBe(true);
    expect(isPublicFreeMailDomain("yahoo.com")).toBe(true);
    expect(isPublicFreeMailDomain("acme.io")).toBe(false);

    const corpResponse = service.ingestResponse({
      respondentEmail: "vp.ops@acme.io",
      role: "executive",
      npsScore: 9,
      vocSentimentScore: 88,
    });
    const freeMailResponse = service.ingestResponse({
      respondentEmail: "buyer@gmail.com",
      role: "champion",
      npsScore: 10,
      vocSentimentScore: 95,
    });
    const yahooResponse = service.ingestResponse({
      respondentEmail: "cto@yahoo.com",
      role: "executive",
      npsScore: 2,
      vocSentimentScore: 20,
    });
    const unknownDomainResponse = service.ingestResponse({
      respondentEmail: "lead@unknowncorp.example",
      role: "end_user",
      npsScore: 8,
      vocSentimentScore: 75,
    });

    expect(corpResponse.accountId).toBe(acme.accountId);
    expect(corpResponse.matchStatus).toBe("domain_matched");
    expect(freeMailResponse.accountId).toBeNull();
    expect(freeMailResponse.matchStatus).toBe("unmatched_freemail");
    expect(yahooResponse.accountId).toBeNull();
    expect(yahooResponse.matchStatus).toBe("unmatched_freemail");
    expect(unknownDomainResponse.accountId).toBeNull();
    expect(unknownDomainResponse.matchStatus).toBe("unmatched_domain");

    const result = service.computeRollup(NA_ACTOR, {
      generatedAt: "2026-12-18T10:00:00.000Z",
    });
    expect(result.r38Summary.matchedResponseCount).toBe(1);
    expect(result.r38Summary.unmatchedFreeMailCount).toBe(2);
    expect(result.r38Summary.unmatchedDomainCount).toBe(1);
  });

  test("applies executive and champion role weights and classifies churn risk bands", () => {
    const service = new B2bHealthRollupService();
    const account = service.registerAccount(NA_ACTOR, {
      crmAccountId: "r26-globex",
      name: "Globex",
      domains: ["globex.com"],
      territory: "NA-EAST",
      arrUsd: 400000,
    });

    service.ingestResponse({
      respondentEmail: "cfo@globex.com",
      role: "executive",
      npsScore: 3,
      vocSentimentScore: 30,
    });
    service.ingestResponse({
      respondentEmail: "user@globex.com",
      role: "end_user",
      npsScore: 9,
      vocSentimentScore: 85,
    });

    const result = service.computeRollup(NA_ACTOR, {
      generatedAt: "2026-12-18T10:00:00.000Z",
    });
    const rollup = result.accounts.find((item) => item.accountId === account.accountId);

    expect(rollup).toBeDefined();
    expect(rollup?.totalRoleWeight).toBe(3);
    expect(rollup?.executiveDetractorCount).toBe(1);
    expect(rollup?.weightedNps).toBe(-33.33);
    expect(rollup?.churnRiskBand).toBe("critical");
  });

  test("weights portfolio R38 summary by account ARR and builds R26 CRM sync payload", () => {
    const service = new B2bHealthRollupService();
    service.registerAccount(ADMIN_ACTOR, {
      crmAccountId: "r26-enterprise",
      name: "Enterprise Co",
      domains: ["enterprise.co"],
      territory: "NA-WEST",
      arrUsd: 900000,
    });
    service.registerAccount(ADMIN_ACTOR, {
      crmAccountId: "r26-smb",
      name: "SMB Co",
      domains: ["smb.co"],
      territory: "NA-WEST",
      arrUsd: 100000,
    });

    service.ingestResponse({
      respondentEmail: "ceo@enterprise.co",
      role: "executive",
      npsScore: 10,
      vocSentimentScore: 95,
    });
    service.ingestResponse({
      respondentEmail: "owner@smb.co",
      role: "champion",
      npsScore: 2,
      vocSentimentScore: 20,
    });

    const result = service.computeRollup(ADMIN_ACTOR, {
      generatedAt: "2026-12-18T10:00:00.000Z",
    });

    expect(result.r38Summary.totalArrUsd).toBe(1000000);
    expect(result.r38Summary.arrAtRiskUsd).toBe(100000);
    expect(result.r38Summary.arrWeightedNps).toBe(80);
    expect(result.r38Summary.arrWeightedHealthScore).toBeGreaterThan(85);
    expect(result.r38Summary.riskBandCounts).toEqual({
      low: 1,
      moderate: 0,
      high: 0,
      critical: 1,
    });

    expect(result.r26SyncPayload.syncBatchId).toMatch(/^r26_sync_[0-9a-f]{16}$/);
    expect(result.r26SyncPayload.records).toHaveLength(2);
    expect(result.r26SyncPayload.records[0]?.syncHash).toMatch(/^r26_rec_[0-9a-f]{16}$/);
  });

  test("enforces R22 territory scopes for non-admin actors while allowing admins full access", () => {
    const service = new B2bHealthRollupService();
    service.registerAccount(NA_ACTOR, {
      crmAccountId: "r26-na-1",
      name: "North America Corp",
      domains: ["na.example"],
      territory: "NA-WEST",
      arrUsd: 300000,
    });
    service.registerAccount(EMEA_ACTOR, {
      crmAccountId: "r26-emea-1",
      name: "EMEA GmbH",
      domains: ["emea.example"],
      territory: "EMEA",
      arrUsd: 500000,
    });

    expect(() =>
      service.registerAccount(NA_ACTOR, {
        crmAccountId: "r26-unauth",
        name: "Unauthorized Corp",
        domains: ["unauth.example"],
        territory: "EMEA",
        arrUsd: 100000,
      })
    ).toThrow(B2bHealthRollupError);

    expect(() => service.computeRollup(NA_ACTOR, { territory: "EMEA" })).toThrow(B2bHealthRollupError);

    const naRollup = service.computeRollup(NA_ACTOR);
    expect(naRollup.accounts).toHaveLength(1);
    expect(naRollup.accounts[0]?.territory).toBe("NA-WEST");
    expect(naRollup.r26SyncPayload.records).toHaveLength(1);

    const adminRollup = service.computeRollup(ADMIN_ACTOR);
    expect(adminRollup.accounts).toHaveLength(2);
    expect(adminRollup.r26SyncPayload.records).toHaveLength(2);
  });

  test("rematches previously unmapped corporate domain responses once the account is registered", () => {
    const service = new B2bHealthRollupService();
    const initial = service.ingestResponse({
      respondentEmail: "director@latejoin.io",
      role: "champion",
      npsScore: 9,
      vocSentimentScore: 90,
    });
    expect(initial.accountId).toBeNull();
    expect(initial.matchStatus).toBe("unmatched_domain");

    const account = service.registerAccount(NA_ACTOR, {
      crmAccountId: "r26-late",
      name: "LateJoin IO",
      domains: ["latejoin.io"],
      territory: "NA-WEST",
      arrUsd: 150000,
    });

    const visibleResponses = service.listResponses(NA_ACTOR);
    expect(visibleResponses).toHaveLength(1);
    expect(visibleResponses[0]?.accountId).toBe(account.accountId);
    expect(visibleResponses[0]?.matchStatus).toBe("domain_matched");
  });

  test("blocks non-admin deletion of out-of-scope accounts and unmaps responses on valid delete", () => {
    const service = new B2bHealthRollupService();
    const emeaAccount = service.registerAccount(EMEA_ACTOR, {
      crmAccountId: "r26-emea-del",
      name: "Emea Delete Co",
      domains: ["emea-del.io"],
      territory: "EMEA",
      arrUsd: 200000,
    });

    service.ingestResponse({
      respondentEmail: "vp@emea-del.io",
      role: "executive",
      npsScore: 8,
      vocSentimentScore: 80,
    });

    expect(() => service.deleteAccount(NA_ACTOR, emeaAccount.accountId)).toThrow(B2bHealthRollupError);

    const deleted = service.deleteAccount(EMEA_ACTOR, emeaAccount.accountId);
    expect(deleted).toBe(true);
    expect(service.listAccounts(EMEA_ACTOR)).toHaveLength(0);
    expect(service.listResponses(EMEA_ACTOR)).toHaveLength(0);
  });
});
