import { beforeEach, describe, expect, test } from "vitest";
import { resetDefaultLegalFormLockService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://fmgmake.local/api/v2/fmgmake/multi-step-approval-legal-form-lock";

const SAMPLE_FIELDS = [
  {
    key: "privacy_ack",
    label: "Privacy Policy Acknowledgement",
    fieldType: "boolean",
    required: true,
    legalClauseRef: "CCPA-2026-SEC-2",
  },
  {
    key: "signoff_date",
    label: "Effective Date",
    fieldType: "date",
    required: true,
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  const data: unknown = await response.json();
  if (!isRecord(data)) {
    throw new Error("Expected JSON object response");
  }
  return data;
}

function buildPostRequest(body: Record<string, unknown>, tenantId?: string): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (tenantId) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(BASE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function lockFormViaApi(tenantId: string, formId: string): Promise<void> {
  const createRes = await POST(
    buildPostRequest(
      {
        action: "create_form",
        formId,
        title: "Regulated Consent Form",
        fields: SAMPLE_FIELDS,
        actorId: "author-1",
        actorRole: "form_author",
      },
      tenantId
    )
  );
  expect(createRes.status).toBe(201);

  const submitRes = await POST(
    buildPostRequest(
      {
        action: "submit_for_review",
        formId,
        actorId: "author-1",
        actorRole: "form_author",
      },
      tenantId
    )
  );
  expect(submitRes.status).toBe(200);

  const roles = ["compliance", "legal", "security"];
  for (const role of roles) {
    const approveRes = await POST(
      buildPostRequest(
        {
          action: "approve_step",
          formId,
          stepRole: role,
          actorId: `${role}-approver`,
          actorRole: role,
        },
        tenantId
      )
    );
    expect(approveRes.status).toBe(200);
  }
}

describe("R22-F68 API Route (multi-step-approval-legal-form-lock)", () => {
  beforeEach(() => {
    resetDefaultLegalFormLockService();
  });

  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      buildPostRequest({
        action: "create_form",
        title: "No Tenant Form",
        fields: SAMPLE_FIELDS,
        actorId: "author-1",
        actorRole: "form_author",
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("enforces 403 cross-tenant isolation on GET and mismatched body tenantId on POST", async () => {
    await lockFormViaApi("tenant-one", "form-iso-1");

    const crossGet = await GET(
      new Request(`${BASE_URL}?formId=form-iso-1`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-two" },
      })
    );
    expect(crossGet.status).toBe(403);

    const mismatchPost = await POST(
      buildPostRequest(
        {
          action: "submit_for_review",
          tenantId: "tenant-one",
          formId: "form-iso-1",
          actorId: "author-1",
          actorRole: "form_author",
        },
        "tenant-two"
      )
    );
    expect(mismatchPost.status).toBe(403);
  });

  test("executes full draft -> in_review -> locked flow and exposes audit and webhook views via GET", async () => {
    await lockFormViaApi("tenant-one", "form-flow-1");

    const formRes = await GET(
      new Request(`${BASE_URL}?formId=form-flow-1`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-one" },
      })
    );
    expect(formRes.status).toBe(200);
    const formPayload = await readJsonObject(formRes);
    const formRecord = formPayload.form;
    expect(isRecord(formRecord)).toBe(true);
    if (isRecord(formRecord)) {
      expect(formRecord.status).toBe("locked");
      expect(formRecord.currentVersionNumber).toBe(1);
    }

    const auditRes = await GET(
      new Request(`${BASE_URL}?formId=form-flow-1&view=audit`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-one" },
      })
    );
    expect(auditRes.status).toBe(200);
    const auditPayload = await readJsonObject(auditRes);
    expect(Array.isArray(auditPayload.auditTrail)).toBe(true);

    const webhookRes = await GET(
      new Request(`${BASE_URL}?formId=form-flow-1&view=webhooks`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-one" },
      })
    );
    expect(webhookRes.status).toBe(200);
    const webhookPayload = await readJsonObject(webhookRes);
    expect(Array.isArray(webhookPayload.webhookEvents)).toBe(true);
  });

  test("returns 409 Conflict with R03 webhook payload when attempting rogue live edit on locked form", async () => {
    await lockFormViaApi("tenant-one", "form-rogue-1");

    const editRes = await POST(
      buildPostRequest(
        {
          action: "edit_form",
          formId: "form-rogue-1",
          title: "Unauthorized Live Mutation",
          actorId: "author-1",
          actorRole: "form_author",
        },
        "tenant-one"
      )
    );
    expect(editRes.status).toBe(409);
    const payload = await readJsonObject(editRes);
    const errorObj = payload.error;
    expect(isRecord(errorObj)).toBe(true);
    if (isRecord(errorObj)) {
      expect(errorObj.code).toBe("FORM_LOCKED_CONFLICT");
    }
    const webhookObj = payload.emittedWebhook;
    expect(isRecord(webhookObj)).toBe(true);
    if (isRecord(webhookObj)) {
      expect(webhookObj.eventType).toBe("legal_form.edit_rejected_locked");
    }
  });

  test("allows hotfix_approver fast-track on locked form and rejects non-hotfix roles with 403", async () => {
    await lockFormViaApi("tenant-one", "form-hf-1");

    const deniedRes = await POST(
      buildPostRequest(
        {
          action: "apply_hotfix",
          formId: "form-hf-1",
          fields: SAMPLE_FIELDS,
          incidentId: "INC-7788",
          justification: "Critical regulatory disclosure patch",
          actorId: "security-1",
          actorRole: "security",
        },
        "tenant-one"
      )
    );
    expect(deniedRes.status).toBe(403);

    const hotfixRes = await POST(
      buildPostRequest(
        {
          action: "apply_hotfix",
          formId: "form-hf-1",
          title: "Regulated Consent Form (Hotfix)",
          fields: SAMPLE_FIELDS,
          incidentId: "INC-7788",
          justification: "Critical regulatory disclosure patch",
          actorId: "hotfix-admin-1",
          actorRole: "hotfix_approver",
        },
        "tenant-one"
      )
    );
    expect(hotfixRes.status).toBe(200);
    const payload = await readJsonObject(hotfixRes);
    const formRecord = payload.form;
    expect(isRecord(formRecord)).toBe(true);
    if (isRecord(formRecord)) {
      expect(formRecord.currentVersionNumber).toBe(2);
      expect(formRecord.status).toBe("locked");
    }
  });

  test("returns 400 for unsupported action and malformed JSON payloads", async () => {
    const badActionRes = await POST(buildPostRequest({ action: "unknown_action" }, "tenant-one"));
    expect(badActionRes.status).toBe(400);

    const badJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-one",
        },
        body: "{invalid-json",
      })
    );
    expect(badJsonRes.status).toBe(400);
  });
});
