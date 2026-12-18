export const PLATFORM_CODES = ["P1", "P6", "P7"] as const;
export type PlatformCode = (typeof PLATFORM_CODES)[number];

export const PARTNER_CODES = ["R07", "R16", "R21", "R26", "R33", "R37"] as const;
export type PartnerRepoCode = (typeof PARTNER_CODES)[number];

export const PARTNER_HEALTH_STATUSES = ["healthy", "degraded", "down"] as const;
export type PartnerHealthStatus = (typeof PARTNER_HEALTH_STATUSES)[number];

export const HIPAA_ENFORCEMENT_MODES = ["strip", "block"] as const;
export type HipaaEnforcementMode = (typeof HIPAA_ENFORCEMENT_MODES)[number];

export const REBAC_RELATIONS = ["emit", "read", "admin", "clinical_emit", "drain"] as const;
export type RebacRelation = (typeof REBAC_RELATIONS)[number];

export interface PartnerDescriptor {
  readonly code: PartnerRepoCode;
  readonly platform: PlatformCode;
  readonly hipaaEligible: boolean;
  readonly role: string;
}

export const PARTNER_CATALOG: Readonly<Record<PartnerRepoCode, PartnerDescriptor>> = {
  R07: {
    code: "R07",
    platform: "P1",
    hipaaEligible: false,
    role: "growth-revops-crm",
  },
  R16: {
    code: "R16",
    platform: "P1",
    hipaaEligible: false,
    role: "marketing-attribution",
  },
  R21: {
    code: "R21",
    platform: "P6",
    hipaaEligible: false,
    role: "experimentation-flags",
  },
  R26: {
    code: "R26",
    platform: "P6",
    hipaaEligible: false,
    role: "telemetry-analytics",
  },
  R33: {
    code: "R33",
    platform: "P7",
    hipaaEligible: true,
    role: "clinical-ehr-vault",
  },
  R37: {
    code: "R37",
    platform: "P7",
    hipaaEligible: true,
    role: "hipaa-audit-ledger",
  },
} as const;

export const DEFAULT_PHI_FIELDS = [
  "patientName",
  "ssn",
  "dob",
  "mrn",
  "medicalRecordNumber",
  "diagnosis",
  "clinicalNotes",
  "insuranceId",
  "patientEmail",
  "patientPhone",
] as const;

export interface RebacGrantInput {
  readonly tenantId: string;
  readonly actorId: string;
  readonly relation: RebacRelation;
  readonly resourceType: string;
  readonly hipaaAuthorized?: boolean;
  readonly grantedAt?: string;
}

export interface RebacGrant {
  readonly grantId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly relation: RebacRelation;
  readonly resourceType: string;
  readonly hipaaAuthorized: boolean;
  readonly grantedAt: string;
}

export interface PartnerHealthRecord {
  readonly tenantId: string;
  readonly partner: PartnerRepoCode;
  readonly status: PartnerHealthStatus;
  readonly reason?: string;
  readonly updatedAt: string;
}

export interface CloudEventEnvelope<TData extends Record<string, unknown> = Record<string, unknown>> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: `r22.${string}`;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly tenantid: string;
  readonly platform: PlatformCode;
  readonly targetpartner: PartnerRepoCode;
  readonly hipaasanitized: boolean;
  readonly data: TData;
}

export interface EmitXmEventInput {
  readonly tenantId: string;
  readonly actorId: string;
  readonly relation: RebacRelation;
  readonly resourceType: string;
  readonly eventType: string;
  readonly platform: PlatformCode;
  readonly targetPartners?: readonly PartnerRepoCode[];
  readonly subject?: string;
  readonly source?: string;
  readonly payload: Record<string, unknown>;
  readonly hipaaMode?: HipaaEnforcementMode;
  readonly extraPhiFields?: readonly string[];
  readonly occurredAt?: string;
}

export interface PartnerDeliveryOutcome {
  readonly partner: PartnerRepoCode;
  readonly status: "delivered" | "queued" | "blocked";
  readonly eventId?: string;
  readonly envelope?: CloudEventEnvelope;
  readonly strippedPhiFields: readonly string[];
  readonly reason?: string;
}

export interface EmitXmEventResult {
  readonly allowed: boolean;
  readonly status: "delivered" | "queued" | "partial" | "denied" | "blocked";
  readonly tenantId: string;
  readonly platform: PlatformCode;
  readonly reason?: string;
  readonly outcomes: readonly PartnerDeliveryOutcome[];
}

export interface OutboxEntry {
  readonly outboxId: string;
  readonly tenantId: string;
  readonly partner: PartnerRepoCode;
  readonly envelope: CloudEventEnvelope;
  readonly strippedPhiFields: readonly string[];
  readonly queuedAt: string;
  readonly attempts: number;
}

export interface DrainOutboxResult {
  readonly tenantId: string;
  readonly drainedCount: number;
  readonly remainingCount: number;
  readonly drainedIds: readonly string[];
  readonly skippedPartners: readonly PartnerRepoCode[];
}

export interface L1CachedProjection {
  readonly tenantId: string;
  readonly lastEventId: string | null;
  readonly lastEventType: string | null;
  readonly lastUpdatedAt: string | null;
  readonly deliveredCount: number;
  readonly queuedCount: number;
  readonly servingFromL1Cache: boolean;
  readonly byPlatform: Readonly<Record<PlatformCode, number>>;
  readonly byPartner: Readonly<Record<PartnerRepoCode, number>>;
}

export interface TenantSyncStatus {
  readonly tenantId: string;
  readonly outboxDepth: number;
  readonly outboxEntries: readonly OutboxEntry[];
  readonly partnerHealth: readonly PartnerHealthRecord[];
  readonly l1Summary: L1CachedProjection;
  readonly rebacGrantCount: number;
}
