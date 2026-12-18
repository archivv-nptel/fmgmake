import type {
  AccountHealthRollup,
  B2bHealthRollupErrorCode,
  ChurnRiskBand,
  CrmAccountInput,
  CrmAccountRecord,
  HealthRollupResult,
  R26CrmSyncAccountRecord,
  R26CrmSyncPayload,
  R38HealthSummary,
  ResponseMatchStatus,
  RiskBandBreakdown,
  RoleWeightConfig,
  RollupQueryOptions,
  TerritoryActor,
  VocResponseInput,
  VocResponseRecord,
} from "./types";

export const DEFAULT_ROLE_WEIGHTS: RoleWeightConfig = {
  executive: 2.0,
  champion: 1.5,
  admin: 1.25,
  end_user: 1.0,
};

export const PUBLIC_FREEMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "ymail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "protonmail.com",
  "proton.me",
  "zoho.com",
  "gmx.com",
  "mail.com",
]);

export class B2bHealthRollupError extends Error {
  readonly code: B2bHealthRollupErrorCode;
  readonly statusCode: number;

  constructor(code: B2bHealthRollupErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "B2bHealthRollupError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function createDeterministicId(prefix: string, seed: string): string {
  const high = fnv1a32(seed, 0x811c9dc5).toString(16).padStart(8, "0");
  const low = fnv1a32(`r22-f48:${seed}`, 0x9e3779b9).toString(16).padStart(8, "0");
  return `${prefix}_${high}${low}`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeTerritory(territory: string): string {
  return territory.trim().toUpperCase();
}

function normalizeDomain(domain: string): string {
  return domain.trim().toLowerCase().replace(/^@+/, "");
}

export function extractEmailDomain(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return "";
  }
  return trimmed.slice(atIndex + 1);
}

export function isPublicFreeMailDomain(domain: string): boolean {
  return PUBLIC_FREEMAIL_DOMAINS.has(normalizeDomain(domain));
}

function npsToCategoryScore(npsScore: number): number {
  if (npsScore >= 9) {
    return 100;
  }
  if (npsScore <= 6) {
    return -100;
  }
  return 0;
}

export function classifyChurnRiskBand(
  weightedHealthScore: number,
  weightedNps: number,
  executiveDetractorCount: number
): ChurnRiskBand {
  if (
    weightedHealthScore < 40 ||
    weightedNps <= -30 ||
    (executiveDetractorCount >= 2 && weightedHealthScore < 60)
  ) {
    return "critical";
  }
  if (weightedHealthScore < 60 || weightedNps < 0 || executiveDetractorCount >= 1) {
    return "high";
  }
  if (weightedHealthScore < 80 || weightedNps < 30) {
    return "moderate";
  }
  return "low";
}

function hasTerritoryAccess(actor: TerritoryActor, territory: string): boolean {
  if (actor.isAdmin === true) {
    return true;
  }
  const target = normalizeTerritory(territory);
  return actor.territories.some((item) => normalizeTerritory(item) === target);
}

function assertTerritoryAccess(actor: TerritoryActor, territory: string): void {
  if (!hasTerritoryAccess(actor, territory)) {
    throw new B2bHealthRollupError(
      "TERRITORY_FORBIDDEN",
      `Actor ${actor.actorId} is not authorized for territory ${normalizeTerritory(territory)}`,
      403
    );
  }
}

function resolveTerritoryScope(
  actor: TerritoryActor,
  accounts: readonly CrmAccountRecord[],
  requestedTerritory?: string
): readonly string[] {
  if (requestedTerritory !== undefined) {
    const normalized = normalizeTerritory(requestedTerritory);
    assertTerritoryAccess(actor, normalized);
    return [normalized];
  }
  if (actor.isAdmin === true) {
    const all = new Set<string>(accounts.map((account) => account.territory));
    return Array.from(all).toSorted();
  }
  return Array.from(new Set(actor.territories.map(normalizeTerritory))).toSorted();
}

function buildAccountRollup(
  account: CrmAccountRecord,
  responses: readonly VocResponseRecord[]
): AccountHealthRollup {
  const rollupId = createDeterministicId(
    "b2b_rollup",
    `${account.accountId}:${responses
      .map((item) => item.responseId)
      .toSorted()
      .join(",")}`
  );

  if (responses.length === 0) {
    return {
      rollupId,
      accountId: account.accountId,
      crmAccountId: account.crmAccountId,
      accountName: account.name,
      territory: account.territory,
      arrUsd: account.arrUsd,
      ...(account.parentAccountId !== undefined ? { parentAccountId: account.parentAccountId } : {}),
      responseCount: 0,
      totalRoleWeight: 0,
      weightedNps: 0,
      weightedVocScore: 50,
      weightedHealthScore: 50,
      executiveDetractorCount: 0,
      championPromoterCount: 0,
      churnRiskBand: "moderate",
    };
  }

  let totalWeight = 0;
  let weightedNpsSum = 0;
  let weightedVocSum = 0;
  let weightedHealthSum = 0;
  let executiveDetractorCount = 0;
  let championPromoterCount = 0;

  for (const response of responses) {
    const weight = response.roleWeight;
    const npsNormalized = (response.npsScore / 10) * 100;
    const responseHealth = 0.6 * response.vocSentimentScore + 0.4 * npsNormalized;

    totalWeight += weight;
    weightedNpsSum += weight * npsToCategoryScore(response.npsScore);
    weightedVocSum += weight * response.vocSentimentScore;
    weightedHealthSum += weight * responseHealth;

    if (response.role === "executive" && response.npsScore <= 6) {
      executiveDetractorCount += 1;
    }
    if (response.role === "champion" && response.npsScore >= 9) {
      championPromoterCount += 1;
    }
  }

  const weightedNps = round2(weightedNpsSum / totalWeight);
  const weightedVocScore = round2(weightedVocSum / totalWeight);
  const weightedHealthScore = round2(weightedHealthSum / totalWeight);
  const churnRiskBand = classifyChurnRiskBand(weightedHealthScore, weightedNps, executiveDetractorCount);

  return {
    rollupId,
    accountId: account.accountId,
    crmAccountId: account.crmAccountId,
    accountName: account.name,
    territory: account.territory,
    arrUsd: account.arrUsd,
    ...(account.parentAccountId !== undefined ? { parentAccountId: account.parentAccountId } : {}),
    responseCount: responses.length,
    totalRoleWeight: round2(totalWeight),
    weightedNps,
    weightedVocScore,
    weightedHealthScore,
    executiveDetractorCount,
    championPromoterCount,
    churnRiskBand,
  };
}

function buildRiskBandCounts(rollups: readonly AccountHealthRollup[]): RiskBandBreakdown {
  let low = 0;
  let moderate = 0;
  let high = 0;
  let critical = 0;

  for (const rollup of rollups) {
    if (rollup.churnRiskBand === "low") {
      low += 1;
    } else if (rollup.churnRiskBand === "moderate") {
      moderate += 1;
    } else if (rollup.churnRiskBand === "high") {
      high += 1;
    } else {
      critical += 1;
    }
  }

  return { low, moderate, high, critical };
}

function computeArrWeightedMetrics(evaluated: readonly AccountHealthRollup[]): {
  readonly arrWeightedHealthScore: number;
  readonly arrWeightedNps: number;
} {
  if (evaluated.length === 0) {
    return { arrWeightedHealthScore: 0, arrWeightedNps: 0 };
  }

  const totalEvaluatedArr = evaluated.reduce((sum, item) => sum + item.arrUsd, 0);
  if (totalEvaluatedArr <= 0) {
    const avgHealth = evaluated.reduce((sum, item) => sum + item.weightedHealthScore, 0) / evaluated.length;
    const avgNps = evaluated.reduce((sum, item) => sum + item.weightedNps, 0) / evaluated.length;
    return {
      arrWeightedHealthScore: round2(avgHealth),
      arrWeightedNps: round2(avgNps),
    };
  }

  let healthSum = 0;
  let npsSum = 0;
  for (const item of evaluated) {
    healthSum += item.arrUsd * item.weightedHealthScore;
    npsSum += item.arrUsd * item.weightedNps;
  }

  return {
    arrWeightedHealthScore: round2(healthSum / totalEvaluatedArr),
    arrWeightedNps: round2(npsSum / totalEvaluatedArr),
  };
}

function buildR26SyncPayload(
  actor: TerritoryActor,
  territoryScope: readonly string[],
  rollups: readonly AccountHealthRollup[],
  syncedAt: string
): R26CrmSyncPayload {
  const records: R26CrmSyncAccountRecord[] = rollups.map((rollup) => {
    const syncHash = createDeterministicId(
      "r26_rec",
      `${rollup.crmAccountId}:${rollup.weightedHealthScore}:${rollup.weightedNps}:${rollup.churnRiskBand}:${rollup.responseCount}`
    );
    return {
      crmAccountId: rollup.crmAccountId,
      accountId: rollup.accountId,
      accountName: rollup.accountName,
      territory: rollup.territory,
      arrUsd: rollup.arrUsd,
      weightedHealthScore: rollup.weightedHealthScore,
      weightedNps: rollup.weightedNps,
      churnRiskBand: rollup.churnRiskBand,
      executiveDetractorCount: rollup.executiveDetractorCount,
      responseCount: rollup.responseCount,
      syncHash,
    };
  });

  const syncBatchId = createDeterministicId(
    "r26_sync",
    `${actor.actorId}:${territoryScope.join(",")}:${records.map((item) => item.syncHash).join(",")}`
  );

  return {
    syncBatchId,
    syncedAt,
    actorId: actor.actorId,
    territoryScope,
    records,
  };
}

export class B2bHealthRollupService {
  private readonly roleWeights: RoleWeightConfig;
  private readonly accounts = new Map<string, CrmAccountRecord>();
  private readonly domainIndex = new Map<string, string>();
  private readonly responses = new Map<string, VocResponseRecord>();

  constructor(roleWeights?: Partial<RoleWeightConfig>) {
    this.roleWeights = {
      executive: roleWeights?.executive ?? DEFAULT_ROLE_WEIGHTS.executive,
      champion: roleWeights?.champion ?? DEFAULT_ROLE_WEIGHTS.champion,
      admin: roleWeights?.admin ?? DEFAULT_ROLE_WEIGHTS.admin,
      end_user: roleWeights?.end_user ?? DEFAULT_ROLE_WEIGHTS.end_user,
    };
  }

  registerAccount(actor: TerritoryActor, input: CrmAccountInput): CrmAccountRecord {
    const territory = normalizeTerritory(input.territory);
    assertTerritoryAccess(actor, territory);

    const normalizedDomains = Array.from(
      new Set(
        input.domains
          .map(normalizeDomain)
          .filter((domain) => domain.length > 0 && !isPublicFreeMailDomain(domain))
      )
    ).toSorted();

    const accountId =
      input.accountId?.trim() || createDeterministicId("b2b_acct", `${input.crmAccountId}:${territory}`);

    const existing = this.accounts.get(accountId);
    if (existing !== undefined) {
      assertTerritoryAccess(actor, existing.territory);
      for (const oldDomain of existing.domains) {
        if (this.domainIndex.get(oldDomain) === accountId) {
          this.domainIndex.delete(oldDomain);
        }
      }
    }

    const record: CrmAccountRecord = {
      accountId,
      crmAccountId: input.crmAccountId.trim(),
      name: input.name.trim(),
      domains: normalizedDomains,
      territory,
      arrUsd: round2(Math.max(0, input.arrUsd)),
      ...(input.parentAccountId !== undefined ? { parentAccountId: input.parentAccountId.trim() } : {}),
    };

    this.accounts.set(accountId, record);
    for (const domain of normalizedDomains) {
      this.domainIndex.set(domain, accountId);
    }

    this.rematchUnmappedResponsesForAccount(record);
    return record;
  }

  listAccounts(actor: TerritoryActor, territory?: string): readonly CrmAccountRecord[] {
    if (territory !== undefined) {
      const normalized = normalizeTerritory(territory);
      assertTerritoryAccess(actor, normalized);
      return Array.from(this.accounts.values())
        .filter((account) => account.territory === normalized)
        .toSorted((a, b) => a.accountId.localeCompare(b.accountId));
    }

    return Array.from(this.accounts.values())
      .filter((account) => hasTerritoryAccess(actor, account.territory))
      .toSorted((a, b) => a.accountId.localeCompare(b.accountId));
  }

  deleteAccount(actor: TerritoryActor, accountId: string): boolean {
    const existing = this.accounts.get(accountId);
    if (existing === undefined) {
      return false;
    }
    assertTerritoryAccess(actor, existing.territory);

    this.accounts.delete(accountId);
    for (const domain of existing.domains) {
      if (this.domainIndex.get(domain) === accountId) {
        this.domainIndex.delete(domain);
      }
    }

    for (const [responseId, response] of this.responses.entries()) {
      if (response.accountId === accountId) {
        const nextStatus: ResponseMatchStatus = isPublicFreeMailDomain(response.domain)
          ? "unmatched_freemail"
          : "unmatched_domain";
        this.responses.set(responseId, {
          ...response,
          accountId: null,
          matchStatus: nextStatus,
        });
      }
    }

    return true;
  }

  ingestResponse(input: VocResponseInput): VocResponseRecord {
    const email = input.respondentEmail.trim().toLowerCase();
    const domain = extractEmailDomain(email);
    const submittedAt = input.submittedAt ?? "2026-01-01T00:00:00.000Z";
    const responseId =
      input.responseId?.trim() ||
      createDeterministicId(
        "b2b_resp",
        `${email}:${input.role}:${input.npsScore}:${input.vocSentimentScore}:${submittedAt}`
      );

    const resolved = this.resolveAccountMatch(domain, input.accountId);
    const roleWeight = this.roleWeights[input.role];

    const record: VocResponseRecord = {
      responseId,
      respondentEmail: email,
      domain,
      accountId: resolved.accountId,
      matchStatus: resolved.matchStatus,
      role: input.role,
      roleWeight,
      npsScore: input.npsScore,
      vocSentimentScore: round2(input.vocSentimentScore),
      submittedAt,
    };

    this.responses.set(responseId, record);
    return record;
  }

  listResponses(actor: TerritoryActor): readonly VocResponseRecord[] {
    const visibleAccountIds = new Set(this.listAccounts(actor).map((item) => item.accountId));
    return Array.from(this.responses.values())
      .filter((response) => response.accountId !== null && visibleAccountIds.has(response.accountId))
      .toSorted((a, b) => a.responseId.localeCompare(b.responseId));
  }

  computeRollup(actor: TerritoryActor, options?: RollupQueryOptions): HealthRollupResult {
    const generatedAt = options?.generatedAt ?? new Date().toISOString();
    const includeZero = options?.includeZeroResponseAccounts ?? true;
    const visibleAccounts = this.listAccounts(actor, options?.territory);
    const territoryScope = resolveTerritoryScope(actor, visibleAccounts, options?.territory);

    const responsesByAccount = new Map<string, VocResponseRecord[]>();
    for (const account of visibleAccounts) {
      responsesByAccount.set(account.accountId, []);
    }

    let matchedResponseCount = 0;
    let unmatchedFreeMailCount = 0;
    let unmatchedDomainCount = 0;

    for (const response of this.responses.values()) {
      if (response.accountId !== null) {
        const bucket = responsesByAccount.get(response.accountId);
        if (bucket !== undefined) {
          bucket.push(response);
          matchedResponseCount += 1;
        }
      } else if (response.matchStatus === "unmatched_freemail") {
        unmatchedFreeMailCount += 1;
      } else {
        unmatchedDomainCount += 1;
      }
    }

    const allRollups = visibleAccounts.map((account) =>
      buildAccountRollup(account, responsesByAccount.get(account.accountId) ?? [])
    );
    const accounts = includeZero ? allRollups : allRollups.filter((item) => item.responseCount > 0);

    const evaluated = accounts.filter((item) => item.responseCount > 0);
    const totalArrUsd = round2(accounts.reduce((sum, item) => sum + item.arrUsd, 0));
    const arrAtRiskUsd = round2(
      accounts
        .filter((item) => item.churnRiskBand === "high" || item.churnRiskBand === "critical")
        .reduce((sum, item) => sum + item.arrUsd, 0)
    );
    const arrWeighted = computeArrWeightedMetrics(evaluated);
    const riskBandCounts = buildRiskBandCounts(accounts);

    const r38Summary: R38HealthSummary = {
      summaryId: createDeterministicId(
        "r38_sum",
        `${territoryScope.join(",")}:${accounts.map((item) => item.rollupId).join(",")}`
      ),
      generatedAt,
      territoryScope,
      totalAccounts: accounts.length,
      evaluatedAccounts: evaluated.length,
      totalArrUsd,
      arrAtRiskUsd,
      arrWeightedHealthScore: arrWeighted.arrWeightedHealthScore,
      arrWeightedNps: arrWeighted.arrWeightedNps,
      riskBandCounts,
      matchedResponseCount,
      unmatchedFreeMailCount,
      unmatchedDomainCount,
    };

    const r26SyncPayload = buildR26SyncPayload(actor, territoryScope, accounts, generatedAt);

    return {
      accounts,
      r38Summary,
      r26SyncPayload,
    };
  }

  reset(): void {
    this.accounts.clear();
    this.domainIndex.clear();
    this.responses.clear();
  }

  private resolveAccountMatch(
    domain: string,
    explicitAccountId?: string
  ): { readonly accountId: string | null; readonly matchStatus: ResponseMatchStatus } {
    if (explicitAccountId !== undefined) {
      const trimmedId = explicitAccountId.trim();
      if (this.accounts.has(trimmedId)) {
        return { accountId: trimmedId, matchStatus: "explicit" };
      }
    }

    if (domain.length === 0 || isPublicFreeMailDomain(domain)) {
      return { accountId: null, matchStatus: "unmatched_freemail" };
    }

    const matchedAccountId = this.domainIndex.get(domain);
    if (matchedAccountId !== undefined) {
      return { accountId: matchedAccountId, matchStatus: "domain_matched" };
    }

    return { accountId: null, matchStatus: "unmatched_domain" };
  }

  private rematchUnmappedResponsesForAccount(account: CrmAccountRecord): void {
    const accountDomains = new Set(account.domains);
    for (const [responseId, response] of this.responses.entries()) {
      if (
        response.accountId === null &&
        response.matchStatus === "unmatched_domain" &&
        accountDomains.has(response.domain)
      ) {
        this.responses.set(responseId, {
          ...response,
          accountId: account.accountId,
          matchStatus: "domain_matched",
        });
      }
    }
  }
}
