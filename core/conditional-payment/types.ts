export type FormAnswerValue = string | number | boolean | readonly string[];

export type FormAnswers = Readonly<Record<string, FormAnswerValue>>;

export type ConditionOperator = "equals" | "not_equals" | "in" | "gte" | "lte" | "truthy";

export interface PricingAddonRule {
  readonly id: string;
  readonly label: string;
  readonly fieldKey: string;
  readonly operator: ConditionOperator;
  readonly expectedValue?: FormAnswerValue;
  readonly amountCents: number;
}

export interface PaymentBlockConfig {
  readonly blockId: string;
  readonly formId: string;
  readonly tenantId: string;
  readonly currency: string;
  readonly baseAmountCents: number;
  readonly depositPercentage: number;
  readonly addons: readonly PricingAddonRule[];
  readonly checkoutBaseUrl: string;
  readonly resumeBaseUrl: string;
  readonly updatedAt: string;
}

export interface ConfigurePaymentBlockInput {
  readonly blockId: string;
  readonly formId: string;
  readonly currency: string;
  readonly baseAmountCents: number;
  readonly depositPercentage: number;
  readonly addons?: readonly PricingAddonRule[];
  readonly checkoutBaseUrl?: string;
  readonly resumeBaseUrl?: string;
}

export interface AppliedAddon {
  readonly id: string;
  readonly label: string;
  readonly amountCents: number;
}

export interface PriceEvaluationResult {
  readonly currency: string;
  readonly baseAmountCents: number;
  readonly appliedAddons: readonly AppliedAddon[];
  readonly addonsTotalCents: number;
  readonly totalAmountCents: number;
  readonly depositPercentage: number;
  readonly depositAmountCents: number;
  readonly remainingBalanceCents: number;
}

export type CheckoutSessionStatus = "pending" | "completed" | "abandoned";

export interface InitiateCheckoutInput {
  readonly blockId: string;
  readonly submissionId: string;
  readonly answers: FormAnswers;
  readonly customerEmail?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface CheckoutSessionRecord {
  readonly checkoutSessionId: string;
  readonly tenantId: string;
  readonly blockId: string;
  readonly formId: string;
  readonly submissionId: string;
  readonly status: CheckoutSessionStatus;
  readonly currency: string;
  readonly totalAmountCents: number;
  readonly depositAmountCents: number;
  readonly remainingBalanceCents: number;
  readonly appliedAddons: readonly AppliedAddon[];
  readonly handoffUrl: string;
  readonly idempotencyKey: string;
  readonly pciScopeOnR22: "none";
  readonly customerEmail?: string;
  readonly resumeToken?: string;
  readonly resumeUrl?: string;
  readonly statusReason?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpdateSessionStatusInput {
  readonly checkoutSessionId: string;
  readonly status: "completed" | "abandoned";
  readonly reason?: string;
}

export interface ListSessionsFilter {
  readonly blockId?: string;
  readonly status?: CheckoutSessionStatus;
}

export type PaymentErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "PCI_VIOLATION"
  | "INVALID_TRANSITION";
