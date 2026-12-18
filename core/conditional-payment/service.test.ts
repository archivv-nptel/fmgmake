import { describe, expect, test } from "vitest";
import {
  PaymentServiceError,
  createConditionalPaymentService,
  evaluateConditionalPricing,
  fnv1aHex,
} from "./index";

describe("ConditionalPaymentService", () => {
  test("computes exact integer cents for base amount, conditional add-ons, and deposit percentage", () => {
    const result = evaluateConditionalPricing(
      {
        currency: "USD",
        baseAmountCents: 15000,
        depositPercentage: 30,
        addons: [
          {
            id: "vip-seating",
            label: "VIP Seating",
            fieldKey: "tier",
            operator: "equals",
            expectedValue: "vip",
            amountCents: 4500,
          },
          {
            id: "rush-processing",
            label: "Rush Processing",
            fieldKey: "rush",
            operator: "truthy",
            amountCents: 2500,
          },
          {
            id: "group-extra",
            label: "Group Size Surcharge",
            fieldKey: "guests",
            operator: "gte",
            expectedValue: 5,
            amountCents: 3000,
          },
          {
            id: "unused-addon",
            label: "Parking",
            fieldKey: "parking",
            operator: "in",
            expectedValue: ["valet", "covered"],
            amountCents: 1200,
          },
        ],
      },
      {
        tier: "vip",
        rush: true,
        guests: 6,
        parking: "street",
      }
    );

    expect(result.baseAmountCents).toBe(15000);
    expect(result.addonsTotalCents).toBe(10000);
    expect(result.totalAmountCents).toBe(25000);
    expect(result.depositAmountCents).toBe(7500);
    expect(result.remainingBalanceCents).toBe(17500);
    expect(result.appliedAddons).toHaveLength(3);
  });

  test("generates hosted R20 checkout handoff with zero PCI scope and idempotent retries", () => {
    const service = createConditionalPaymentService(() => new Date("2026-12-18T10:00:00.000Z"));

    service.configurePaymentBlock("tenant-alpha", {
      blockId: "blk-retreat",
      formId: "form-retreat-2026",
      currency: "usd",
      baseAmountCents: 50000,
      depositPercentage: 25,
      addons: [
        {
          id: "airport-shuttle",
          label: "Airport Shuttle",
          fieldKey: "shuttle",
          operator: "truthy",
          amountCents: 6000,
        },
      ],
    });

    const first = service.initiateCheckout("tenant-alpha", {
      blockId: "blk-retreat",
      submissionId: "sub-001",
      answers: { shuttle: true, roomType: "suite" },
      customerEmail: "guest@example.com",
    });

    const retry = service.initiateCheckout("tenant-alpha", {
      blockId: "blk-retreat",
      submissionId: "sub-001",
      answers: { roomType: "suite", shuttle: true },
      customerEmail: "guest@example.com",
    });

    expect(first.pciScopeOnR22).toBe("none");
    expect(first.status).toBe("pending");
    expect(first.totalAmountCents).toBe(56000);
    expect(first.depositAmountCents).toBe(14000);
    expect(first.remainingBalanceCents).toBe(42000);
    expect(first.checkoutSessionId).toMatch(/^r20_chk_[0-9a-f]{16}$/);
    expect(first.idempotencyKey).toMatch(/^idem_[0-9a-f]{16}$/);
    expect(first.handoffUrl).toContain(first.checkoutSessionId);
    expect(first.handoffUrl).toContain(first.idempotencyKey);
    expect(retry.checkoutSessionId).toBe(first.checkoutSessionId);
    expect(retry.idempotencyKey).toBe(first.idempotencyKey);
  });

  test("rejects payloads containing raw card PAN or CVV fields with PCI_VIOLATION", () => {
    const service = createConditionalPaymentService();

    service.configurePaymentBlock("tenant-alpha", {
      blockId: "blk-booking",
      formId: "form-booking",
      currency: "USD",
      baseAmountCents: 10000,
      depositPercentage: 50,
    });

    expect(() =>
      service.initiateCheckout("tenant-alpha", {
        blockId: "blk-booking",
        submissionId: "sub-pan",
        answers: { card_number: "4111-1111-1111-1111" },
      })
    ).toThrowError(PaymentServiceError);

    expect(() =>
      service.initiateCheckout("tenant-alpha", {
        blockId: "blk-booking",
        submissionId: "sub-cvv",
        answers: { notes: "pay now" },
        metadata: { nested: { cvv: "123" } },
      })
    ).toThrowError(/prohibited on R22/i);

    expect(() =>
      service.initiateCheckout("tenant-alpha", {
        blockId: "blk-booking",
        submissionId: "sub-raw-luhn",
        answers: { comment: "4532015112830366" },
      })
    ).toThrowError(/Raw card PAN data is prohibited/i);
  });

  test("issues signed partial-save resume token and link when transitioning pending to abandoned", () => {
    const service = createConditionalPaymentService(() => new Date("2026-12-18T11:30:00.000Z"));

    service.configurePaymentBlock("tenant-alpha", {
      blockId: "blk-deposit",
      formId: "form-deposit",
      currency: "EUR",
      baseAmountCents: 20000,
      depositPercentage: 40,
      resumeBaseUrl: "https://forms.example.com/resume-deposit",
    });

    const session = service.initiateCheckout("tenant-alpha", {
      blockId: "blk-deposit",
      submissionId: "sub-abandon-1",
      answers: {},
    });

    const abandoned = service.updateSessionStatus("tenant-alpha", {
      checkoutSessionId: session.checkoutSessionId,
      status: "abandoned",
      reason: "checkout_timeout",
    });

    expect(abandoned.status).toBe("abandoned");
    expect(abandoned.resumeToken).toMatch(/^r22_res_[0-9a-f]{16}_[0-9a-f]{16}$/);
    expect(abandoned.resumeUrl).toContain("https://forms.example.com/resume-deposit?");
    expect(abandoned.resumeUrl).toContain(abandoned.checkoutSessionId);
    expect(abandoned.resumeUrl).toContain(abandoned.resumeToken ?? "");
    expect(abandoned.statusReason).toBe("checkout_timeout");
  });

  test("transitions pending to completed without resume link and rejects duplicate transitions", () => {
    const service = createConditionalPaymentService();

    service.configurePaymentBlock("tenant-alpha", {
      blockId: "blk-complete",
      formId: "form-complete",
      currency: "GBP",
      baseAmountCents: 12000,
      depositPercentage: 100,
    });

    const session = service.initiateCheckout("tenant-alpha", {
      blockId: "blk-complete",
      submissionId: "sub-comp-1",
      answers: {},
    });

    const completed = service.updateSessionStatus("tenant-alpha", {
      checkoutSessionId: session.checkoutSessionId,
      status: "completed",
    });

    expect(completed.status).toBe("completed");
    expect(completed.resumeToken).toBeUndefined();
    expect(completed.resumeUrl).toBeUndefined();

    expect(() =>
      service.updateSessionStatus("tenant-alpha", {
        checkoutSessionId: session.checkoutSessionId,
        status: "abandoned",
      })
    ).toThrowError(/Cannot transition session/i);
  });

  test("enforces tenant isolation across configure, checkout, getSession, updateSessionStatus, and listSessions", () => {
    const service = createConditionalPaymentService();

    service.configurePaymentBlock("tenant-one", {
      blockId: "blk-shared-id",
      formId: "form-one",
      currency: "USD",
      baseAmountCents: 10000,
      depositPercentage: 20,
    });

    const session = service.initiateCheckout("tenant-one", {
      blockId: "blk-shared-id",
      submissionId: "sub-t1",
      answers: {},
    });

    expect(() =>
      service.configurePaymentBlock("tenant-two", {
        blockId: "blk-shared-id",
        formId: "form-two",
        currency: "USD",
        baseAmountCents: 5000,
        depositPercentage: 10,
      })
    ).toThrowError(/different tenant/i);

    expect(() =>
      service.initiateCheckout("tenant-two", {
        blockId: "blk-shared-id",
        submissionId: "sub-t2",
        answers: {},
      })
    ).toThrowError(/Cross-tenant access/i);

    expect(() => service.getSession("tenant-two", session.checkoutSessionId)).toThrowError(
      /Cross-tenant access/i
    );

    expect(() =>
      service.updateSessionStatus("tenant-two", {
        checkoutSessionId: session.checkoutSessionId,
        status: "abandoned",
      })
    ).toThrowError(/Cross-tenant access/i);

    expect(service.listSessions("tenant-two")).toHaveLength(0);
    expect(service.listSessions("tenant-one")).toHaveLength(1);
  });

  test("validates payment block inputs and rejects empty tenant identifiers", () => {
    const service = createConditionalPaymentService();

    expect(() =>
      service.configurePaymentBlock("", {
        blockId: "blk-1",
        formId: "form-1",
        currency: "USD",
        baseAmountCents: 1000,
        depositPercentage: 50,
      })
    ).toThrowError(/Tenant identifier is required/i);

    expect(() =>
      service.configurePaymentBlock("tenant-one", {
        blockId: "blk-bad-cents",
        formId: "form-1",
        currency: "USD",
        baseAmountCents: 10.5,
        depositPercentage: 50,
      })
    ).toThrowError(/non-negative integer/i);

    expect(() =>
      service.configurePaymentBlock("tenant-one", {
        blockId: "blk-bad-pct",
        formId: "form-1",
        currency: "USD",
        baseAmountCents: 1000,
        depositPercentage: 125,
      })
    ).toThrowError(/between 0 and 100/i);
  });

  test("fnv1aHex produces deterministic 16-char lowercase hex digests", () => {
    const hashA = fnv1aHex("tenant-1|blk-1|sub-1");
    const hashB = fnv1aHex("tenant-1|blk-1|sub-1");
    const hashC = fnv1aHex("tenant-1|blk-1|sub-2");

    expect(hashA).toMatch(/^[0-9a-f]{16}$/);
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashC);
  });
});
