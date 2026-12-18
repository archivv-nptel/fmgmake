import type {
  AlertChannel,
  AlertPayloadR03R21,
  AlertSeverity,
  AnomalyAlertRecord,
  AnomalyDirection,
  AnomalyMetricType,
  AnomalySeverity,
  ConfigureMonitorInput,
  EvaluateWindowInput,
  ListAlertsFilter,
  ListMonitorsFilter,
  MonitorConfig,
  RootCausePromptR38,
  WindowEvaluationResult,
} from "./types";
import { ANOMALY_METRIC_TYPES } from "./types";

export const DEFAULT_MIN_SAMPLE_SIZE = 30;
export const DEFAULT_WARNING_Z_THRESHOLD = 2.0;
export const DEFAULT_CRITICAL_Z_THRESHOLD = 3.0;
const MAX_SAMPLE_COMMENTS = 10;

export class AnomalyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnomalyValidationError";
  }
}

export class AnomalyForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnomalyForbiddenError";
  }
}

export class AnomalyNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnomalyNotFoundError";
  }
}

export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function roundTo4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function isMetricType(value: string): value is AnomalyMetricType {
  return (ANOMALY_METRIC_TYPES as readonly string[]).includes(value);
}

function assertNonEmptyString(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new AnomalyValidationError(`${fieldName} must be a non-empty string`);
  }
  return trimmed;
}

function assertFiniteNumber(value: number, fieldName: string): number {
  if (!Number.isFinite(value)) {
    throw new AnomalyValidationError(`${fieldName} must be a finite number`);
  }
  return value;
}

function computeBaselineStats(input: EvaluateWindowInput): {
  readonly baselineMean: number;
  readonly baselineStdDev: number;
} {
  if (input.baselineMean !== undefined && input.baselineStdDev !== undefined) {
    const mean = assertFiniteNumber(input.baselineMean, "baselineMean");
    const stdDev = assertFiniteNumber(input.baselineStdDev, "baselineStdDev");
    if (stdDev < 0) {
      throw new AnomalyValidationError("baselineStdDev must be >= 0");
    }
    return {
      baselineMean: roundTo4(mean),
      baselineStdDev: roundTo4(stdDev),
    };
  }

  if (input.baselineValues !== undefined) {
    if (input.baselineValues.length < 2) {
      throw new AnomalyValidationError("baselineValues must contain at least 2 numeric observations");
    }
    let sum = 0;
    for (const value of input.baselineValues) {
      sum += assertFiniteNumber(value, "baselineValues item");
    }
    const mean = sum / input.baselineValues.length;
    let squaredDiffSum = 0;
    for (const value of input.baselineValues) {
      const diff = value - mean;
      squaredDiffSum += diff * diff;
    }
    const variance = squaredDiffSum / input.baselineValues.length;
    return {
      baselineMean: roundTo4(mean),
      baselineStdDev: roundTo4(Math.sqrt(variance)),
    };
  }

  throw new AnomalyValidationError("Provide either baselineMean and baselineStdDev, or baselineValues");
}

function resolveSeverity(
  absZScore: number,
  warningThreshold: number,
  criticalThreshold: number
): AnomalySeverity {
  if (absZScore >= criticalThreshold) {
    return "critical";
  }
  if (absZScore >= warningThreshold) {
    return "warning";
  }
  return "normal";
}

function resolveDirection(severity: AnomalySeverity, zScore: number): AnomalyDirection {
  if (severity === "normal") {
    return "stable";
  }
  return zScore < 0 ? "drop" : "spike";
}

function resolveAlertChannels(severity: AlertSeverity): readonly AlertChannel[] {
  switch (severity) {
    case "critical":
      return ["r03_in_app", "r21_webhook_slack"];
    case "warning":
      return ["r03_in_app"];
    default: {
      const exhaustiveCheck: never = severity;
      throw new AnomalyValidationError(`Unsupported alert severity: ${String(exhaustiveCheck)}`);
    }
  }
}

function buildRootCausePrompt(params: {
  readonly alertId: string;
  readonly monitorName: string;
  readonly metricType: AnomalyMetricType;
  readonly severity: AlertSeverity;
  readonly direction: AnomalyDirection;
  readonly zScore: number;
  readonly delta: number;
  readonly currentMean: number;
  readonly baselineMean: number;
  readonly currentSampleCount: number;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly sampleComments: readonly string[];
}): RootCausePromptR38 {
  const sanitizedComments = params.sampleComments
    .map((comment) => comment.trim())
    .filter((comment) => comment.length > 0)
    .slice(0, MAX_SAMPLE_COMMENTS);

  const commentSection =
    sanitizedComments.length > 0
      ? `Representative customer comments:\n${sanitizedComments
          .map((comment, index) => `${String(index + 1)}. "${comment}"`)
          .join("\n")}`
      : "No representative customer comments were provided for this window.";

  const metricLabel = params.metricType.toUpperCase();
  const userPrompt = [
    `Analyze the ${params.severity} ${metricLabel} ${params.direction} detected on monitor "${params.monitorName}".`,
    `Window: ${params.windowStart} to ${params.windowEnd} (n=${String(params.currentSampleCount)}).`,
    `Current mean: ${String(params.currentMean)} vs baseline mean: ${String(params.baselineMean)} (delta=${String(params.delta)}, z=${String(params.zScore)}).`,
    commentSection,
    "Summarize the top 3 likely root causes, impacted customer segments, and immediate mitigation steps.",
  ].join("\n");

  return {
    promptId: `r38_${fnv1aHex(`${params.alertId}:r38`)}`,
    targetWorkflow: "r38_root_cause_summary",
    systemPrompt:
      "You are an operations intelligence analyst generating concise root-cause summaries for real-time CSAT, NPS, and sentiment anomalies.",
    userPrompt,
    context: {
      metricType: params.metricType,
      direction: params.direction,
      severity: params.severity,
      zScore: params.zScore,
      delta: params.delta,
      currentMean: params.currentMean,
      baselineMean: params.baselineMean,
      currentSampleCount: params.currentSampleCount,
      sampleComments: sanitizedComments,
    },
  };
}

export class AnomalySentimentSpikeService {
  private readonly monitors = new Map<string, MonitorConfig>();
  private readonly alertsByTenant = new Map<string, AnomalyAlertRecord[]>();
  private sequence = 0;

  configureMonitor(tenantId: string, input: ConfigureMonitorInput): MonitorConfig {
    const cleanTenantId = assertNonEmptyString(tenantId, "tenantId");
    const cleanName = assertNonEmptyString(input.name, "name");

    if (!isMetricType(input.metricType)) {
      throw new AnomalyValidationError(`metricType must be one of: ${ANOMALY_METRIC_TYPES.join(", ")}`);
    }

    const minSampleSize = input.minSampleSize ?? DEFAULT_MIN_SAMPLE_SIZE;
    if (!Number.isInteger(minSampleSize) || minSampleSize < 1) {
      throw new AnomalyValidationError("minSampleSize must be an integer >= 1");
    }

    const warningZThreshold = assertFiniteNumber(
      input.warningZThreshold ?? DEFAULT_WARNING_Z_THRESHOLD,
      "warningZThreshold"
    );
    const criticalZThreshold = assertFiniteNumber(
      input.criticalZThreshold ?? DEFAULT_CRITICAL_Z_THRESHOLD,
      "criticalZThreshold"
    );

    if (warningZThreshold <= 0) {
      throw new AnomalyValidationError("warningZThreshold must be > 0");
    }
    if (criticalZThreshold < warningZThreshold) {
      throw new AnomalyValidationError("criticalZThreshold must be >= warningZThreshold");
    }

    const now = input.now ?? new Date().toISOString();
    const monitorId =
      input.monitorId !== undefined
        ? assertNonEmptyString(input.monitorId, "monitorId")
        : `mon_${fnv1aHex(`${cleanTenantId}:${cleanName}:${input.metricType}:${String((this.sequence += 1))}`)}`;

    const existing = this.monitors.get(monitorId);
    if (existing !== undefined && existing.tenantId !== cleanTenantId) {
      throw new AnomalyForbiddenError(`Monitor "${monitorId}" belongs to another tenant`);
    }

    const channel =
      input.channel !== undefined && input.channel.trim().length > 0 ? input.channel.trim() : undefined;

    const config: MonitorConfig = {
      monitorId,
      tenantId: cleanTenantId,
      name: cleanName,
      metricType: input.metricType,
      ...(channel !== undefined ? { channel } : {}),
      minSampleSize,
      warningZThreshold,
      criticalZThreshold,
      createdAt: existing !== undefined ? existing.createdAt : now,
      updatedAt: now,
    };

    this.monitors.set(monitorId, config);
    return config;
  }

  evaluateWindow(tenantId: string, input: EvaluateWindowInput): WindowEvaluationResult {
    const cleanTenantId = assertNonEmptyString(tenantId, "tenantId");
    const monitorId = assertNonEmptyString(input.monitorId, "monitorId");
    const windowStart = assertNonEmptyString(input.windowStart, "windowStart");
    const windowEnd = assertNonEmptyString(input.windowEnd, "windowEnd");
    const currentMean = roundTo4(assertFiniteNumber(input.currentMean, "currentMean"));

    if (!Number.isInteger(input.currentSampleCount) || input.currentSampleCount < 0) {
      throw new AnomalyValidationError("currentSampleCount must be an integer >= 0");
    }

    const monitor = this.monitors.get(monitorId);
    if (monitor === undefined) {
      throw new AnomalyNotFoundError(`Monitor "${monitorId}" was not found`);
    }
    if (monitor.tenantId !== cleanTenantId) {
      throw new AnomalyForbiddenError(`Monitor "${monitorId}" belongs to another tenant`);
    }

    const { baselineMean, baselineStdDev } = computeBaselineStats(input);
    const delta = roundTo4(currentMean - baselineMean);
    const evaluatedAt = input.evaluatedAt ?? new Date().toISOString();
    const evaluationId = `eval_${fnv1aHex(
      `${cleanTenantId}:${monitorId}:${windowStart}:${windowEnd}:${String((this.sequence += 1))}`
    )}`;

    if (input.currentSampleCount < monitor.minSampleSize) {
      return {
        evaluationId,
        tenantId: cleanTenantId,
        monitorId,
        metricType: monitor.metricType,
        status: "insufficient_volume",
        suppressedReason: `Sample count (${String(input.currentSampleCount)}) is below minimum required volume (${String(monitor.minSampleSize)})`,
        severity: "normal",
        direction: "stable",
        zScore: null,
        delta,
        currentMean,
        currentSampleCount: input.currentSampleCount,
        minSampleSize: monitor.minSampleSize,
        baselineMean,
        baselineStdDev,
        windowStart,
        windowEnd,
        evaluatedAt,
        alert: null,
        rootCausePrompt: null,
      };
    }

    let zScore = 0;
    if (baselineStdDev === 0) {
      if (delta !== 0) {
        const sign = delta > 0 ? 1 : -1;
        zScore = roundTo4(sign * (monitor.criticalZThreshold + 1));
      }
    } else {
      zScore = roundTo4(delta / baselineStdDev);
    }

    const severity = resolveSeverity(Math.abs(zScore), monitor.warningZThreshold, monitor.criticalZThreshold);
    const direction = resolveDirection(severity, zScore);

    if (severity === "normal") {
      return {
        evaluationId,
        tenantId: cleanTenantId,
        monitorId,
        metricType: monitor.metricType,
        status: "evaluated",
        suppressedReason: null,
        severity,
        direction,
        zScore,
        delta,
        currentMean,
        currentSampleCount: input.currentSampleCount,
        minSampleSize: monitor.minSampleSize,
        baselineMean,
        baselineStdDev,
        windowStart,
        windowEnd,
        evaluatedAt,
        alert: null,
        rootCausePrompt: null,
      };
    }

    const fingerprint = fnv1aHex(
      `${cleanTenantId}|${monitorId}|${monitor.metricType}|${direction}|${windowStart}|${windowEnd}`
    );
    const alertId = `alt_${fnv1aHex(`${fingerprint}:${String((this.sequence += 1))}`)}`;
    const channels = resolveAlertChannels(severity);

    const alertPayload: AlertPayloadR03R21 = {
      eventType: "anomaly_sentiment_spike",
      alertId,
      tenantId: cleanTenantId,
      monitorId,
      metricType: monitor.metricType,
      severity,
      direction,
      zScore,
      currentMean,
      baselineMean,
      baselineStdDev,
      currentSampleCount: input.currentSampleCount,
      windowStart,
      windowEnd,
      channels,
      fingerprint,
      triggeredAt: evaluatedAt,
    };

    const rootCausePrompt = buildRootCausePrompt({
      alertId,
      monitorName: monitor.name,
      metricType: monitor.metricType,
      severity,
      direction,
      zScore,
      delta,
      currentMean,
      baselineMean,
      currentSampleCount: input.currentSampleCount,
      windowStart,
      windowEnd,
      sampleComments: input.sampleComments ?? [],
    });

    const record: AnomalyAlertRecord = {
      alertId,
      tenantId: cleanTenantId,
      monitorId,
      evaluationId,
      metricType: monitor.metricType,
      severity,
      direction,
      zScore,
      currentMean,
      baselineMean,
      currentSampleCount: input.currentSampleCount,
      windowStart,
      windowEnd,
      triggeredAt: evaluatedAt,
      payload: alertPayload,
      rootCausePrompt,
    };

    const existingAlerts = this.alertsByTenant.get(cleanTenantId) ?? [];
    this.alertsByTenant.set(cleanTenantId, [...existingAlerts, record]);

    return {
      evaluationId,
      tenantId: cleanTenantId,
      monitorId,
      metricType: monitor.metricType,
      status: "evaluated",
      suppressedReason: null,
      severity,
      direction,
      zScore,
      delta,
      currentMean,
      currentSampleCount: input.currentSampleCount,
      minSampleSize: monitor.minSampleSize,
      baselineMean,
      baselineStdDev,
      windowStart,
      windowEnd,
      evaluatedAt,
      alert: alertPayload,
      rootCausePrompt,
    };
  }

  listMonitors(tenantId: string, filter?: ListMonitorsFilter): readonly MonitorConfig[] {
    const cleanTenantId = assertNonEmptyString(tenantId, "tenantId");

    if (filter?.metricType !== undefined && !isMetricType(filter.metricType)) {
      throw new AnomalyValidationError(`metricType must be one of: ${ANOMALY_METRIC_TYPES.join(", ")}`);
    }

    const matched: MonitorConfig[] = [];
    for (const monitor of this.monitors.values()) {
      if (monitor.tenantId !== cleanTenantId) {
        continue;
      }
      if (filter?.metricType !== undefined && monitor.metricType !== filter.metricType) {
        continue;
      }
      matched.push(monitor);
    }

    return matched.toSorted((a, b) => a.monitorId.localeCompare(b.monitorId));
  }

  listAlerts(tenantId: string, filter?: ListAlertsFilter): readonly AnomalyAlertRecord[] {
    const cleanTenantId = assertNonEmptyString(tenantId, "tenantId");

    if (filter?.monitorId !== undefined) {
      const targetMonitor = this.monitors.get(filter.monitorId);
      if (targetMonitor !== undefined && targetMonitor.tenantId !== cleanTenantId) {
        throw new AnomalyForbiddenError(`Monitor "${filter.monitorId}" belongs to another tenant`);
      }
    }

    if (filter?.metricType !== undefined && !isMetricType(filter.metricType)) {
      throw new AnomalyValidationError(`metricType must be one of: ${ANOMALY_METRIC_TYPES.join(", ")}`);
    }

    if (filter?.limit !== undefined && (!Number.isInteger(filter.limit) || filter.limit < 1)) {
      throw new AnomalyValidationError("limit must be an integer >= 1");
    }

    const tenantAlerts = this.alertsByTenant.get(cleanTenantId) ?? [];
    const filtered = tenantAlerts.filter((alert) => {
      if (filter?.monitorId !== undefined && alert.monitorId !== filter.monitorId) {
        return false;
      }
      if (filter?.severity !== undefined && alert.severity !== filter.severity) {
        return false;
      }
      if (filter?.metricType !== undefined && alert.metricType !== filter.metricType) {
        return false;
      }
      return true;
    });

    const ordered = filtered.toSorted((a, b) => b.triggeredAt.localeCompare(a.triggeredAt));
    return filter?.limit !== undefined ? ordered.slice(0, filter.limit) : ordered;
  }
}
