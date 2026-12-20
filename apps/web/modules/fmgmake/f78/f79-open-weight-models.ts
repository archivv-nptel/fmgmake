import { sha256Hex } from "../crypto";
import type { OpenWeightModelRecord } from "./prisma-repositories";
import type { OpenWeightModelCreateInput } from "./schemas";

export class OpenWeightLicenseError extends Error {
  readonly code: "quarantined_non_commercial_license" | "unregistered_model";
  readonly status: 403 | 400;

  constructor(code: "quarantined_non_commercial_license" | "unregistered_model", message: string) {
    super(message);
    this.name = "OpenWeightLicenseError";
    this.code = code;
    this.status = code === "quarantined_non_commercial_license" ? 403 : 400;
  }
}

interface ApprovedModelSpec {
  readonly license: "Apache-2.0" | "MIT";
  readonly role: string;
  readonly baseCostPer100kUsd: number;
}

const APPROVED_MODELS: Record<string, ApprovedModelSpec> = {
  "Qwen3-Embedding-0.6B": { license: "Apache-2.0", role: "voc_clustering_embed", baseCostPer100kUsd: 0.25 },
  "Nomic-Embed-v2-MoE": { license: "Apache-2.0", role: "voc_clustering_embed", baseCostPer100kUsd: 0.28 },
  "Qwen3.5-4B": { license: "Apache-2.0", role: "conversational_probe", baseCostPer100kUsd: 0.35 },
  "Qwen3.5-9B": { license: "Apache-2.0", role: "conversational_probe", baseCostPer100kUsd: 0.48 },
  "Qwen3-30B-A3B": { license: "Apache-2.0", role: "insight_synthesis_moe", baseCostPer100kUsd: 0.6 },
  "Chronos-2": { license: "Apache-2.0", role: "churn_nps_forecast", baseCostPer100kUsd: 0.2 },
  LightGBM: { license: "MIT", role: "churn_nps_forecast", baseCostPer100kUsd: 0.12 },
  "Qwen3Guard-Stream": { license: "Apache-2.0", role: "pii_safety_gate", baseCostPer100kUsd: 0.22 },
};

const QUARANTINED_PATTERNS = ["jina", "timesfm", "tabpfn"] as const;

const TIER_MULTIPLIER: Record<OpenWeightModelCreateInput["tier"], number> = {
  budget_a40: 1.0,
  balanced_l40s: 1.35,
  enterprise_h100: 1.9,
};

export interface OpenWeightCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: "fmgmake.r22.f79.open_weight_model.audited";
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly tenantId: string;
    readonly profileKey: string;
    readonly modelId: string;
    readonly weightLicense: string;
    readonly estCostPer100kUsd: number;
    readonly manifestSha256: string;
  };
}

export interface OpenWeightEvaluationResult {
  readonly recordData: Omit<OpenWeightModelRecord, "id" | "createdAt" | "updatedAt">;
  readonly role: string;
  readonly projectedMonthlyCostUsd: number;
  readonly event: OpenWeightCloudEvent;
}

export async function auditOpenWeightModelProfile(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: OpenWeightModelCreateInput;
}): Promise<OpenWeightEvaluationResult> {
  const lower = params.input.modelId.toLowerCase();
  if (QUARANTINED_PATTERNS.some((pat) => lower.includes(pat))) {
    throw new OpenWeightLicenseError(
      "quarantined_non_commercial_license",
      `Model "${params.input.modelId}" is quarantined due to non-commercial weight license restrictions.`
    );
  }

  const spec = APPROVED_MODELS[params.input.modelId];
  if (!spec) {
    throw new OpenWeightLicenseError(
      "unregistered_model",
      `Model "${params.input.modelId}" is not in the commercial-safe Apache-2.0/MIT registry.`
    );
  }

  const estCostPer100kUsd = Number((spec.baseCostPer100kUsd * TIER_MULTIPLIER[params.input.tier]).toFixed(4));
  const projectedMonthlyCostUsd = Number(
    ((params.input.monthlyResponses / 100_000) * estCostPer100kUsd).toFixed(4)
  );
  const manifestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId: params.tenantId,
      profileKey: params.input.profileKey,
      tier: params.input.tier,
      modelId: params.input.modelId,
      weightLicense: spec.license,
      estCostPer100kUsd,
    })
  );

  return {
    recordData: {
      tenantId: params.tenantId,
      profileKey: params.input.profileKey,
      tier: params.input.tier,
      modelId: params.input.modelId,
      weightLicense: spec.license,
      licenseAudited: true,
      estCostPer100kUsd,
      manifestSha256,
      degraded: false,
      createdBy: params.actorId,
    },
    role: spec.role,
    projectedMonthlyCostUsd,
    event: {
      specversion: "1.0",
      id: `f79-${manifestSha256.slice(0, 16)}`,
      source: "/api/v2/fmgmake/open-weight-ai-model-research",
      type: "fmgmake.r22.f79.open_weight_model.audited",
      time: new Date().toISOString(),
      subject: params.input.profileKey,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        profileKey: params.input.profileKey,
        modelId: params.input.modelId,
        weightLicense: spec.license,
        estCostPer100kUsd,
        manifestSha256,
      },
    },
  };
}
