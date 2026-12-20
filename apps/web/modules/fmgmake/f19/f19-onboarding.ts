import { sha256Hex } from "../crypto";
import { type OnboardingAdvanceInput } from "./schemas";

export const F19_CLOUDEVENT_TYPE = "com.meridian.r22.zero_friction_importer_interactive_templates.v1";

export interface OnboardingProgressRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly currentStep: string;
  readonly selectedTemplateId: string | null;
  readonly importSource: string | null;
  readonly importedItemsCount: number;
  readonly normalizedJson: string;
  readonly completed: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface OnboardingProgressRepository {
  findByUser(tenantId: string, userId: string): Promise<OnboardingProgressRecord | null>;
  upsert(
    data: Omit<OnboardingProgressRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<OnboardingProgressRecord>;
  list(tenantId: string, limit?: number): Promise<OnboardingProgressRecord[]>;
  deleteByUser(tenantId: string, userId: string): Promise<boolean>;
}

const STEP_ORDER: Readonly<Record<string, number>> = {
  welcome: 0,
  template_selected: 1,
  source_imported: 2,
  published: 3,
};

export const INTERACTIVE_TEMPLATES = [
  { id: "tpl-nps-pulse", title: "Executive NPS Pulse", questionCount: 3 },
  { id: "tpl-churn-exit", title: "Cancellation & Churn Exit", questionCount: 5 },
  { id: "tpl-onboarding-csat", title: "Day-7 Onboarding CSAT", questionCount: 4 },
] as const;

export class OnboardingStateError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export class ProductionOnboardingService {
  private readonly degradedTenants = new Set<string>();

  constructor(private readonly repo: OnboardingProgressRepository) {}

  setDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  async advanceProgress(
    tenantId: string,
    input: OnboardingAdvanceInput
  ): Promise<{ record: OnboardingProgressRecord; cloudEvent: Record<string, unknown>; degraded: boolean }> {
    const existing = await this.repo.findByUser(tenantId, input.userId);
    const currentRank = existing ? (STEP_ORDER[existing.currentStep] ?? 0) : 0;
    const targetRank = STEP_ORDER[input.targetStep] ?? 0;

    if (targetRank < currentRank) {
      throw new OnboardingStateError(
        409,
        "INVALID_STEP_REGRESSION",
        `Cannot regress onboarding from '${existing?.currentStep}' to '${input.targetStep}'`
      );
    }

    const templateId = input.selectedTemplateId ?? existing?.selectedTemplateId ?? null;
    if (input.targetStep === "template_selected" && !templateId) {
      throw new OnboardingStateError(400, "MISSING_TEMPLATE_ID", "selectedTemplateId is required");
    }

    const degraded = this.isDegraded(tenantId);
    const items = input.importItems ?? [];
    const normalizedItems = items.map((item, idx) => ({
      fieldId: `q_${idx + 1}`,
      prompt: item.question,
      kind: item.type,
      source: input.importSource ?? "csv_json",
    }));

    const digest = await sha256Hex(
      `${tenantId}:${input.userId}:${input.targetStep}:${normalizedItems.length}`
    );
    const cloudEventId = `ce-f19-${digest.slice(0, 16)}`;

    const record = await this.repo.upsert({
      tenantId,
      userId: input.userId,
      currentStep: input.targetStep,
      selectedTemplateId: templateId,
      importSource: input.importSource ?? existing?.importSource ?? null,
      importedItemsCount: items.length > 0 ? items.length : (existing?.importedItemsCount ?? 0),
      normalizedJson: items.length > 0 ? JSON.stringify(normalizedItems) : (existing?.normalizedJson ?? "{}"),
      completed: input.targetStep === "published",
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:ux-onboarding",
      type: F19_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${input.userId}`,
      time: record.updatedAt.toISOString(),
      data: {
        tenantId,
        userId: record.userId,
        currentStep: record.currentStep,
        importedItemsCount: record.importedItemsCount,
        completed: record.completed,
      },
    };

    return { record, cloudEvent, degraded };
  }

  async listProgress(tenantId: string): Promise<{
    degraded: boolean;
    templates: typeof INTERACTIVE_TEMPLATES;
    records: OnboardingProgressRecord[];
  }> {
    const records = await this.repo.list(tenantId, 100);
    return { degraded: this.isDegraded(tenantId), templates: INTERACTIVE_TEMPLATES, records };
  }

  async getProgressByUserId(tenantId: string, userId: string): Promise<OnboardingProgressRecord | null> {
    const record = await this.repo.findByUser(tenantId, userId);
    if (!record || record.tenantId !== tenantId) {
      return null;
    }
    return record;
  }

  async resetProgress(tenantId: string, userId: string): Promise<boolean> {
    return this.repo.deleteByUser(tenantId, userId);
  }
}
