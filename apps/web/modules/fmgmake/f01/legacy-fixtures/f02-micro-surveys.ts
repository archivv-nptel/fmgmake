import { sha256Hex } from "@/modules/fmgmake/crypto";

export interface MicroSurveyRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly routePattern: string;
  readonly triggerType: "page_view" | "rage_click" | "checkout_drop" | "custom_event";
  readonly cooldownSec: number;
  readonly sampleRate: number;
  readonly active: boolean;
}

export interface MicroSurveyRepository {
  listActiveByTenant(tenantId: string): Promise<readonly MicroSurveyRecord[]>;
  listByTenant(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly MicroSurveyRecord[]; nextCursor: string | null }>;
  findById(tenantId: string, id: string): Promise<MicroSurveyRecord | null>;
  createSurvey(input: Omit<MicroSurveyRecord, "id"> & { id?: string }): Promise<MicroSurveyRecord>;
  updateSurvey(
    tenantId: string,
    id: string,
    patch: Partial<
      Pick<
        MicroSurveyRecord,
        "name" | "routePattern" | "triggerType" | "cooldownSec" | "sampleRate" | "active"
      >
    >
  ): Promise<MicroSurveyRecord | null>;
  deleteSurvey(tenantId: string, id: string): Promise<boolean>;
  getLastShownMs(tenantId: string, surveyId: string, userId: string): Promise<number | null>;
  recordShownMs(tenantId: string, surveyId: string, userId: string, nowMs: number): Promise<void>;
}

export function routeMatchesWildcard(pattern: string, path: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith("*")) {
    return path.startsWith(pattern.slice(0, -1));
  }
  return pattern === path;
}

export async function computeDeterministicSampleBucket(
  tenantId: string,
  surveyId: string,
  userId: string
): Promise<number> {
  const hash = await sha256Hex(`${tenantId}:${surveyId}:${userId}`);
  return Number.parseInt(hash.slice(0, 8), 16) / 0xffffffff;
}

/**
 * R22-F02 (PR #43 Production Upgrade):
 * Fixes PR #43 short-circuit bug where `.find()` stopped on a cooled-down survey
 * instead of evaluating subsequent eligible surveys, enforces deterministic sampling
 * and cooldowns even in degraded mode, and adds tenant-scoped CRUD methods.
 */
export class ProductionMicroSurveyService {
  private readonly degradedTenants = new Set<string>();

  constructor(private readonly repo: MicroSurveyRepository) {}

  setTenantDegradedMode(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  private async isWithinSampleRate(
    tenantId: string,
    survey: MicroSurveyRecord,
    userId: string
  ): Promise<boolean> {
    if (survey.sampleRate <= 0) return false;
    if (survey.sampleRate >= 1) return true;
    const bucket = await computeDeterministicSampleBucket(tenantId, survey.id, userId);
    return bucket < survey.sampleRate;
  }

  async evaluateTrigger(params: {
    tenantId: string;
    userId: string;
    route: string;
    triggerType: MicroSurveyRecord["triggerType"];
    nowMs: number;
  }): Promise<{ matchedSurveyId: string | null; degraded: boolean }> {
    const activeSurveys = await this.repo.listActiveByTenant(params.tenantId);
    const degraded = this.degradedTenants.has(params.tenantId);

    for (const survey of activeSurveys) {
      if (!survey.active) continue;
      if (survey.triggerType !== params.triggerType) continue;
      if (!routeMatchesWildcard(survey.routePattern, params.route)) continue;
      if (!(await this.isWithinSampleRate(params.tenantId, survey, params.userId))) continue;

      const lastShown = await this.repo.getLastShownMs(params.tenantId, survey.id, params.userId);
      if (lastShown !== null && params.nowMs - lastShown < survey.cooldownSec * 1000) {
        continue;
      }

      await this.repo.recordShownMs(params.tenantId, survey.id, params.userId, params.nowMs);
      return { matchedSurveyId: survey.id, degraded };
    }

    return { matchedSurveyId: null, degraded };
  }

  async listSurveys(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly MicroSurveyRecord[]; nextCursor: string | null }> {
    return this.repo.listByTenant(tenantId, opts);
  }

  async getSurveyById(tenantId: string, id: string): Promise<MicroSurveyRecord | null> {
    return this.repo.findById(tenantId, id);
  }

  async createSurvey(input: Omit<MicroSurveyRecord, "id"> & { id?: string }): Promise<MicroSurveyRecord> {
    return this.repo.createSurvey(input);
  }

  async updateSurvey(
    tenantId: string,
    id: string,
    patch: Partial<
      Pick<
        MicroSurveyRecord,
        "name" | "routePattern" | "triggerType" | "cooldownSec" | "sampleRate" | "active"
      >
    >
  ): Promise<MicroSurveyRecord | null> {
    return this.repo.updateSurvey(tenantId, id, patch);
  }

  async deleteSurvey(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteSurvey(tenantId, id);
  }
}
