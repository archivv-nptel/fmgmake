import {
  CLOUDEVENT_TYPE,
  CONTRACT_SCHEMA,
  CONTRACT_TIER,
  FEATURE_ID,
  HOP_OVERHEAD_SLA_MS,
  INTEGRATION_WAVE,
  PEER_REPOS,
  PLATFORM_ID,
  REBAC_SDK_PACKAGE,
  STORAGE_MODEL,
} from "./types";
import type {
  BootstrapAdapterInput,
  BootstrapAdapterResult,
  ChaosDrillInput,
  ChaosDrillResult,
  CloudEventEnvelope,
  CreditPlanTier,
  CreditRolloverEntry,
  HopOverheadSlaMetrics,
  PeerBindingRecord,
  PeerRepoId,
  PlatformIntegrationSnapshot,
  PlatformOperatingMode,
  RebacActorContext,
  RouteCloudEventInput,
  RoutedCloudEventRecord,
  SetDegradedModeInput,
  UnbindPeerResult,
  UnifiedOidcClaims,
} from "./types";

export class PlatformIntegrationError extends Error {
  readonly code:
    | "INVALID_OIDC_TOKEN"
    | "TENANT_ISOLATION_VIOLATION"
    | "INVALID_CLOUDEVENT_TOPIC"
    | "PEER_NOT_BOUND"
    | "INVALID_INPUT";
  readonly statusCode: number;

  constructor(code: PlatformIntegrationError["code"], message: string, statusCode: number) {
    super(message);
    this.name = "PlatformIntegrationError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

interface PlanConfig {
  readonly l1AllocatedCredits: number;
  readonly rolloverCapRatio: number;
}

const PLAN_CONFIGS: Readonly<Record<CreditPlanTier, PlanConfig>> = {
  meridian_growth_149: {
    l1AllocatedCredits: 10_000,
    rolloverCapRatio: 0.25,
  },
  meridian_scale_299: {
    l1AllocatedCredits: 35_000,
    rolloverCapRatio: 0.4,
  },
  enterprise_custom: {
    l1AllocatedCredits: 150_000,
    rolloverCapRatio: 0.75,
  },
};

interface TenantIntegrationState {
  mode: PlatformOperatingMode;
  degradedReason: string | null;
  claims: UnifiedOidcClaims | null;
  bindings: Map<PeerRepoId, PeerBindingRecord>;
  events: RoutedCloudEventRecord[];
  rolloverLedger: CreditRolloverEntry[];
  chaosDrills: ChaosDrillResult[];
}

/**
 * Pure TypeScript 64-bit FNV-1a digest (no Node crypto dependency).
 */
export function computeFnv1aDigest(input: string): string {
  const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
  const FNV_PRIME = 0x100000001b3n;
  const MASK_64 = 0xffffffffffffffffn;

  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * FNV_PRIME) & MASK_64;
  }

  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
}

function decodeBase64UrlSegment(segment: string): string | null {
  if (segment.length === 0) {
    return null;
  }
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padLength = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLength);
  try {
    return globalThis.atob(padded);
  } catch {
    return null;
  }
}

interface ParsedOidcPayload {
  readonly sub: string;
  readonly tenantId: string;
  readonly iss: string;
  readonly aud: string;
  readonly exp: number;
  readonly roles: readonly string[];
}

function parseOidcTokenPayload(oidcToken: string, nowEpoch: number): ParsedOidcPayload {
  const trimmed = oidcToken.trim();
  if (trimmed.length === 0) {
    throw new PlatformIntegrationError("INVALID_OIDC_TOKEN", "OIDC token must be a non-empty string.", 400);
  }

  // Format 1: Compact 3-segment JWT-style token (<header>.<base64url-json-payload>.<signature>)
  const segments = trimmed.split(".");
  if (segments.length === 3) {
    const headerSeg = segments[0];
    const payloadSeg = segments[1];
    const sigSeg = segments[2];
    if (
      headerSeg !== undefined &&
      payloadSeg !== undefined &&
      sigSeg !== undefined &&
      headerSeg.length > 0 &&
      sigSeg.length > 0
    ) {
      const decoded = decodeBase64UrlSegment(payloadSeg);
      if (decoded !== null) {
        try {
          const parsed: unknown = JSON.parse(decoded);
          if (typeof parsed === "object" && parsed !== null) {
            const obj: Record<string, unknown> = Object.fromEntries(Object.entries(parsed));
            const sub = typeof obj["sub"] === "string" ? obj["sub"] : "";
            const tenantId =
              typeof obj["tenant_id"] === "string"
                ? obj["tenant_id"]
                : typeof obj["tenantId"] === "string"
                  ? obj["tenantId"]
                  : "";
            const iss = typeof obj["iss"] === "string" ? obj["iss"] : "https://oidc.meridian.platform";
            const aud = typeof obj["aud"] === "string" ? obj["aud"] : "meridian-p1-revenue-os";
            const exp =
              typeof obj["exp"] === "number" && Number.isFinite(obj["exp"]) ? obj["exp"] : nowEpoch + 3600;
            const rawRoles = Array.isArray(obj["roles"])
              ? obj["roles"].filter(
                  (item): item is string => typeof item === "string" && item.trim().length > 0
                )
              : ["platform:integrator"];

            if (sub.length > 0 && tenantId.length > 0) {
              return {
                sub,
                tenantId,
                iss,
                aud,
                exp,
                roles: rawRoles.toSorted(),
              };
            }
          }
        } catch {
          // Fall through to structured token format check
        }
      }
    }
  }

  // Format 2: Deterministic Meridian OIDC token `meridian.oidc.<tenantId>.<actorId>.<role1,role2>`
  if (trimmed.startsWith("meridian.oidc.")) {
    const parts = trimmed.split(".");
    const tenantPart = parts[2];
    const actorPart = parts[3];
    const rolesPart = parts[4];
    if (
      tenantPart !== undefined &&
      tenantPart.length > 0 &&
      actorPart !== undefined &&
      actorPart.length > 0
    ) {
      const roles =
        rolesPart !== undefined && rolesPart.length > 0
          ? rolesPart
              .split(",")
              .map((r) => r.trim())
              .filter((r) => r.length > 0)
              .toSorted()
          : ["platform:integrator"];
      return {
        sub: actorPart,
        tenantId: tenantPart,
        iss: "https://oidc.meridian.platform",
        aud: "meridian-p1-revenue-os",
        exp: nowEpoch + 3600,
        roles,
      };
    }
  }

  throw new PlatformIntegrationError(
    "INVALID_OIDC_TOKEN",
    "OIDC token failed validation. Provide a valid 3-segment JWT or meridian.oidc.<tenant>.<actor>[.<roles>] token.",
    400
  );
}

export class PlatformAdapter {
  private readonly tenantStates = new Map<string, TenantIntegrationState>();
  private readonly nowProvider: () => Date;

  constructor(nowProvider: () => Date = () => new Date()) {
    this.nowProvider = nowProvider;
  }

  private getOrCreateState(tenantId: string): TenantIntegrationState {
    const existing = this.tenantStates.get(tenantId);
    if (existing !== undefined) {
      return existing;
    }
    const created: TenantIntegrationState = {
      mode: "p1_connected",
      degradedReason: null,
      claims: null,
      bindings: new Map(),
      events: [],
      rolloverLedger: [],
      chaosDrills: [],
    };
    this.tenantStates.set(tenantId, created);
    return created;
  }

  private computeAggregateDigest(tenantId: string, state: TenantIntegrationState): string {
    const sortedBindings = Array.from(state.bindings.values()).toSorted((a, b) =>
      a.peerRepo.localeCompare(b.peerRepo)
    );
    const canonicalParts = [
      FEATURE_ID,
      CONTRACT_TIER,
      STORAGE_MODEL,
      tenantId,
      state.mode,
      state.degradedReason ?? "none",
      ...sortedBindings.map((b) => `${b.peerRepo}:${b.circuitState}:${String(b.healthy)}:${b.bindingDigest}`),
      `events:${String(state.events.length)}`,
      `rollovers:${String(state.rolloverLedger.length)}`,
      `drills:${String(state.chaosDrills.length)}`,
    ];
    return computeFnv1aDigest(canonicalParts.join("|"));
  }

  private computeSlaMetrics(events: readonly RoutedCloudEventRecord[]): HopOverheadSlaMetrics {
    const totalEvents = events.length;
    if (totalEvents === 0) {
      return {
        slaThresholdMs: HOP_OVERHEAD_SLA_MS,
        totalEvents: 0,
        withinSlaCount: 0,
        breachCount: 0,
        maxObservedMs: 0,
        avgObservedMs: 0,
        complianceRatio: 1,
      };
    }

    let withinSlaCount = 0;
    let sumMs = 0;
    let maxObservedMs = 0;
    for (const record of events) {
      if (record.withinSla) {
        withinSlaCount += 1;
      }
      sumMs += record.hopOverheadMs;
      if (record.hopOverheadMs > maxObservedMs) {
        maxObservedMs = record.hopOverheadMs;
      }
    }

    const breachCount = totalEvents - withinSlaCount;
    const avgObservedMs = Math.round((sumMs / totalEvents) * 100) / 100;
    const complianceRatio = Math.round((withinSlaCount / totalEvents) * 10_000) / 10_000;

    return {
      slaThresholdMs: HOP_OVERHEAD_SLA_MS,
      totalEvents,
      withinSlaCount,
      breachCount,
      maxObservedMs,
      avgObservedMs,
      complianceRatio,
    };
  }

  private recordRollover(
    state: TenantIntegrationState,
    tenantId: string,
    planTier: CreditPlanTier,
    l1UsedCredits: number,
    billingCycle: string,
    nowIso: string
  ): CreditRolloverEntry {
    const config = PLAN_CONFIGS[planTier];
    const boundedUsed = Math.max(0, Math.min(l1UsedCredits, config.l1AllocatedCredits));
    const l1RemainingCredits = config.l1AllocatedCredits - boundedUsed;
    const maxRolloverAllowed = Math.floor(config.l1AllocatedCredits * config.rolloverCapRatio);
    const l2RolledOverCredits = Math.min(l1RemainingCredits, maxRolloverAllowed);
    const syncStatus: CreditRolloverEntry["syncStatus"] =
      state.mode === "standalone_l1_degraded" ? "held_in_l1_degraded" : "synced_to_p1_l2";
    const entryId = `rollover-${tenantId}-${billingCycle}-${String(state.rolloverLedger.length + 1)}`;
    const ledgerDigest = computeFnv1aDigest(
      [
        entryId,
        tenantId,
        planTier,
        billingCycle,
        String(config.l1AllocatedCredits),
        String(boundedUsed),
        String(l2RolledOverCredits),
        syncStatus,
      ].join("|")
    );

    const entry: CreditRolloverEntry = {
      entryId,
      tenantId,
      planTier,
      billingCycle,
      l1AllocatedCredits: config.l1AllocatedCredits,
      l1UsedCredits: boundedUsed,
      l1RemainingCredits,
      rolloverCapRatio: config.rolloverCapRatio,
      l2RolledOverCredits,
      syncStatus,
      recordedAt: nowIso,
      ledgerDigest,
    };
    state.rolloverLedger.push(entry);
    return entry;
  }

  /**
   * Validates an OIDC token, maps unified OIDC/ReBAC claims, binds peer repos,
   * and records an L1-to-L2 credit rollover snapshot.
   */
  bootstrap(actor: RebacActorContext, input: BootstrapAdapterInput): BootstrapAdapterResult {
    const nowEpoch = Math.floor(this.nowProvider().getTime() / 1000);
    const parsed = parseOidcTokenPayload(input.oidcToken, nowEpoch);
    if (parsed.exp <= nowEpoch) {
      throw new PlatformIntegrationError("INVALID_OIDC_TOKEN", "OIDC token is expired.", 400);
    }

    if (parsed.tenantId !== actor.tenantId) {
      throw new PlatformIntegrationError(
        "TENANT_ISOLATION_VIOLATION",
        `OIDC token tenant "${parsed.tenantId}" does not match authenticated tenant "${actor.tenantId}".`,
        403
      );
    }

    const mergedRoles = Array.from(new Set([...actor.roles, ...parsed.roles])).toSorted();

    const targetPeers: readonly PeerRepoId[] =
      input.peerRepos !== undefined && input.peerRepos.length > 0
        ? Array.from(new Set(input.peerRepos)).toSorted()
        : [...PEER_REPOS].toSorted();

    const rebacTuples = targetPeers.map((peer) => `tenant:${actor.tenantId}#integrator@repo:${peer}`);

    const claims: UnifiedOidcClaims = {
      sub: parsed.sub,
      tenantId: actor.tenantId,
      iss: parsed.iss,
      aud: parsed.aud,
      exp: parsed.exp,
      roles: mergedRoles,
      rebacTuples,
      sdkPackage: REBAC_SDK_PACKAGE,
      contractSchema: CONTRACT_SCHEMA,
    };

    const state = this.getOrCreateState(actor.tenantId);
    state.claims = claims;
    const nowIso = this.nowProvider().toISOString();

    for (const peerRepo of targetPeers) {
      const existing = state.bindings.get(peerRepo);
      const bindingDigest = computeFnv1aDigest(
        [STORAGE_MODEL, actor.tenantId, peerRepo, claims.sub, claims.roles.join(",")].join("|")
      );
      const record: PeerBindingRecord = {
        peerRepo,
        tenantId: actor.tenantId,
        boundAt: existing?.boundAt ?? nowIso,
        lastHeartbeatAt: nowIso,
        healthy: existing?.circuitState !== "open",
        circuitState: existing?.circuitState ?? "closed",
        consecutiveFailures: existing?.consecutiveFailures ?? 0,
        ...(existing?.lastError !== undefined ? { lastError: existing.lastError } : {}),
        bindingDigest,
      };
      state.bindings.set(peerRepo, record);
    }

    const planTier: CreditPlanTier = input.planTier ?? "meridian_growth_149";
    const l1UsedCredits = input.l1UsedCredits ?? 0;
    const billingCycle = input.billingCycle ?? nowIso.slice(0, 7);
    const rolloverEntry = this.recordRollover(
      state,
      actor.tenantId,
      planTier,
      l1UsedCredits,
      billingCycle,
      nowIso
    );

    const bindings = Array.from(state.bindings.values()).toSorted((a, b) =>
      a.peerRepo.localeCompare(b.peerRepo)
    );

    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      storageModel: STORAGE_MODEL,
      platform: PLATFORM_ID,
      wave: INTEGRATION_WAVE,
      mode: state.mode,
      claims,
      bindings,
      rolloverEntry,
      aggregateDigest: this.computeAggregateDigest(actor.tenantId, state),
    };
  }

  /**
   * Routes a CloudEvents 1.0 message on the `com.meridian.r22.*` topic space
   * with <25ms hop-overhead SLA tracking, circuit-breaker protection, and [SES-2] degraded isolation.
   */
  routeCloudEvent(actor: RebacActorContext, input: RouteCloudEventInput): RoutedCloudEventRecord {
    if (!input.type.startsWith("com.meridian.r22.")) {
      throw new PlatformIntegrationError(
        "INVALID_CLOUDEVENT_TOPIC",
        `CloudEvent type "${input.type}" must start with "com.meridian.r22.".`,
        400
      );
    }

    if (!Number.isFinite(input.hopOverheadMs) || input.hopOverheadMs < 0) {
      throw new PlatformIntegrationError(
        "INVALID_INPUT",
        "hopOverheadMs must be a non-negative finite number.",
        400
      );
    }

    const state = this.getOrCreateState(actor.tenantId);
    const peerBinding = state.bindings.get(input.targetPeer);
    if (peerBinding === undefined) {
      throw new PlatformIntegrationError(
        "PEER_NOT_BOUND",
        `Peer repo "${input.targetPeer}" is not bound for tenant "${actor.tenantId}". Bootstrap adapter first.`,
        400
      );
    }

    const nowIso = this.nowProvider().toISOString();
    const typedTopic: `com.meridian.r22.${string}` = `com.meridian.r22.${input.type.slice("com.meridian.r22.".length)}`;
    const envelope: CloudEventEnvelope = {
      specversion: "1.0",
      id: input.eventId,
      source: `/meridian/r22/tenants/${actor.tenantId}`,
      type: typedTopic,
      subject: input.subject,
      time: nowIso,
      tenantId: actor.tenantId,
      targetPeer: input.targetPeer,
      datacontenttype: "application/json",
      data: input.data,
    };

    let deliveryStatus: RoutedCloudEventRecord["deliveryStatus"] = "routed_p1_bus";
    if (state.mode === "standalone_l1_degraded") {
      deliveryStatus = "buffered_l1_degraded";
    } else if (peerBinding.circuitState === "open" || !peerBinding.healthy) {
      deliveryStatus = "circuit_broken_fallback";
    }

    const withinSla = input.hopOverheadMs < HOP_OVERHEAD_SLA_MS;
    const digest = computeFnv1aDigest(
      [
        envelope.id,
        envelope.type,
        envelope.tenantId,
        envelope.targetPeer,
        deliveryStatus,
        String(input.hopOverheadMs),
      ].join("|")
    );

    const record: RoutedCloudEventRecord = {
      event: envelope,
      deliveryStatus,
      hopOverheadMs: input.hopOverheadMs,
      withinSla,
      routedAt: nowIso,
      digest,
    };
    state.events.push(record);
    return record;
  }

  /**
   * Executes a peer-outage chaos drill: trips circuit breakers for unreachable peers
   * or transitions R22 into [SES-2] standalone L1 degraded mode when P1 bus is unavailable.
   */
  runChaosDrill(actor: RebacActorContext, input: ChaosDrillInput): ChaosDrillResult {
    const state = this.getOrCreateState(actor.tenantId);
    const existing = state.bindings.get(input.targetPeer);
    if (existing === undefined) {
      throw new PlatformIntegrationError(
        "PEER_NOT_BOUND",
        `Peer repo "${input.targetPeer}" is not bound for tenant "${actor.tenantId}".`,
        400
      );
    }

    const nowIso = this.nowProvider().toISOString();
    let resultingCircuitState = existing.circuitState;
    let circuitTripped = false;
    let isolatedInStandaloneL1 = state.mode === "standalone_l1_degraded";

    if (input.faultType === "peer_unreachable") {
      resultingCircuitState = "open";
      circuitTripped = true;
      const updatedBinding: PeerBindingRecord = {
        ...existing,
        lastHeartbeatAt: nowIso,
        healthy: false,
        circuitState: "open",
        consecutiveFailures: existing.consecutiveFailures + 1,
        lastError: `Chaos drill: ${input.targetPeer} unreachable`,
        bindingDigest: computeFnv1aDigest(
          `${existing.bindingDigest}|chaos|open|${String(existing.consecutiveFailures + 1)}`
        ),
      };
      state.bindings.set(input.targetPeer, updatedBinding);
    } else if (input.faultType === "latency_spike") {
      const simulatedLatency = input.simulatedLatencyMs ?? HOP_OVERHEAD_SLA_MS + 15;
      const exceedsSla = simulatedLatency >= HOP_OVERHEAD_SLA_MS;
      resultingCircuitState = exceedsSla ? "half_open" : "closed";
      circuitTripped = exceedsSla;
      const updatedBinding: PeerBindingRecord = {
        ...existing,
        lastHeartbeatAt: nowIso,
        healthy: !exceedsSla,
        circuitState: resultingCircuitState,
        consecutiveFailures: exceedsSla ? existing.consecutiveFailures + 1 : existing.consecutiveFailures,
        ...(exceedsSla
          ? {
              lastError: `Chaos drill: latency spike ${String(simulatedLatency)}ms exceeds ${String(HOP_OVERHEAD_SLA_MS)}ms SLA`,
            }
          : {}),
        bindingDigest: computeFnv1aDigest(
          `${existing.bindingDigest}|latency|${resultingCircuitState}|${String(simulatedLatency)}`
        ),
      };
      state.bindings.set(input.targetPeer, updatedBinding);
    } else {
      // p1_bus_unavailable -> activate [SES-2] standalone L1 degraded fallback
      state.mode = "standalone_l1_degraded";
      state.degradedReason = `Chaos drill: P1 bus unavailable via ${input.targetPeer}; R22 isolated in standalone L1 mode`;
      isolatedInStandaloneL1 = true;
      resultingCircuitState = "open";
      circuitTripped = true;
      const updatedBinding: PeerBindingRecord = {
        ...existing,
        lastHeartbeatAt: nowIso,
        healthy: false,
        circuitState: "open",
        consecutiveFailures: existing.consecutiveFailures + 1,
        lastError: "Chaos drill: P1 event bus partition",
        bindingDigest: computeFnv1aDigest(`${existing.bindingDigest}|p1_bus_unavailable|open`),
      };
      state.bindings.set(input.targetPeer, updatedBinding);
    }

    const unaffectedPeers = Array.from(state.bindings.values())
      .filter((b) => b.peerRepo !== input.targetPeer && b.healthy)
      .map((b) => b.peerRepo)
      .toSorted();

    const drillId = `chaos-${actor.tenantId}-${input.targetPeer}-${String(state.chaosDrills.length + 1)}`;
    const drillDigest = computeFnv1aDigest(
      [
        drillId,
        actor.tenantId,
        input.targetPeer,
        input.faultType,
        resultingCircuitState,
        String(isolatedInStandaloneL1),
      ].join("|")
    );

    const result: ChaosDrillResult = {
      drillId,
      tenantId: actor.tenantId,
      targetPeer: input.targetPeer,
      faultType: input.faultType,
      circuitTripped,
      resultingCircuitState,
      isolatedInStandaloneL1,
      unaffectedPeers,
      executedAt: nowIso,
      drillDigest,
    };
    state.chaosDrills.push(result);
    return result;
  }

  /**
   * Explicitly toggles [SES-2] standalone L1 degraded/fallback mode for the tenant.
   */
  setDegradedMode(actor: RebacActorContext, input: SetDegradedModeInput): PlatformIntegrationSnapshot {
    const state = this.getOrCreateState(actor.tenantId);
    state.mode = input.enabled ? "standalone_l1_degraded" : "p1_connected";
    state.degradedReason = input.enabled ? input.reason : null;

    if (!input.enabled) {
      const nowIso = this.nowProvider().toISOString();
      for (const [peerRepo, binding] of state.bindings.entries()) {
        if (binding.circuitState !== "closed" || !binding.healthy) {
          state.bindings.set(peerRepo, {
            peerRepo: binding.peerRepo,
            tenantId: binding.tenantId,
            boundAt: binding.boundAt,
            lastHeartbeatAt: nowIso,
            healthy: true,
            circuitState: "closed",
            consecutiveFailures: 0,
            bindingDigest: computeFnv1aDigest(`${STORAGE_MODEL}|${actor.tenantId}|${peerRepo}|recovered`),
          });
        }
      }
    }

    return this.getSnapshot(actor);
  }

  /**
   * Unbinds a peer repository for the authenticated tenant.
   */
  unbindPeer(actor: RebacActorContext, peerRepo: PeerRepoId): UnbindPeerResult {
    const state = this.getOrCreateState(actor.tenantId);
    if (!state.bindings.has(peerRepo)) {
      throw new PlatformIntegrationError(
        "PEER_NOT_BOUND",
        `Peer repo "${peerRepo}" is not bound for tenant "${actor.tenantId}".`,
        404
      );
    }

    state.bindings.delete(peerRepo);
    const remainingBoundPeers = Array.from(state.bindings.keys()).toSorted();

    return {
      tenantId: actor.tenantId,
      unboundPeer: peerRepo,
      remainingBoundPeers,
      aggregateDigest: this.computeAggregateDigest(actor.tenantId, state),
    };
  }

  /**
   * Returns full platform bindings, peer health, hop-overhead SLA, and rollover ledger for the tenant.
   */
  getSnapshot(actor: RebacActorContext): PlatformIntegrationSnapshot {
    const state = this.getOrCreateState(actor.tenantId);
    const bindings = Array.from(state.bindings.values()).toSorted((a, b) =>
      a.peerRepo.localeCompare(b.peerRepo)
    );
    const healthyCount = bindings.filter((b) => b.healthy).length;
    const circuitOpenCount = bindings.filter((b) => b.circuitState === "open").length;

    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractSchema: CONTRACT_SCHEMA,
      rebacSdk: REBAC_SDK_PACKAGE,
      storageModel: STORAGE_MODEL,
      cloudEventType: CLOUDEVENT_TYPE,
      platform: PLATFORM_ID,
      wave: INTEGRATION_WAVE,
      tenantId: actor.tenantId,
      mode: state.mode,
      degradedReason: state.degradedReason,
      bootstrapped: state.claims !== null,
      claims: state.claims,
      bindings,
      peerHealthSummary: {
        totalBound: bindings.length,
        healthyCount,
        circuitOpenCount,
      },
      hopOverheadSla: this.computeSlaMetrics(state.events),
      rolloverLedger: [...state.rolloverLedger],
      recentEvents: [...state.events],
      chaosDrills: [...state.chaosDrills],
      aggregateDigest: this.computeAggregateDigest(actor.tenantId, state),
    };
  }

  resetAll(): void {
    this.tenantStates.clear();
  }
}

export const defaultPlatformAdapter = new PlatformAdapter();
