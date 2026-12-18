import type {
  AppliedAddon,
  CheckoutSessionRecord,
  ConfigurePaymentBlockInput,
  FormAnswerValue,
  FormAnswers,
  InitiateCheckoutInput,
  ListSessionsFilter,
  PaymentBlockConfig,
  PaymentErrorCode,
  PriceEvaluationResult,
  PricingAddonRule,
  UpdateSessionStatusInput,
} from "./types";

const DEFAULT_CHECKOUT_BASE_URL = "https://checkout.r20.fmgmake.internal/sessions";
const DEFAULT_RESUME_BASE_URL = "https://forms.r22.fmgmake.internal/resume";

const FORBIDDEN_PCI_KEYS = new Set([
  "cardnumber",
  "pan",
  "primaryaccountnumber",
  "creditcard",
  "creditcardnumber",
  "ccnumber",
  "cvv",
  "cvc",
  "cvv2",
  "cvc2",
  "securitycode",
  "cardsecuritycode",
  "cardcode",
  "track1",
  "track2",
  "magneticstripe",
]);

export class PaymentServiceError extends Error {
  readonly code: PaymentErrorCode;
  readonly statusCode: number;

  constructor(code: PaymentErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "PaymentServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;

  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code;
    h2 = Math.imul(h2, 0x01000193);
  }

  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}

function isStringArray(value: FormAnswerValue | undefined): value is readonly string[] {
  return Array.isArray(value);
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
}

function passesLuhnCheck(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;

  for (let i = digits.length - 1; i >= 0; i -= 1) {
    const digit = Number(digits[i]);
    if (!Number.isInteger(digit)) {
      return false;
    }
    let value = digit;
    if (shouldDouble) {
      value *= 2;
      if (value > 9) {
        value -= 9;
      }
    }
    sum += value;
    shouldDouble = !shouldDouble;
  }

  return sum % 10 === 0;
}

function looksLikeRawPan(value: string): boolean {
  const compact = value.replaceAll(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(compact)) {
    return false;
  }
  return passesLuhnCheck(compact);
}

export function assertNoPciData(payload: unknown): void {
  if (payload === null || payload === undefined) {
    return;
  }

  if (typeof payload === "string") {
    if (looksLikeRawPan(payload)) {
      throw new PaymentServiceError(
        "PCI_VIOLATION",
        400,
        "Raw card PAN data is prohibited on R22; use hosted R20 checkout handoff."
      );
    }
    return;
  }

  if (Array.isArray(payload)) {
    for (const item of payload) {
      assertNoPciData(item);
    }
    return;
  }

  if (typeof payload === "object") {
    for (const [key, value] of Object.entries(payload)) {
      if (FORBIDDEN_PCI_KEYS.has(normalizeKey(key))) {
        throw new PaymentServiceError(
          "PCI_VIOLATION",
          400,
          `Raw card field "${key}" is prohibited on R22; use hosted R20 checkout handoff.`
        );
      }
      assertNoPciData(value);
    }
  }
}

function assertTenantId(tenantId: string): string {
  const trimmed = tenantId.trim();
  if (trimmed.length === 0) {
    throw new PaymentServiceError("UNAUTHORIZED", 401, "Tenant identifier is required.");
  }
  return trimmed;
}

function isRuleMatched(rule: PricingAddonRule, answer: FormAnswerValue | undefined): boolean {
  switch (rule.operator) {
    case "equals": {
      return answer === rule.expectedValue;
    }
    case "not_equals": {
      return answer !== undefined && answer !== rule.expectedValue;
    }
    case "in": {
      if (!isStringArray(rule.expectedValue) || answer === undefined) {
        return false;
      }
      const expectedList = rule.expectedValue;
      if (isStringArray(answer)) {
        return answer.some((item) => expectedList.includes(item));
      }
      return expectedList.includes(String(answer));
    }
    case "gte": {
      return (
        typeof answer === "number" && typeof rule.expectedValue === "number" && answer >= rule.expectedValue
      );
    }
    case "lte": {
      return (
        typeof answer === "number" && typeof rule.expectedValue === "number" && answer <= rule.expectedValue
      );
    }
    case "truthy": {
      if (isStringArray(answer)) {
        return answer.length > 0;
      }
      return Boolean(answer);
    }
    default: {
      throw new PaymentServiceError(
        "VALIDATION_ERROR",
        400,
        `Unsupported pricing rule operator: ${String(rule.operator)}`
      );
    }
  }
}

export function evaluateConditionalPricing(
  config: Pick<PaymentBlockConfig, "currency" | "baseAmountCents" | "depositPercentage" | "addons">,
  answers: FormAnswers
): PriceEvaluationResult {
  const appliedAddons: AppliedAddon[] = [];
  let addonsTotalCents = 0;

  for (const rule of config.addons) {
    const answer = answers[rule.fieldKey];
    if (isRuleMatched(rule, answer)) {
      appliedAddons.push({
        id: rule.id,
        label: rule.label,
        amountCents: rule.amountCents,
      });
      addonsTotalCents += rule.amountCents;
    }
  }

  const totalAmountCents = Math.max(0, config.baseAmountCents + addonsTotalCents);
  const depositAmountCents = Math.round((totalAmountCents * config.depositPercentage) / 100);
  const remainingBalanceCents = totalAmountCents - depositAmountCents;

  return {
    currency: config.currency,
    baseAmountCents: config.baseAmountCents,
    appliedAddons,
    addonsTotalCents,
    totalAmountCents,
    depositPercentage: config.depositPercentage,
    depositAmountCents,
    remainingBalanceCents,
  };
}

function serializeAnswersCanonically(answers: FormAnswers): string {
  const sortedKeys = Object.keys(answers).toSorted();
  const pairs: string[] = [];

  for (const key of sortedKeys) {
    const value = answers[key];
    const normalizedValue = isStringArray(value) ? value.toSorted().join(",") : String(value);
    pairs.push(`${key}=${normalizedValue}`);
  }

  return pairs.join("&");
}

function validateAddonRules(addons: readonly PricingAddonRule[]): void {
  for (const rule of addons) {
    if (rule.id.trim().length === 0 || rule.fieldKey.trim().length === 0) {
      throw new PaymentServiceError(
        "VALIDATION_ERROR",
        400,
        "Each pricing add-on rule requires non-empty id and fieldKey."
      );
    }
    if (!Number.isInteger(rule.amountCents)) {
      throw new PaymentServiceError(
        "VALIDATION_ERROR",
        400,
        `Add-on "${rule.id}" amountCents must be an integer.`
      );
    }
  }
}

export class ConditionalPaymentService {
  private readonly configs = new Map<string, PaymentBlockConfig>();
  private readonly sessions = new Map<string, CheckoutSessionRecord>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly nowProvider: () => Date;

  constructor(nowProvider: () => Date = () => new Date()) {
    this.nowProvider = nowProvider;
  }

  configurePaymentBlock(tenantId: string, input: ConfigurePaymentBlockInput): PaymentBlockConfig {
    const resolvedTenantId = assertTenantId(tenantId);
    assertNoPciData(input);

    const blockId = input.blockId.trim();
    const formId = input.formId.trim();
    const currency = input.currency.trim().toUpperCase();

    if (blockId.length === 0 || formId.length === 0) {
      throw new PaymentServiceError("VALIDATION_ERROR", 400, "blockId and formId are required.");
    }

    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new PaymentServiceError("VALIDATION_ERROR", 400, "currency must be a 3-letter ISO code.");
    }

    if (!Number.isInteger(input.baseAmountCents) || input.baseAmountCents < 0) {
      throw new PaymentServiceError(
        "VALIDATION_ERROR",
        400,
        "baseAmountCents must be a non-negative integer."
      );
    }

    if (
      !Number.isFinite(input.depositPercentage) ||
      input.depositPercentage < 0 ||
      input.depositPercentage > 100
    ) {
      throw new PaymentServiceError("VALIDATION_ERROR", 400, "depositPercentage must be between 0 and 100.");
    }

    const addons = input.addons ?? [];
    validateAddonRules(addons);

    const existing = this.configs.get(blockId);
    if (existing && existing.tenantId !== resolvedTenantId) {
      throw new PaymentServiceError("FORBIDDEN", 403, "Payment block belongs to a different tenant.");
    }

    const config: PaymentBlockConfig = {
      blockId,
      formId,
      tenantId: resolvedTenantId,
      currency,
      baseAmountCents: input.baseAmountCents,
      depositPercentage: input.depositPercentage,
      addons: [...addons],
      checkoutBaseUrl: (input.checkoutBaseUrl ?? DEFAULT_CHECKOUT_BASE_URL).replace(/\/+$/, ""),
      resumeBaseUrl: (input.resumeBaseUrl ?? DEFAULT_RESUME_BASE_URL).replace(/\/+$/, ""),
      updatedAt: this.nowProvider().toISOString(),
    };

    this.configs.set(blockId, config);
    return config;
  }

  initiateCheckout(tenantId: string, input: InitiateCheckoutInput): CheckoutSessionRecord {
    const resolvedTenantId = assertTenantId(tenantId);
    assertNoPciData(input);

    const blockId = input.blockId.trim();
    const submissionId = input.submissionId.trim();

    if (blockId.length === 0 || submissionId.length === 0) {
      throw new PaymentServiceError("VALIDATION_ERROR", 400, "blockId and submissionId are required.");
    }

    const config = this.configs.get(blockId);
    if (!config) {
      throw new PaymentServiceError("NOT_FOUND", 404, `Payment block "${blockId}" not found.`);
    }

    if (config.tenantId !== resolvedTenantId) {
      throw new PaymentServiceError("FORBIDDEN", 403, "Cross-tenant access to payment block is forbidden.");
    }

    const pricing = evaluateConditionalPricing(config, input.answers);
    const canonicalAnswers = serializeAnswersCanonically(input.answers);
    const idempotencySeed = [
      resolvedTenantId,
      config.blockId,
      submissionId,
      String(pricing.totalAmountCents),
      String(pricing.depositAmountCents),
      canonicalAnswers,
    ].join("|");
    const idempotencyKey = `idem_${fnv1aHex(idempotencySeed)}`;
    const indexKey = `${resolvedTenantId}:${idempotencyKey}`;

    const existingSessionId = this.idempotencyIndex.get(indexKey);
    if (existingSessionId) {
      const existingSession = this.sessions.get(existingSessionId);
      if (existingSession) {
        return existingSession;
      }
    }

    const checkoutSessionId = `r20_chk_${fnv1aHex(`session|${resolvedTenantId}|${idempotencyKey}`)}`;
    const handoffUrl = `${config.checkoutBaseUrl}/${encodeURIComponent(checkoutSessionId)}?tenant=${encodeURIComponent(resolvedTenantId)}&idempotency_key=${encodeURIComponent(idempotencyKey)}`;
    const timestamp = this.nowProvider().toISOString();

    const record: CheckoutSessionRecord = {
      checkoutSessionId,
      tenantId: resolvedTenantId,
      blockId: config.blockId,
      formId: config.formId,
      submissionId,
      status: "pending" as const,
      currency: pricing.currency,
      totalAmountCents: pricing.totalAmountCents,
      depositAmountCents: pricing.depositAmountCents,
      remainingBalanceCents: pricing.remainingBalanceCents,
      appliedAddons: pricing.appliedAddons,
      handoffUrl,
      idempotencyKey,
      pciScopeOnR22: "none" as const,
      customerEmail: input.customerEmail,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this.sessions.set(checkoutSessionId, record);
    this.idempotencyIndex.set(indexKey, checkoutSessionId);
    return record;
  }

  updateSessionStatus(tenantId: string, input: UpdateSessionStatusInput): CheckoutSessionRecord {
    const resolvedTenantId = assertTenantId(tenantId);
    assertNoPciData(input);

    const sessionId = input.checkoutSessionId.trim();
    if (sessionId.length === 0) {
      throw new PaymentServiceError("VALIDATION_ERROR", 400, "checkoutSessionId is required.");
    }

    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new PaymentServiceError("NOT_FOUND", 404, `Checkout session "${sessionId}" not found.`);
    }

    if (session.tenantId !== resolvedTenantId) {
      throw new PaymentServiceError(
        "FORBIDDEN",
        403,
        "Cross-tenant access to checkout session is forbidden."
      );
    }

    if (session.status !== "pending") {
      throw new PaymentServiceError(
        "INVALID_TRANSITION",
        409,
        `Cannot transition session from "${session.status}" to "${input.status}".`
      );
    }

    const config = this.configs.get(session.blockId);
    const resumeBaseUrl = config?.resumeBaseUrl ?? DEFAULT_RESUME_BASE_URL;
    const timestamp = this.nowProvider().toISOString();

    if (input.status === "abandoned") {
      const signature = fnv1aHex(
        `resume-sig|${resolvedTenantId}|${session.checkoutSessionId}|${session.submissionId}|${session.idempotencyKey}`
      );
      const tokenBody = fnv1aHex(`resume-token|${session.checkoutSessionId}|${signature}`);
      const resumeToken = `r22_res_${tokenBody}_${signature}`;
      const resumeUrl = `${resumeBaseUrl}?session=${encodeURIComponent(session.checkoutSessionId)}&token=${encodeURIComponent(resumeToken)}`;

      const updated: CheckoutSessionRecord = {
        ...session,
        status: "abandoned" as const,
        resumeToken,
        resumeUrl,
        statusReason: input.reason,
        updatedAt: timestamp,
      };
      this.sessions.set(sessionId, updated);
      return updated;
    }

    const completed: CheckoutSessionRecord = {
      ...session,
      status: "completed" as const,
      statusReason: input.reason,
      updatedAt: timestamp,
    };
    this.sessions.set(sessionId, completed);
    return completed;
  }

  getSession(tenantId: string, checkoutSessionId: string): CheckoutSessionRecord {
    const resolvedTenantId = assertTenantId(tenantId);
    const sessionId = checkoutSessionId.trim();

    if (sessionId.length === 0) {
      throw new PaymentServiceError("VALIDATION_ERROR", 400, "checkoutSessionId is required.");
    }

    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new PaymentServiceError("NOT_FOUND", 404, `Checkout session "${sessionId}" not found.`);
    }

    if (session.tenantId !== resolvedTenantId) {
      throw new PaymentServiceError(
        "FORBIDDEN",
        403,
        "Cross-tenant access to checkout session is forbidden."
      );
    }

    return session;
  }

  listSessions(tenantId: string, filter?: ListSessionsFilter): readonly CheckoutSessionRecord[] {
    const resolvedTenantId = assertTenantId(tenantId);
    const matches: CheckoutSessionRecord[] = [];

    for (const session of this.sessions.values()) {
      if (session.tenantId !== resolvedTenantId) {
        continue;
      }
      if (filter?.blockId && session.blockId !== filter.blockId) {
        continue;
      }
      if (filter?.status && session.status !== filter.status) {
        continue;
      }
      matches.push(session);
    }

    return matches.toSorted(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) || a.checkoutSessionId.localeCompare(b.checkoutSessionId)
    );
  }
}

export function createConditionalPaymentService(nowProvider?: () => Date): ConditionalPaymentService {
  return new ConditionalPaymentService(nowProvider);
}
