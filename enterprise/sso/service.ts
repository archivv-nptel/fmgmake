import {
  type EnterpriseSsoRepository,
  InMemoryEnterpriseSsoRepository,
  computeAuditEntryHash,
  computeDeterministicHash,
} from "./repository";
import {
  type ActorContext,
  type AuditChainVerificationResult,
  type AuditLogEntry,
  type EnterpriseSsoCloudEvent,
  GENESIS_AUDIT_HASH,
  type HealthUpdateResult,
  type IdpAssertionEvaluationRequest,
  type IdpAssertionEvaluationResult,
  type IdpConfig,
  type IdpHealthStatus,
  type IdpValidationResult,
  type OidcIdpConfig,
  R22_F27_CLOUDEVENT_SOURCE,
  R22_F27_CLOUDEVENT_TYPE,
  R22_F27_OWNERSHIP,
  type RebacTupleRecord,
  type RegisterIdpResult,
  SCIM_PROPAGATION_SLA_MS,
  SCIM_SYNC_TABLE_NAME,
  type SamlIdpConfig,
  type ScimGroupResource,
  type ScimSyncBatchRecord,
  type ScimSyncRequest,
  type ScimSyncResult,
  type ScimUserResource,
  type SlaTrackerSummary,
  type StoredIdpConfig,
} from "./types";

function isHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function hasPemCertificateMarkers(cert: string): boolean {
  const trimmed = cert.trim();
  return (
    trimmed.includes("-----BEGIN CERTIFICATE-----") &&
    trimmed.includes("-----END CERTIFICATE-----") &&
    trimmed.length >= 64
  );
}

function validateSamlConfig(config: SamlIdpConfig): IdpValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!config.idpId.trim() || !config.tenantId.trim()) {
    errors.push("SAML config requires non-empty idpId and tenantId.");
  }
  if (!isHttpsUrl(config.entityId)) {
    errors.push("SAML entityId must be a valid HTTPS URI.");
  }
  if (!isHttpsUrl(config.ssoUrl)) {
    errors.push("SAML ssoUrl must be a valid HTTPS URL.");
  }
  if (config.sloUrl !== undefined && !isHttpsUrl(config.sloUrl)) {
    errors.push("SAML sloUrl must be a valid HTTPS URL when provided.");
  }
  if (!hasPemCertificateMarkers(config.x509Certificate)) {
    errors.push("SAML x509Certificate must contain valid PEM markers.");
  }
  if (config.clockSkewSeconds !== undefined && config.clockSkewSeconds > 300) {
    warnings.push("SAML clockSkewSeconds exceeds recommended 300s ceiling.");
  }

  return {
    valid: errors.length === 0,
    protocol: "SAML_2_0",
    errors,
    warnings,
  };
}

function validateOidcConfig(config: OidcIdpConfig): IdpValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!config.idpId.trim() || !config.tenantId.trim() || !config.clientId.trim()) {
    errors.push("OIDC config requires non-empty idpId, tenantId, and clientId.");
  }
  if (!isHttpsUrl(config.issuer)) {
    errors.push("OIDC issuer must be a valid HTTPS URL.");
  }
  if (!isHttpsUrl(config.authorizationEndpoint) || !isHttpsUrl(config.tokenEndpoint)) {
    errors.push("OIDC authorizationEndpoint and tokenEndpoint must be HTTPS URLs.");
  }
  if (!isHttpsUrl(config.jwksUri)) {
    errors.push("OIDC jwksUri must be a valid HTTPS URL.");
  }
  if (!config.scopes.includes("openid")) {
    errors.push('OIDC scopes must include "openid".');
  }
  if (!config.scopes.includes("email")) {
    warnings.push('OIDC scopes omit "email"; SCIM email reconciliation may degrade.');
  }

  return {
    valid: errors.length === 0,
    protocol: "OIDC",
    errors,
    warnings,
  };
}

function validateScimUser(user: ScimUserResource): string | undefined {
  if (!user.externalId.trim() || !user.userName.trim()) {
    return "SCIM user missing externalId or userName.";
  }
  if (!user.email.includes("@")) {
    return `SCIM user "${user.externalId}" has invalid email.`;
  }
  return undefined;
}

function validateScimGroup(group: ScimGroupResource, tenantId: string): string | undefined {
  if (!group.externalId.trim() || !group.rebacRelation.trim()) {
    return "SCIM group missing externalId or rebacRelation.";
  }
  const expectedPrefix = `tenant:${tenantId}:`;
  if (!group.resourceObject.startsWith(expectedPrefix)) {
    return `SCIM group "${group.externalId}" violates [SES-1] tenant namespace "${expectedPrefix}".`;
  }
  return undefined;
}

function buildUserRoleTuples(
  request: ScimSyncRequest,
  user: ScimUserResource,
  syncedAt: string
): readonly RebacTupleRecord[] {
  if (!user.active) {
    return [];
  }
  return user.roles.map((role) => {
    const object = `tenant:${request.tenantId}:org`;
    const subject = `user:${request.tenantId}:${user.externalId}`;
    const tupleId = computeDeterministicHash(
      `${request.tenantId}|${request.idpId}|tenant_role|${object}|${role}|${subject}`
    );
    return {
      tableName: SCIM_SYNC_TABLE_NAME,
      tupleId,
      tenantId: request.tenantId,
      idpId: request.idpId,
      namespace: "tenant_role",
      object,
      relation: role,
      subject,
      sourceScimId: user.externalId,
      syncedAt,
    };
  });
}

function buildGroupMemberTuples(
  request: ScimSyncRequest,
  group: ScimGroupResource,
  activeUserIds: ReadonlySet<string>,
  syncedAt: string
): readonly RebacTupleRecord[] {
  const tuples: RebacTupleRecord[] = [];
  for (const memberId of group.memberExternalIds) {
    if (!activeUserIds.has(memberId)) {
      continue;
    }
    const subject = `user:${request.tenantId}:${memberId}`;
    const tupleId = computeDeterministicHash(
      `${request.tenantId}|${request.idpId}|${group.resourceNamespace}|${group.resourceObject}|${group.rebacRelation}|${subject}`
    );
    tuples.push({
      tableName: SCIM_SYNC_TABLE_NAME,
      tupleId,
      tenantId: request.tenantId,
      idpId: request.idpId,
      namespace: group.resourceNamespace,
      object: group.resourceObject,
      relation: group.rebacRelation,
      subject,
      sourceScimId: group.externalId,
      syncedAt,
    });
  }
  return tuples;
}

function verifySingleAuditLink(
  entry: AuditLogEntry,
  expectedSequence: number,
  expectedPreviousHash: string
): string | undefined {
  if (entry.sequence !== expectedSequence) {
    return `Expected sequence ${expectedSequence} but found ${entry.sequence}.`;
  }
  if (entry.previousHash !== expectedPreviousHash) {
    return `Broken hash chain link at sequence ${entry.sequence}.`;
  }
  const recomputed = computeAuditEntryHash({
    sequence: entry.sequence,
    tenantId: entry.tenantId,
    timestamp: entry.timestamp,
    actorId: entry.actorId,
    action: entry.action,
    resourceId: entry.resourceId,
    outcome: entry.outcome,
    details: entry.details,
    previousHash: entry.previousHash,
  });
  if (recomputed !== entry.entryHash) {
    return `Audit payload digest mismatch at sequence ${entry.sequence}.`;
  }
  return undefined;
}

export class EnterpriseSsoService {
  private readonly repository: EnterpriseSsoRepository;
  private readonly nowIso: () => string;
  private readonly nowMs: () => number;

  constructor(
    repository: EnterpriseSsoRepository = new InMemoryEnterpriseSsoRepository(),
    clock?: { readonly nowIso?: () => string; readonly nowMs?: () => number }
  ) {
    this.repository = repository;
    this.nowIso = clock?.nowIso ?? (() => new Date().toISOString());
    this.nowMs = clock?.nowMs ?? (() => Date.now());
  }

  validateIdpConfig(config: IdpConfig): IdpValidationResult {
    if (config.protocol === "SAML_2_0") {
      return validateSamlConfig(config);
    }
    return validateOidcConfig(config);
  }

  private enforceTenantIsolation(
    actor: ActorContext,
    targetTenantId: string,
    resourceId: string
  ): AuditLogEntry | undefined {
    if (actor.actorTenantId === targetTenantId) {
      return undefined;
    }
    return this.repository.appendAuditEntry({
      tenantId: targetTenantId,
      timestamp: this.nowIso(),
      actorId: actor.actorId,
      action: "TENANT_ISOLATION_DENIED",
      resourceId,
      outcome: "DENIED",
      details: `[SES-1] Actor tenant "${actor.actorTenantId}" denied access to "${targetTenantId}".`,
    });
  }

  private emitCloudEvent(
    subject: string,
    data: Readonly<Record<string, string | number | boolean>>
  ): EnterpriseSsoCloudEvent {
    const time = this.nowIso();
    const id = `evt-${computeDeterministicHash(`${subject}|${time}|${JSON.stringify(data)}`).slice(0, 24)}`;
    const event: EnterpriseSsoCloudEvent = {
      specversion: "1.0",
      type: R22_F27_CLOUDEVENT_TYPE,
      source: R22_F27_CLOUDEVENT_SOURCE,
      id,
      time,
      datacontenttype: "application/json",
      subject,
      data,
    };
    this.repository.saveCloudEvent(event);
    return event;
  }

  registerIdpConfig(actor: ActorContext, config: IdpConfig): RegisterIdpResult {
    const isolationDenial = this.enforceTenantIsolation(actor, config.tenantId, config.idpId);
    if (isolationDenial) {
      return {
        ok: false,
        errorCode: "TENANT_ISOLATION_VIOLATION",
        errors: [isolationDenial.details],
        warnings: [],
        auditEntryHash: isolationDenial.entryHash,
      };
    }

    const validation = this.validateIdpConfig(config);
    if (!validation.valid) {
      return {
        ok: false,
        errorCode: "INVALID_IDP_CONFIG",
        errors: validation.errors,
        warnings: validation.warnings,
      };
    }

    const timestamp = this.nowIso();
    const record: StoredIdpConfig = {
      config,
      healthStatus: "HEALTHY",
      healthReason: "IdP configuration validated and active.",
      registeredAt: timestamp,
      updatedAt: timestamp,
    };
    this.repository.saveIdpConfig(record);

    const audit = this.repository.appendAuditEntry({
      tenantId: config.tenantId,
      timestamp,
      actorId: actor.actorId,
      action: "IDP_CONFIG_REGISTERED",
      resourceId: config.idpId,
      outcome: "SUCCESS",
      details: `Registered ${config.protocol} IdP "${config.displayName}".`,
    });

    const event = this.emitCloudEvent(`idp/${config.tenantId}/${config.idpId}`, {
      action: "IDP_CONFIG_REGISTERED",
      tenantId: config.tenantId,
      idpId: config.idpId,
      protocol: config.protocol,
      auditEntryHash: audit.entryHash,
    });

    return {
      ok: true,
      errors: [],
      warnings: validation.warnings,
      record,
      auditEntryHash: audit.entryHash,
      cloudEventId: event.id,
    };
  }

  setIdpHealthStatus(
    actor: ActorContext,
    tenantId: string,
    idpId: string,
    status: IdpHealthStatus,
    reason = "Status updated by operator."
  ): HealthUpdateResult {
    const isolationDenial = this.enforceTenantIsolation(actor, tenantId, idpId);
    if (isolationDenial) {
      return {
        ok: false,
        errorCode: "TENANT_ISOLATION_VIOLATION",
        message: isolationDenial.details,
        auditEntryHash: isolationDenial.entryHash,
      };
    }

    const timestamp = this.nowIso();
    const updated = this.repository.updateIdpHealth(tenantId, idpId, status, reason, timestamp);
    if (!updated) {
      return {
        ok: false,
        errorCode: "IDP_NOT_FOUND",
        message: `IdP "${idpId}" not found for tenant "${tenantId}".`,
      };
    }

    const audit = this.repository.appendAuditEntry({
      tenantId,
      timestamp,
      actorId: actor.actorId,
      action: "IDP_HEALTH_UPDATED",
      resourceId: idpId,
      outcome: "SUCCESS",
      details: `IdP health transitioned to ${status}: ${reason}`,
    });

    const event = this.emitCloudEvent(`idp-health/${tenantId}/${idpId}`, {
      action: "IDP_HEALTH_UPDATED",
      tenantId,
      idpId,
      healthStatus: status,
      auditEntryHash: audit.entryHash,
    });

    return {
      ok: true,
      record: updated,
      auditEntryHash: audit.entryHash,
      cloudEventId: event.id,
    };
  }

  evaluateIdpAssertion(
    actor: ActorContext,
    request: IdpAssertionEvaluationRequest
  ): IdpAssertionEvaluationResult {
    const isolationDenial = this.enforceTenantIsolation(actor, request.tenantId, request.idpId);
    if (isolationDenial) {
      return {
        allowed: false,
        tenantId: request.tenantId,
        idpId: request.idpId,
        subjectId: request.subjectId,
        fallbackMode: "FAIL_CLOSED",
        healthStatus: "UNAVAILABLE",
        reason: isolationDenial.details,
        auditEntryHash: isolationDenial.entryHash,
      };
    }

    const stored = this.repository.getIdpConfig(request.tenantId, request.idpId);
    const healthStatus: IdpHealthStatus = stored ? stored.healthStatus : "UNAVAILABLE";
    const timestamp = this.nowIso();

    if (!stored || stored.healthStatus !== "HEALTHY") {
      const reason = stored
        ? `[SES-2] Fail-closed: IdP "${request.idpId}" is ${stored.healthStatus} (${stored.healthReason}).`
        : `[SES-2] Fail-closed: IdP "${request.idpId}" is not registered.`;
      const audit = this.repository.appendAuditEntry({
        tenantId: request.tenantId,
        timestamp,
        actorId: actor.actorId,
        action: "IDP_ASSERTION_DENIED_FAIL_CLOSED",
        resourceId: request.idpId,
        outcome: "DENIED",
        details: reason,
      });
      const event = this.emitCloudEvent(`assertion/${request.tenantId}/${request.idpId}`, {
        action: "IDP_ASSERTION_DENIED_FAIL_CLOSED",
        tenantId: request.tenantId,
        idpId: request.idpId,
        subjectId: request.subjectId,
        healthStatus,
        fallbackMode: "FAIL_CLOSED",
      });
      return {
        allowed: false,
        tenantId: request.tenantId,
        idpId: request.idpId,
        subjectId: request.subjectId,
        fallbackMode: "FAIL_CLOSED",
        healthStatus,
        reason,
        auditEntryHash: audit.entryHash,
        cloudEventId: event.id,
      };
    }

    const audit = this.repository.appendAuditEntry({
      tenantId: request.tenantId,
      timestamp,
      actorId: actor.actorId,
      action: "IDP_ASSERTION_ALLOWED",
      resourceId: request.idpId,
      outcome: "SUCCESS",
      details: `Verified assertion "${request.assertionId}" for subject "${request.subjectId}".`,
    });

    return {
      allowed: true,
      tenantId: request.tenantId,
      idpId: request.idpId,
      subjectId: request.subjectId,
      fallbackMode: "NONE",
      healthStatus: "HEALTHY",
      reason: "Assertion validated against healthy IdP.",
      auditEntryHash: audit.entryHash,
    };
  }

  private validateScimBatch(request: ScimSyncRequest): readonly string[] {
    const errors: string[] = [];
    if (!request.batchId.trim()) {
      errors.push("SCIM sync requires non-empty batchId.");
    }
    for (const user of request.users) {
      const err = validateScimUser(user);
      if (err) {
        errors.push(err);
      }
    }
    for (const group of request.groups) {
      const err = validateScimGroup(group, request.tenantId);
      if (err) {
        errors.push(err);
      }
    }
    return errors;
  }

  private buildNextTuples(request: ScimSyncRequest, syncedAt: string): readonly RebacTupleRecord[] {
    const activeUserIds = new Set<string>();
    const tuples: RebacTupleRecord[] = [];
    for (const user of request.users) {
      if (user.active) {
        activeUserIds.add(user.externalId);
      }
      tuples.push(...buildUserRoleTuples(request, user, syncedAt));
    }
    for (const group of request.groups) {
      tuples.push(...buildGroupMemberTuples(request, group, activeUserIds, syncedAt));
    }
    return tuples;
  }

  syncScimToRebac(actor: ActorContext, request: ScimSyncRequest): ScimSyncResult {
    const startMs = this.nowMs();
    const isolationDenial = this.enforceTenantIsolation(actor, request.tenantId, request.idpId);
    if (isolationDenial) {
      return {
        ok: false,
        tableName: SCIM_SYNC_TABLE_NAME,
        batchId: request.batchId,
        committed: false,
        errorCode: "TENANT_ISOLATION_VIOLATION",
        errors: [isolationDenial.details],
        tuplesWritten: 0,
        tuplesRevoked: 0,
        activeTupleCount: this.repository.listTuples(request.tenantId).length,
        durationMs: 0,
        slaCompliant: true,
        auditEntryHash: isolationDenial.entryHash,
      };
    }

    const storedIdp = this.repository.getIdpConfig(request.tenantId, request.idpId);
    if (!storedIdp) {
      return {
        ok: false,
        tableName: SCIM_SYNC_TABLE_NAME,
        batchId: request.batchId,
        committed: false,
        errorCode: "IDP_NOT_FOUND",
        errors: [`IdP "${request.idpId}" is not registered for tenant "${request.tenantId}".`],
        tuplesWritten: 0,
        tuplesRevoked: 0,
        activeTupleCount: this.repository.listTuples(request.tenantId).length,
        durationMs: 0,
        slaCompliant: true,
      };
    }

    const syncedAt = this.nowIso();
    const batchErrors = this.validateScimBatch(request);
    if (batchErrors.length > 0) {
      const durationMs = request.simulatedPropagationMs ?? Math.max(0, this.nowMs() - startMs);
      const rollbackRecord: ScimSyncBatchRecord = {
        tableName: SCIM_SYNC_TABLE_NAME,
        batchId: request.batchId,
        tenantId: request.tenantId,
        idpId: request.idpId,
        committed: false,
        tuplesWritten: 0,
        tuplesRevoked: 0,
        durationMs,
        slaCompliant: durationMs < SCIM_PROPAGATION_SLA_MS,
        syncedAt,
      };
      this.repository.recordBatch(rollbackRecord);
      const audit = this.repository.appendAuditEntry({
        tenantId: request.tenantId,
        timestamp: syncedAt,
        actorId: actor.actorId,
        action: "SCIM_SYNC_ROLLED_BACK",
        resourceId: request.batchId,
        outcome: "FAILED",
        details: `Atomic rollback (${batchErrors.length} error(s)): ${batchErrors[0] ?? "validation failed"}`,
      });
      return {
        ok: false,
        tableName: SCIM_SYNC_TABLE_NAME,
        batchId: request.batchId,
        committed: false,
        errorCode: "SCIM_BATCH_VALIDATION_FAILED",
        errors: batchErrors,
        tuplesWritten: 0,
        tuplesRevoked: 0,
        activeTupleCount: this.repository.listTuples(request.tenantId).length,
        durationMs,
        slaCompliant: durationMs < SCIM_PROPAGATION_SLA_MS,
        auditEntryHash: audit.entryHash,
      };
    }

    const nextTuples = this.buildNextTuples(request, syncedAt);
    const durationMs = request.simulatedPropagationMs ?? Math.max(0, this.nowMs() - startMs);
    const slaCompliant = durationMs < SCIM_PROPAGATION_SLA_MS;
    const previousIdpTuples = this.repository
      .listTuples(request.tenantId)
      .filter((tuple) => tuple.idpId === request.idpId);
    const nextTupleIds = new Set(nextTuples.map((tuple) => tuple.tupleId));
    const tuplesRevoked = previousIdpTuples.filter((tuple) => !nextTupleIds.has(tuple.tupleId)).length;

    const batchRecord: ScimSyncBatchRecord = {
      tableName: SCIM_SYNC_TABLE_NAME,
      batchId: request.batchId,
      tenantId: request.tenantId,
      idpId: request.idpId,
      committed: true,
      tuplesWritten: nextTuples.length,
      tuplesRevoked,
      durationMs,
      slaCompliant,
      syncedAt,
    };

    const { activeCount } = this.repository.replaceIdpTuplesAtomically(
      request.tenantId,
      request.idpId,
      nextTuples,
      batchRecord
    );

    this.repository.recordSlaSample({
      tenantId: request.tenantId,
      batchId: request.batchId,
      durationMs,
      withinSla: slaCompliant,
      recordedAt: syncedAt,
    });

    const audit = this.repository.appendAuditEntry({
      tenantId: request.tenantId,
      timestamp: syncedAt,
      actorId: actor.actorId,
      action: "SCIM_SYNC_COMMITTED",
      resourceId: request.batchId,
      outcome: "SUCCESS",
      details: `Committed ${nextTuples.length} tuple(s), revoked ${tuplesRevoked}, duration=${durationMs}ms.`,
    });

    const event = this.emitCloudEvent(`scim-sync/${request.tenantId}/${request.batchId}`, {
      action: "SCIM_SYNC_COMMITTED",
      tableName: SCIM_SYNC_TABLE_NAME,
      tenantId: request.tenantId,
      idpId: request.idpId,
      batchId: request.batchId,
      tuplesWritten: nextTuples.length,
      tuplesRevoked,
      durationMs,
      slaCompliant,
      auditEntryHash: audit.entryHash,
    });

    return {
      ok: true,
      tableName: SCIM_SYNC_TABLE_NAME,
      batchId: request.batchId,
      committed: true,
      errors: [],
      tuplesWritten: nextTuples.length,
      tuplesRevoked,
      activeTupleCount: activeCount,
      durationMs,
      slaCompliant,
      auditEntryHash: audit.entryHash,
      cloudEventId: event.id,
    };
  }

  verifyAuditLogChain(actor: ActorContext, tenantId: string): AuditChainVerificationResult {
    if (actor.actorTenantId !== tenantId) {
      return {
        valid: false,
        tenantId,
        checkedCount: 0,
        headHash: GENESIS_AUDIT_HASH,
        reason: `[SES-1] Actor tenant "${actor.actorTenantId}" cannot verify audit chain for "${tenantId}".`,
      };
    }

    const entries = this.repository.listAuditEntries(tenantId);
    let expectedPreviousHash = GENESIS_AUDIT_HASH;
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (!entry) {
        continue;
      }
      const error = verifySingleAuditLink(entry, index + 1, expectedPreviousHash);
      if (error) {
        this.emitCloudEvent(`audit-tamper/${tenantId}/${entry.sequence}`, {
          action: "AUDIT_CHAIN_TAMPER_DETECTED",
          tenantId,
          brokenAtSequence: entry.sequence,
          reason: error,
        });
        return {
          valid: false,
          tenantId,
          checkedCount: index + 1,
          headHash: entry.entryHash,
          brokenAtSequence: entry.sequence,
          reason: error,
        };
      }
      expectedPreviousHash = entry.entryHash;
    }

    return {
      valid: true,
      tenantId,
      checkedCount: entries.length,
      headHash: expectedPreviousHash,
    };
  }

  listTenantTuples(
    actor: ActorContext,
    tenantId: string
  ):
    | { readonly ok: true; readonly tuples: readonly RebacTupleRecord[] }
    | { readonly ok: false; readonly errorCode: string; readonly message: string } {
    const isolationDenial = this.enforceTenantIsolation(actor, tenantId, "rebac-tuples");
    if (isolationDenial) {
      return {
        ok: false,
        errorCode: "TENANT_ISOLATION_VIOLATION",
        message: isolationDenial.details,
      };
    }
    return {
      ok: true,
      tuples: this.repository.listTuples(tenantId),
    };
  }

  getAuditLog(
    actor: ActorContext,
    tenantId: string
  ):
    | { readonly ok: true; readonly entries: readonly AuditLogEntry[] }
    | { readonly ok: false; readonly errorCode: string; readonly message: string } {
    const isolationDenial = this.enforceTenantIsolation(actor, tenantId, "audit-log");
    if (isolationDenial) {
      return {
        ok: false,
        errorCode: "TENANT_ISOLATION_VIOLATION",
        message: isolationDenial.details,
      };
    }
    return {
      ok: true,
      entries: this.repository.listAuditEntries(tenantId),
    };
  }

  getSlaSummary(tenantId?: string): SlaTrackerSummary {
    const samples = this.repository.listSlaSamples(tenantId);
    if (samples.length === 0) {
      return {
        targetMs: SCIM_PROPAGATION_SLA_MS,
        totalSyncs: 0,
        withinSlaCount: 0,
        breachedSlaCount: 0,
        avgLatencyMs: 0,
        p95LatencyMs: 0,
        maxLatencyMs: 0,
        slaCompliant: true,
      };
    }

    const sortedLatencies = samples.map((sample) => sample.durationMs).toSorted((a, b) => a - b);
    const totalLatency = sortedLatencies.reduce((acc, value) => acc + value, 0);
    const withinSlaCount = samples.filter((sample) => sample.withinSla).length;
    const breachedSlaCount = samples.length - withinSlaCount;
    const p95Index = Math.min(
      sortedLatencies.length - 1,
      Math.max(0, Math.ceil(sortedLatencies.length * 0.95) - 1)
    );
    const maxLatencyMs = sortedLatencies[sortedLatencies.length - 1] ?? 0;
    const p95LatencyMs = sortedLatencies[p95Index] ?? 0;

    return {
      targetMs: SCIM_PROPAGATION_SLA_MS,
      totalSyncs: samples.length,
      withinSlaCount,
      breachedSlaCount,
      avgLatencyMs: Number((totalLatency / samples.length).toFixed(2)),
      p95LatencyMs,
      maxLatencyMs,
      slaCompliant: breachedSlaCount === 0,
    };
  }

  getCloudEvents(tenantId?: string): readonly EnterpriseSsoCloudEvent[] {
    return this.repository.listCloudEvents(tenantId);
  }

  getStatusSnapshot(tenantId?: string): {
    readonly ownership: typeof R22_F27_OWNERSHIP;
    readonly tableName: typeof SCIM_SYNC_TABLE_NAME;
    readonly cloudEventType: typeof R22_F27_CLOUDEVENT_TYPE;
    readonly registeredIdpCount: number;
    readonly cloudEventCount: number;
    readonly sla: SlaTrackerSummary;
  } {
    return {
      ownership: R22_F27_OWNERSHIP,
      tableName: SCIM_SYNC_TABLE_NAME,
      cloudEventType: R22_F27_CLOUDEVENT_TYPE,
      registeredIdpCount: this.repository.listIdpConfigs(tenantId).length,
      cloudEventCount: this.repository.listCloudEvents(tenantId).length,
      sla: this.getSlaSummary(tenantId),
    };
  }
}

export function createEnterpriseSsoService(
  repository?: EnterpriseSsoRepository,
  clock?: { readonly nowIso?: () => string; readonly nowMs?: () => number }
): EnterpriseSsoService {
  return new EnterpriseSsoService(repository, clock);
}
