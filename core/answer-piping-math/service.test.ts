import { beforeEach, describe, expect, test } from "vitest";
import { AnswerPipingMathService, escapeHtml, evaluateMathExpression, renderPipedTemplate } from "./service";

describe("core/answer-piping-math", () => {
  let service: AnswerPipingMathService;

  beforeEach(() => {
    service = new AnswerPipingMathService();
  });

  test("evaluates arithmetic precedence, parentheses, unary minus, and variables", () => {
    const result = evaluateMathExpression("-(base + seats * rate) / 2 + bonus", {
      variables: { base: 100, seats: 4, rate: 25, bonus: 150 },
    });

    expect(result).toEqual({
      ok: true,
      value: 50,
      usedFallback: false,
    });
  });

  test("supports safe math functions min, max, round, abs, and clamp", () => {
    const result = evaluateMathExpression("clamp(round(abs(-19.456), 2) + min(10, 5, 8) + max(2, 7), 0, 30)");

    expect(result).toEqual({
      ok: true,
      value: 30,
      usedFallback: false,
    });

    const rounded = evaluateMathExpression("round(12.3456, 2)");
    expect(rounded).toEqual({
      ok: true,
      value: 12.35,
      usedFallback: false,
    });
  });

  test("guards division-by-zero and non-finite inputs with error or fallback", () => {
    const divError = evaluateMathExpression("subtotal / count", {
      variables: { subtotal: 500, count: 0 },
    });
    expect(divError.ok).toBe(false);
    if (!divError.ok) {
      expect(divError.error.code).toBe("DIVISION_BY_ZERO");
    }

    const divFallback = evaluateMathExpression("subtotal / count", {
      variables: { subtotal: 500, count: 0 },
      fallbackValue: 0,
    });
    expect(divFallback).toEqual({
      ok: true,
      value: 0,
      usedFallback: true,
    });

    const nonFinite = evaluateMathExpression("x + 1", {
      variables: { x: Number.NaN },
      fallbackValue: -1,
    });
    expect(nonFinite).toEqual({
      ok: true,
      value: -1,
      usedFallback: true,
    });
  });

  test("blocks unsupported functions and malformed syntax without eval", () => {
    const unknownFn = evaluateMathExpression("eval(1 + 1)");
    expect(unknownFn.ok).toBe(false);
    if (!unknownFn.ok) {
      expect(unknownFn.error.code).toBe("UNKNOWN_FUNCTION");
    }

    const syntaxErr = evaluateMathExpression("10 + * 5");
    expect(syntaxErr.ok).toBe(false);
    if (!syntaxErr.ok) {
      expect(syntaxErr.error.code).toBe("SYNTAX_ERROR");
    }
  });

  test("renders piped templates with computed formulas, fallbacks, and XSS escaping", () => {
    const output = renderPipedTemplate(
      "Hello {{first_name}} from {{company|your team}}, your quote is ${{total}} ({{note}})",
      {
        answers: {
          first_name: '<script>alert("xss")</script>',
          seats: 5,
          price: 40,
          discount: 10,
        },
        formulas: {
          subtotal: "seats * price",
          total: "round(subtotal - discount, 2)",
        },
      }
    );

    expect(output.computedValues).toEqual({ subtotal: 200, total: 190 });
    expect(output.missingVariables).toEqual(["note"]);
    expect(output.formulaErrors).toEqual({});
    expect(output.rendered).toBe(
      "Hello &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; from your team, your quote is $190 ()"
    );
    expect(escapeHtml(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&#39;");
  });

  test("enforces multi-tenant isolation on rule retrieval and execution", () => {
    const ruleA = service.createRule("tenant-a", {
      name: "total",
      expression: "round(qty * unit_price, 2)",
      template: "Hi {{customer|guest}}, total is ${{total}}",
      fallbackValue: 0,
    });
    service.createRule("tenant-b", {
      name: "total",
      expression: "qty * 10",
      template: "Tenant B total: ${{total}}",
    });

    expect(service.listRules("tenant-a")).toHaveLength(1);
    expect(service.getRuleForTenant("tenant-b", ruleA.id)).toEqual({ status: "forbidden" });
    expect(service.getRuleForTenant("tenant-a", "rule-999")).toEqual({ status: "not_found" });

    const execution = service.executeRuleForTenant("tenant-a", ruleA.id, {
      customer: "Asha & Co",
      qty: 3,
      unit_price: 49.99,
    });
    expect(execution.status).toBe("ok");
    if (execution.status === "ok") {
      expect(execution.evaluation).toEqual({
        ok: true,
        value: 149.97,
        usedFallback: false,
      });
      expect(execution.render.rendered).toBe("Hi Asha &amp; Co, total is $149.97");
    }

    expect(service.executeRuleForTenant("tenant-b", ruleA.id, { qty: 3 })).toEqual({
      status: "forbidden",
    });
  });
});
