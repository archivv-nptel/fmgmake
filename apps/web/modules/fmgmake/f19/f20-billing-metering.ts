import { derivePurposeKeyHex, signHmacSha256, verifyHmacSha256 } from "../crypto";
import { type BillingMeterInput, type BillingPlanChangeInput } from "./schemas";

export const F20_CLOUDEVENT_TYPE = "com.meridian.r22.stripe_usage_metering_self_serve_billing.v1";

export interface BillingEntitlementRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly planTier: string;
  readonly billingWindow: string;
  readonly monthlyQuota: number;
  readonly usedUnits: number;
  readonly overageUnits: number;
  readonly stripeCustomerId: string | null;
  readonly entitlementHmac: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface BillingEntitlementRepository {
  findByWindow(tenantId: string, billingWindow: string): Promise<BillingEntitlementRecord | null>;
  upsert(
    data: Omit<BillingEntitlementRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<BillingEntitlementRecord>;
  list(tenantId: string, limit?: number): Promise<BillingEntitlementRecord[]>;
}

const PLAN_QUOTAS: Readonly<Record<string, number>> = {
  free: 1_000,
  pro: 25_000,
  team: 100_000,
  enterprise: 1_000_000,
};

export class BillingMeteringError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export class ProductionBillingMeteringService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: BillingEntitlementRepository,
    private readonly masterSecret: string
  ) {}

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

  private async getHmacKey(): Promise<string> {
    return derivePurposeKeyHex(this.masterSecret, "hmac-signing");
  }

  async signStripeWebhookPayload(
    tenantId: string,
    billingWindow: string,
    unitsDelta: number
  ): Promise<string> {
    const hmacKey = await this.getHmacKey();
    return signHmacSha256(hmacKey, `stripe:${tenantId}:${billingWindow}:${unitsDelta}`);
  }

  async recordUsage(
    tenantId: string,
    input: BillingMeterInput
  ): Promise<{
    record: BillingEntitlementRecord;
    allowed: boolean;
    cloudEvent: Record<string, unknown>;
    degraded: boolean;
  }> {
    const hmacKey = await this.getHmacKey();

    if (input.stripeWebhookSignature) {
      const validSig = await verifyHmacSha256(
        hmacKey,
        `stripe:${tenantId}:${input.billingWindow}:${input.unitsDelta}`,
        input.stripeWebhookSignature
      );
      if (!validSig) {
        throw new BillingMeteringError(
          403,
          "INVALID_STRIPE_SIGNATURE",
          "Stripe webhook HMAC verification failed"
        );
      }
    }

    const existing = await this.repo.findByWindow(tenantId, input.billingWindow);
    const effectiveTier = existing?.planTier ?? input.planTier;
    const monthlyQuota = PLAN_QUOTAS[effectiveTier] ?? 1_000;
    const nextUsed = (existing?.usedUnits ?? 0) + input.unitsDelta;
    const overageUnits = Math.max(0, nextUsed - monthlyQuota);
    const degraded = this.isDegraded(tenantId);
    const allowed = degraded ? true : overageUnits === 0 || effectiveTier === "enterprise";
    const status = overageUnits > 0 ? "overage" : "active";

    const entitlementHmac = await signHmacSha256(
      hmacKey,
      `${tenantId}:${input.billingWindow}:${effectiveTier}:${nextUsed}:${monthlyQuota}`
    );
    const cloudEventId = `ce-f20-${entitlementHmac.slice(0, 16)}`;

    const record = await this.repo.upsert({
      tenantId,
      planTier: effectiveTier,
      billingWindow: input.billingWindow,
      monthlyQuota,
      usedUnits: nextUsed,
      overageUnits,
      stripeCustomerId: input.stripeCustomerId ?? existing?.stripeCustomerId ?? null,
      entitlementHmac,
      status,
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:billing-metering",
      type: F20_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${record.billingWindow}`,
      time: record.updatedAt.toISOString(),
      data: {
        tenantId,
        planTier: record.planTier,
        usedUnits: record.usedUnits,
        overageUnits: record.overageUnits,
        allowed,
      },
    };

    return { record, allowed, cloudEvent, degraded };
  }

  async changePlan(tenantId: string, input: BillingPlanChangeInput): Promise<BillingEntitlementRecord> {
    const existing = await this.repo.findByWindow(tenantId, input.billingWindow);
    const usedUnits = existing?.usedUnits ?? 0;
    const monthlyQuota = PLAN_QUOTAS[input.planTier] ?? 1_000;
    const overageUnits = Math.max(0, usedUnits - monthlyQuota);
    const hmacKey = await this.getHmacKey();
    const entitlementHmac = await signHmacSha256(
      hmacKey,
      `${tenantId}:${input.billingWindow}:${input.planTier}:${usedUnits}:${monthlyQuota}`
    );

    return this.repo.upsert({
      tenantId,
      planTier: input.planTier,
      billingWindow: input.billingWindow,
      monthlyQuota,
      usedUnits,
      overageUnits,
      stripeCustomerId: existing?.stripeCustomerId ?? null,
      entitlementHmac,
      status: overageUnits > 0 ? "overage" : "active",
      cloudEventId: `ce-f20-${entitlementHmac.slice(0, 16)}`,
    });
  }

  async getEntitlementById(tenantId: string, id: string): Promise<BillingEntitlementRecord | null> {
    const records = await this.repo.list(tenantId, 1000);
    const match = records.find((record) => record.id === id);
    if (!match || match.tenantId !== tenantId) {
      return null;
    }
    return match;
  }

  async listEntitlements(
    tenantId: string
  ): Promise<{ degraded: boolean; records: BillingEntitlementRecord[] }> {
    const records = await this.repo.list(tenantId, 50);
    return { degraded: this.isDegraded(tenantId), records };
  }
}
