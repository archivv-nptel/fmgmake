export type StakeholderRole = "executive" | "champion" | "admin" | "end_user";

export type ChurnRiskBand = "low" | "moderate" | "high" | "critical";

export type ResponseMatchStatus = "explicit" | "domain_matched" | "unmatched_freemail" | "unmatched_domain";

export type B2bHealthRollupErrorCode = "TERRITORY_FORBIDDEN" | "ACCOUNT_NOT_FOUND" | "INVALID_INPUT";

export interface TerritoryActor {
  readonly actorId: string;
  readonly territories: readonly string[];
  readonly isAdmin?: boolean;
}

export interface RoleWeightConfig {
  readonly executive: number;
  readonly champion: number;
  readonly admin: number;
  readonly end_user: number;
}

export interface CrmAccountInput {
  readonly accountId?: string;
  readonly crmAccountId: string;
  readonly name: string;
  readonly domains: readonly string[];
  readonly territory: string;
  readonly arrUsd: number;
  readonly parentAccountId?: string;
}

export interface CrmAccountRecord {
  readonly accountId: string;
  readonly crmAccountId: string;
  readonly name: string;
  readonly domains: readonly string[];
  readonly territory: string;
  readonly arrUsd: number;
  readonly parentAccountId?: string;
}

export interface VocResponseInput {
  readonly responseId?: string;
  readonly respondentEmail: string;
  readonly accountId?: string;
  readonly role: StakeholderRole;
  readonly npsScore: number;
  readonly vocSentimentScore: number;
  readonly submittedAt?: string;
}

export interface VocResponseRecord {
  readonly responseId: string;
  readonly respondentEmail: string;
  readonly domain: string;
  readonly accountId: string | null;
  readonly matchStatus: ResponseMatchStatus;
  readonly role: StakeholderRole;
  readonly roleWeight: number;
  readonly npsScore: number;
  readonly vocSentimentScore: number;
  readonly submittedAt: string;
}

export interface AccountHealthRollup {
  readonly rollupId: string;
  readonly accountId: string;
  readonly crmAccountId: string;
  readonly accountName: string;
  readonly territory: string;
  readonly arrUsd: number;
  readonly parentAccountId?: string;
  readonly responseCount: number;
  readonly totalRoleWeight: number;
  readonly weightedNps: number;
  readonly weightedVocScore: number;
  readonly weightedHealthScore: number;
  readonly executiveDetractorCount: number;
  readonly championPromoterCount: number;
  readonly churnRiskBand: ChurnRiskBand;
}

export interface RiskBandBreakdown {
  readonly low: number;
  readonly moderate: number;
  readonly high: number;
  readonly critical: number;
}

export interface R38HealthSummary {
  readonly summaryId: string;
  readonly generatedAt: string;
  readonly territoryScope: readonly string[];
  readonly totalAccounts: number;
  readonly evaluatedAccounts: number;
  readonly totalArrUsd: number;
  readonly arrAtRiskUsd: number;
  readonly arrWeightedHealthScore: number;
  readonly arrWeightedNps: number;
  readonly riskBandCounts: RiskBandBreakdown;
  readonly matchedResponseCount: number;
  readonly unmatchedFreeMailCount: number;
  readonly unmatchedDomainCount: number;
}

export interface R26CrmSyncAccountRecord {
  readonly crmAccountId: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly territory: string;
  readonly arrUsd: number;
  readonly weightedHealthScore: number;
  readonly weightedNps: number;
  readonly churnRiskBand: ChurnRiskBand;
  readonly executiveDetractorCount: number;
  readonly responseCount: number;
  readonly syncHash: string;
}

export interface R26CrmSyncPayload {
  readonly syncBatchId: string;
  readonly syncedAt: string;
  readonly actorId: string;
  readonly territoryScope: readonly string[];
  readonly records: readonly R26CrmSyncAccountRecord[];
}

export interface HealthRollupResult {
  readonly accounts: readonly AccountHealthRollup[];
  readonly r38Summary: R38HealthSummary;
  readonly r26SyncPayload: R26CrmSyncPayload;
}

export interface RollupQueryOptions {
  readonly territory?: string;
  readonly includeZeroResponseAccounts?: boolean;
  readonly generatedAt?: string;
}
