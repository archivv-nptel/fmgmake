export const ANOMALY_METRIC_TYPES = ["csat", "nps", "sentiment"] as const;
export type AnomalyMetricType = (typeof ANOMALY_METRIC_TYPES)[number];

export const ANOMALY_SEVERITIES = ["normal", "warning", "critical"] as const;
export type AnomalySeverity = (typeof ANOMALY_SEVERITIES)[number];
export type AlertSeverity = Exclude<AnomalySeverity, "normal">;

export const ANOMALY_DIRECTIONS = ["drop", "spike", "stable"] as const;
export type AnomalyDirection = (typeof ANOMALY_DIRECTIONS)[number];

export const EVALUATION_STATUSES = ["evaluated", "insufficient_volume"] as const;
export type EvaluationStatus = (typeof EVALUATION_STATUSES)[number];

export const ALERT_CHANNELS = ["r03_in_app", "r21_webhook_slack"] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

export interface MonitorConfig {
  readonly monitorId: string;
  readonly tenantId: string;
  readonly name: string;
  readonly metricType: AnomalyMetricType;
  readonly channel?: string;
  readonly minSampleSize: number;
  readonly warningZThreshold: number;
  readonly criticalZThreshold: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ConfigureMonitorInput {
  readonly monitorId?: string;
  readonly name: string;
  readonly metricType: AnomalyMetricType;
  readonly channel?: string;
  readonly minSampleSize?: number;
  readonly warningZThreshold?: number;
  readonly criticalZThreshold?: number;
  readonly now?: string;
}

export interface EvaluateWindowInput {
  readonly monitorId: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly currentMean: number;
  readonly currentSampleCount: number;
  readonly baselineValues?: readonly number[];
  readonly baselineMean?: number;
  readonly baselineStdDev?: number;
  readonly sampleComments?: readonly string[];
  readonly evaluatedAt?: string;
}

export interface AlertPayloadR03R21 {
  readonly eventType: "anomaly_sentiment_spike";
  readonly alertId: string;
  readonly tenantId: string;
  readonly monitorId: string;
  readonly metricType: AnomalyMetricType;
  readonly severity: AlertSeverity;
  readonly direction: AnomalyDirection;
  readonly zScore: number;
  readonly currentMean: number;
  readonly baselineMean: number;
  readonly baselineStdDev: number;
  readonly currentSampleCount: number;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly channels: readonly AlertChannel[];
  readonly fingerprint: string;
  readonly triggeredAt: string;
}

export interface RootCausePromptContext {
  readonly metricType: AnomalyMetricType;
  readonly direction: AnomalyDirection;
  readonly severity: AlertSeverity;
  readonly zScore: number;
  readonly delta: number;
  readonly currentMean: number;
  readonly baselineMean: number;
  readonly currentSampleCount: number;
  readonly sampleComments: readonly string[];
}

export interface RootCausePromptR38 {
  readonly promptId: string;
  readonly targetWorkflow: "r38_root_cause_summary";
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly context: RootCausePromptContext;
}

export interface WindowEvaluationResult {
  readonly evaluationId: string;
  readonly tenantId: string;
  readonly monitorId: string;
  readonly metricType: AnomalyMetricType;
  readonly status: EvaluationStatus;
  readonly suppressedReason: string | null;
  readonly severity: AnomalySeverity;
  readonly direction: AnomalyDirection;
  readonly zScore: number | null;
  readonly delta: number;
  readonly currentMean: number;
  readonly currentSampleCount: number;
  readonly minSampleSize: number;
  readonly baselineMean: number;
  readonly baselineStdDev: number;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly evaluatedAt: string;
  readonly alert: AlertPayloadR03R21 | null;
  readonly rootCausePrompt: RootCausePromptR38 | null;
}

export interface AnomalyAlertRecord {
  readonly alertId: string;
  readonly tenantId: string;
  readonly monitorId: string;
  readonly evaluationId: string;
  readonly metricType: AnomalyMetricType;
  readonly severity: AlertSeverity;
  readonly direction: AnomalyDirection;
  readonly zScore: number;
  readonly currentMean: number;
  readonly baselineMean: number;
  readonly currentSampleCount: number;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly triggeredAt: string;
  readonly payload: AlertPayloadR03R21;
  readonly rootCausePrompt: RootCausePromptR38;
}

export interface ListAlertsFilter {
  readonly monitorId?: string;
  readonly severity?: AlertSeverity;
  readonly metricType?: AnomalyMetricType;
  readonly limit?: number;
}

export interface ListMonitorsFilter {
  readonly metricType?: AnomalyMetricType;
}
