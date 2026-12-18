export const R22_F27_OWNERSHIP = {
  owner: "R22",
  ownershipCode: "OWN-19",
  contract: "contracts.auth.rebac.grpc.v1",
  canonicalRole: "CANONICAL-OWNER",
  featureId: "R22-F27",
} as const;

export const SCIM_SYNC_TABLE_NAME = "fmgmake_enterprise_scim_sync_f27";

export const R22_F27_CLOUDEVENT_TYPE = "com.meridian.r22.sso_saml_oidc_scim_immutable_audit_log.v1";

export const R22_F27_CLOUDEVENT_SOURCE = "urn:meridian:r22:own-19:enterprise-sso";

export const SCIM_PROPAGATION_SLA_MS = 50;

export const GENESIS_AUDIT_HASH = "0000000000000000000000000000000000000000000000000000000000000000";

export type IdpProtocol = "SAML_2_0" | "OIDC";

export type IdpHealthStatus = "HEALTHY" | "DEGRADED" | "UNAVAILABLE";

export interface ActorContext {
  readonly actorId: string;
  readonly actorTenantId: string;
  readonly roles: readonly string[];
}

export interface SamlIdpConfig {
  readonly protocol: "SAML_2_0";
  readonly idpId: string;
  readonly tenantId: string;
  readonly displayName: string;
  readonly entityId: string;
  readonly ssoUrl: string;
  readonly sloUrl?: string;
  readonly x509Certificate: string;
  readonly nameIdFormat: string;
  readonly clockSkewSeconds?: number;
}

export interface OidcIdpConfig {
  readonly protocol: "OIDC";
  readonly idpId: string;
  readonly tenantId: string;
  readonly displayName: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly scopes: readonly string[];
}

export type IdpConfig = SamlIdpConfig | OidcIdpConfig;

export interface StoredIdpConfig {
  readonly config: IdpConfig;
  readonly healthStatus: IdpHealthStatus;
  readonly healthReason: string;
  readonly registeredAt: string;
  readonly updatedAt: string;
}

export interface IdpValidationResult {
  readonly valid: boolean;
  readonly protocol: IdpProtocol;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

export interface ScimUserResource {
  readonly externalId: string;
  readonly userName: string;
  readonly active: boolean;
  readonly email: string;
  readonly roles: readonly string[];
}

export interface ScimGroupResource {
  readonly externalId: string;
  readonly displayName: string;
  readonly rebacRelation: string;
  readonly resourceNamespace: string;
  readonly resourceObject: string;
  readonly memberExternalIds: readonly string[];
}

export interface ScimSyncRequest {
  readonly tenantId: string;
  readonly idpId: string;
  readonly batchId: string;
  readonly users: readonly ScimUserResource[];
  readonly groups: readonly ScimGroupResource[];
  readonly simulatedPropagationMs?: number;
}

export interface RebacTupleRecord {
  readonly tableName: typeof SCIM_SYNC_TABLE_NAME;
  readonly tupleId: string;
  readonly tenantId: string;
  readonly idpId: string;
  readonly namespace: string;
  readonly object: string;
  readonly relation: string;
  readonly subject: string;
  readonly sourceScimId: string;
  readonly syncedAt: string;
}

export interface ScimSyncBatchRecord {
  readonly tableName: typeof SCIM_SYNC_TABLE_NAME;
  readonly batchId: string;
  readonly tenantId: string;
  readonly idpId: string;
  readonly committed: boolean;
  readonly tuplesWritten: number;
  readonly tuplesRevoked: number;
  readonly durationMs: number;
  readonly slaCompliant: boolean;
  readonly syncedAt: string;
}

export interface ScimSyncResult {
  readonly ok: boolean;
  readonly tableName: typeof SCIM_SYNC_TABLE_NAME;
  readonly batchId: string;
  readonly committed: boolean;
  readonly errorCode?: string;
  readonly errors: readonly string[];
  readonly tuplesWritten: number;
  readonly tuplesRevoked: number;
  readonly activeTupleCount: number;
  readonly durationMs: number;
  readonly slaCompliant: boolean;
  readonly auditEntryHash?: string;
  readonly cloudEventId?: string;
}

export type AuditAction =
  | "IDP_CONFIG_REGISTERED"
  | "IDP_HEALTH_UPDATED"
  | "IDP_ASSERTION_ALLOWED"
  | "IDP_ASSERTION_DENIED_FAIL_CLOSED"
  | "SCIM_SYNC_COMMITTED"
  | "SCIM_SYNC_ROLLED_BACK"
  | "TENANT_ISOLATION_DENIED"
  | "AUDIT_CHAIN_VERIFIED"
  | "AUDIT_CHAIN_TAMPER_DETECTED";

export type AuditOutcome = "SUCCESS" | "DENIED" | "FAILED";

export interface AuditLogEntry {
  readonly sequence: number;
  readonly tenantId: string;
  readonly timestamp: string;
  readonly actorId: string;
  readonly action: AuditAction;
  readonly resourceId: string;
  readonly outcome: AuditOutcome;
  readonly details: string;
  readonly previousHash: string;
  readonly entryHash: string;
}

export interface AuditChainVerificationResult {
  readonly valid: boolean;
  readonly tenantId: string;
  readonly checkedCount: number;
  readonly headHash: string;
  readonly brokenAtSequence?: number;
  readonly reason?: string;
}

export interface IdpAssertionEvaluationRequest {
  readonly tenantId: string;
  readonly idpId: string;
  readonly subjectId: string;
  readonly assertionId: string;
  readonly issuedAtIso: string;
}

export interface IdpAssertionEvaluationResult {
  readonly allowed: boolean;
  readonly tenantId: string;
  readonly idpId: string;
  readonly subjectId: string;
  readonly fallbackMode: "NONE" | "FAIL_CLOSED";
  readonly healthStatus: IdpHealthStatus;
  readonly reason: string;
  readonly auditEntryHash: string;
  readonly cloudEventId?: string;
}

export interface SlaPropagationSample {
  readonly tenantId: string;
  readonly batchId: string;
  readonly durationMs: number;
  readonly withinSla: boolean;
  readonly recordedAt: string;
}

export interface SlaTrackerSummary {
  readonly targetMs: number;
  readonly totalSyncs: number;
  readonly withinSlaCount: number;
  readonly breachedSlaCount: number;
  readonly avgLatencyMs: number;
  readonly p95LatencyMs: number;
  readonly maxLatencyMs: number;
  readonly slaCompliant: boolean;
}

export interface EnterpriseSsoCloudEvent {
  readonly specversion: "1.0";
  readonly type: typeof R22_F27_CLOUDEVENT_TYPE;
  readonly source: typeof R22_F27_CLOUDEVENT_SOURCE;
  readonly id: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly data: Readonly<Record<string, string | number | boolean>>;
}

export interface RegisterIdpResult {
  readonly ok: boolean;
  readonly errorCode?: string;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly record?: StoredIdpConfig;
  readonly auditEntryHash?: string;
  readonly cloudEventId?: string;
}

export interface HealthUpdateResult {
  readonly ok: boolean;
  readonly errorCode?: string;
  readonly message?: string;
  readonly record?: StoredIdpConfig;
  readonly auditEntryHash?: string;
  readonly cloudEventId?: string;
}
