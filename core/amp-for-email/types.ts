export const FEATURE_ID = "R22-F06" as const;
export const CONTRACT_TIER = "OWN-19" as const;
export const CLOUD_EVENT_TYPE = "com.meridian.r22.amp_for_email_interactive_1_click_polls.v1" as const;
export const P95_LATENCY_BUDGET_MS = 120 as const;

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export type PollStatus = "open" | "closed";

export interface PollOptionInput {
  readonly id: string;
  readonly label: string;
}

export interface PollOptionTally {
  readonly id: string;
  readonly label: string;
  readonly votes: number;
  readonly percentage: number;
}

export interface CompiledPollMarkup {
  readonly ampHtml: string;
  readonly staticHtml: string;
  readonly degradedMode: boolean;
}

export interface PollRecord {
  readonly pollId: string;
  readonly tenantId: string;
  readonly createdBy: string;
  readonly question: string;
  readonly options: readonly PollOptionInput[];
  readonly allowedSenders: readonly string[];
  readonly endpointBaseUrl: string;
  readonly status: PollStatus;
  readonly createdAt: string;
  readonly closedAt?: string;
}

export interface PollTallySnapshot {
  readonly pollId: string;
  readonly tenantId: string;
  readonly question: string;
  readonly status: PollStatus;
  readonly totalVotes: number;
  readonly options: readonly PollOptionTally[];
  readonly cursor: string;
  readonly degradedMode: boolean;
  readonly compiled: CompiledPollMarkup;
}

export interface VoteTokenPayload {
  readonly pollId: string;
  readonly tenantId: string;
  readonly recipientHash: string;
  readonly nonce: string;
  readonly expiresAtMs: number;
}

export interface CreatePollInput {
  readonly question: string;
  readonly options: readonly PollOptionInput[];
  readonly allowedSenders: readonly string[];
  readonly endpointBaseUrl: string;
}

export interface CastVoteInput {
  readonly pollId: string;
  readonly optionId: string;
  readonly voteToken: string;
  readonly ampEmailSender: string;
  readonly idempotencyKey: string;
}

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof CLOUD_EVENT_TYPE;
  readonly source: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly data: TData;
}

export interface CreatePollEventData {
  readonly action: "poll_created";
  readonly pollId: string;
  readonly tenantId: string;
  readonly optionCount: number;
}

export interface CastVoteEventData {
  readonly action: "vote_cast";
  readonly pollId: string;
  readonly tenantId: string;
  readonly optionId: string;
  readonly recipientHash: string;
}

export interface ClosePollEventData {
  readonly action: "poll_closed";
  readonly pollId: string;
  readonly tenantId: string;
  readonly totalVotes: number;
}

export interface DegradedModeEventData {
  readonly action: "degraded_mode_updated";
  readonly tenantId: string;
  readonly degradedMode: boolean;
}

export type PollEventData =
  | CreatePollEventData
  | CastVoteEventData
  | ClosePollEventData
  | DegradedModeEventData;

export type ServiceErrorCode = "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND" | "VALIDATION_ERROR" | "CONFLICT";

export class AmpPollServiceError extends Error {
  readonly code: ServiceErrorCode;
  readonly httpStatus: number;

  constructor(code: ServiceErrorCode, httpStatus: number, message: string) {
    super(message);
    this.name = "AmpPollServiceError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface LatencyMetrics {
  readonly sampleCount: number;
  readonly p95Ms: number;
  readonly withinSlo: boolean;
  readonly budgetMs: number;
}

export interface CreatePollResult {
  readonly poll: PollTallySnapshot;
  readonly deduplicated: boolean;
  readonly event: CloudEventEnvelope<CreatePollEventData>;
}

export interface VoteResult {
  readonly accepted: boolean;
  readonly deduplicated: boolean;
  readonly pollId: string;
  readonly optionId: string;
  readonly recipientHash: string;
  readonly tally: PollTallySnapshot;
  readonly event: CloudEventEnvelope<CastVoteEventData>;
}

export interface ClosePollResult {
  readonly poll: PollTallySnapshot;
  readonly event: CloudEventEnvelope<ClosePollEventData>;
}

export interface DegradedModeResult {
  readonly tenantId: string;
  readonly degradedMode: boolean;
  readonly event: CloudEventEnvelope<DegradedModeEventData>;
}

export interface ListPollsOptions {
  readonly pollId?: string;
  readonly cursor?: string;
}

export interface ListPollsResult {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly degradedMode: boolean;
  readonly cursor: string;
  readonly latency: LatencyMetrics;
  readonly polls: readonly PollTallySnapshot[];
}
