import { OnboardingDomainError, type OnboardingProgressRecord } from "./types";

export interface OnboardingRepository {
  save(record: OnboardingProgressRecord): OnboardingProgressRecord;
  findById(organizationId: string, sessionId: string): OnboardingProgressRecord | null;
  listByOrganization(organizationId: string): readonly OnboardingProgressRecord[];
  clear(): void;
}

function cloneRecord(record: OnboardingProgressRecord): OnboardingProgressRecord {
  return {
    ...record,
    completedSteps: [...record.completedSteps],
    appliedIdempotencyKeys: [...record.appliedIdempotencyKeys],
    lcpSamples: record.lcpSamples.map((sample) => ({ ...sample })),
    importedSchema: record.importedSchema
      ? {
          ...record.importedSchema,
          fields: record.importedSchema.fields.map((field) =>
            field.options ? { ...field, options: [...field.options] } : { ...field }
          ),
          warnings: [...record.importedSchema.warnings],
        }
      : null,
  };
}

function buildTenantKey(organizationId: string, sessionId: string): string {
  return `${organizationId}::${sessionId}`;
}

export class InMemoryOnboardingRepository implements OnboardingRepository {
  private readonly store = new Map<string, OnboardingProgressRecord>();

  save(record: OnboardingProgressRecord): OnboardingProgressRecord {
    const trimmedOrg = record.organizationId.trim();
    const trimmedSession = record.sessionId.trim();
    if (!trimmedOrg || !trimmedSession) {
      throw new OnboardingDomainError(
        "INVALID_INPUT",
        "organizationId and sessionId are required to persist onboarding progress.",
        400
      );
    }

    const key = buildTenantKey(trimmedOrg, trimmedSession);
    const existing = this.store.get(key);
    if (existing && existing.organizationId !== trimmedOrg) {
      throw new OnboardingDomainError(
        "TENANT_MISMATCH",
        "Tenant isolation violation while saving onboarding progress.",
        403
      );
    }

    const snapshot = cloneRecord(record);
    this.store.set(key, snapshot);
    return cloneRecord(snapshot);
  }

  findById(organizationId: string, sessionId: string): OnboardingProgressRecord | null {
    const trimmedOrg = organizationId.trim();
    const trimmedSession = sessionId.trim();
    if (!trimmedOrg || !trimmedSession) {
      return null;
    }

    const found = this.store.get(buildTenantKey(trimmedOrg, trimmedSession));
    if (!found || found.organizationId !== trimmedOrg) {
      return null;
    }

    return cloneRecord(found);
  }

  listByOrganization(organizationId: string): readonly OnboardingProgressRecord[] {
    const trimmedOrg = organizationId.trim();
    if (!trimmedOrg) {
      return [];
    }

    const results: OnboardingProgressRecord[] = [];
    for (const record of this.store.values()) {
      if (record.organizationId === trimmedOrg) {
        results.push(cloneRecord(record));
      }
    }
    return results;
  }

  clear(): void {
    this.store.clear();
  }
}
