import { beforeEach, describe, expect, test } from "vitest";
import {
  CLOUDEVENT_TYPE,
  CONTRACT_ID,
  OWNERSHIP_ID,
  TABLE_MODEL_NAME,
} from "../../../../../../../analytics/bi/index";
import { resetBiService } from "./handlers";
import { GET, POST } from "./route";

const ROUTE_URL = "http://localhost:3000/api/v2/fmgmake/r37-embedded-analytics-executive-dashboards";

const ADMIN_ACTOR = {
  tenantId: "tenant-alpha",
  actorId: "admin-1",
  roles: ["bi_admin", "dashboard_scheduler"],
};

const VIEWER_ACTOR = {
  tenantId: "tenant-alpha",
  actorId: "exec-1",
  roles: ["executive_viewer"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await response.json();
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object response");
  }
  return parsed;
}

function makePostRequest(payload: unknown): Request {
  return new Request(ROUTE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

describe("API /api/v2/fmgmake/r37-embedded-analytics-executive-dashboards", () => {
  beforeEach(() => {
    resetBiService();
  });

  test("GET returns adapter metadata for OWN-15 and fmgmake_report_schedules_f23", async () => {
    const response = await GET(new Request(ROUTE_URL));
    expect(response.status).toBe(200);

    const json = await readJsonObject(response);
    const data = json["data"];
    expect(isRecord(data)).toBe(true);
    if (isRecord(data)) {
      expect(data["ownership"]).toBe(OWNERSHIP_ID);
      expect(data["contract"]).toBe(CONTRACT_ID);
      expect(data["tableModel"]).toBe(TABLE_MODEL_NAME);
      expect(data["cloudEventType"]).toBe(CLOUDEVENT_TYPE);
    }
  });

  test("POST mint_jwt and verify_jwt round-trip validates RS256 token", async () => {
    const mintRes = await POST(
      makePostRequest({
        action: "mint_jwt",
        actor: VIEWER_ACTOR,
        dashboardId: "exec-rev-01",
        ttlSeconds: 300,
      })
    );
    expect(mintRes.status).toBe(201);

    const mintJson = await readJsonObject(mintRes);
    const minted = mintJson["data"];
    expect(isRecord(minted)).toBe(true);
    const token = isRecord(minted) && typeof minted["token"] === "string" ? minted["token"] : "";
    expect(token.split(".")).toHaveLength(3);

    const verifyRes = await POST(
      makePostRequest({
        action: "verify_jwt",
        token,
        expectedTenantId: "tenant-alpha",
        expectedDashboardId: "exec-rev-01",
      })
    );
    expect(verifyRes.status).toBe(200);
    const verifyJson = await readJsonObject(verifyRes);
    const verified = verifyJson["data"];
    expect(isRecord(verified) && verified["valid"] === true).toBe(true);
  });

  test("POST create_schedule, GET schedules, and POST update_schedule_status", async () => {
    const createRes = await POST(
      makePostRequest({
        action: "create_schedule",
        actor: ADMIN_ACTOR,
        dashboardId: "exec-rev-01",
        name: "Weekly Board Pack",
        cronExpression: "0 8 * * 1",
        format: "pdf",
        recipients: ["board@alpha.example"],
      })
    );
    expect(createRes.status).toBe(201);
    const createJson = await readJsonObject(createRes);
    const created = createJson["data"];
    const scheduleId = isRecord(created) && typeof created["id"] === "string" ? created["id"] : "";
    expect(scheduleId.startsWith("sched-")).toBe(true);

    const listRes = await GET(
      new Request(`${ROUTE_URL}?view=schedules`, {
        headers: {
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "exec-1",
          "x-actor-roles": "executive_viewer",
        },
      })
    );
    expect(listRes.status).toBe(200);
    const listJson = await readJsonObject(listRes);
    const schedules = listJson["data"];
    expect(Array.isArray(schedules)).toBe(true);
    if (Array.isArray(schedules)) {
      expect(schedules).toHaveLength(1);
    }

    const pauseRes = await POST(
      makePostRequest({
        action: "update_schedule_status",
        actor: ADMIN_ACTOR,
        scheduleId,
        status: "paused",
      })
    );
    expect(pauseRes.status).toBe(200);
    const pauseJson = await readJsonObject(pauseRes);
    const paused = pauseJson["data"];
    expect(isRecord(paused) && paused["status"] === "paused").toBe(true);
  });

  test("POST render_dashboard falls back to cached snapshot when engine is degraded", async () => {
    const cacheRes = await POST(
      makePostRequest({
        action: "cache_snapshot",
        actor: ADMIN_ACTOR,
        dashboardId: "exec-rev-01",
        kpis: [{ key: "arr", label: "ARR", value: 9500000, unit: "USD" }],
      })
    );
    expect(cacheRes.status).toBe(201);

    const degradeRes = await POST(
      makePostRequest({
        action: "set_engine_health",
        status: "degraded",
      })
    );
    expect(degradeRes.status).toBe(200);

    const renderRes = await POST(
      makePostRequest({
        action: "render_dashboard",
        actor: VIEWER_ACTOR,
        dashboardId: "exec-rev-01",
        simulatedRenderMs: 55,
      })
    );
    expect(renderRes.status).toBe(200);
    const renderJson = await readJsonObject(renderRes);
    const rendered = renderJson["data"];
    expect(isRecord(rendered)).toBe(true);
    if (isRecord(rendered)) {
      expect(rendered["mode"]).toBe("cached_snapshot_fallback");
      expect(rendered["degraded"]).toBe(true);
    }
  });

  test("POST enforces ReBAC 403 and rejects invalid actions with 400", async () => {
    const forbiddenRes = await POST(
      makePostRequest({
        action: "create_schedule",
        actor: VIEWER_ACTOR,
        dashboardId: "exec-rev-01",
        name: "Unauthorized",
        cronExpression: "0 8 * * 1",
        format: "csv",
        recipients: ["viewer@alpha.example"],
      })
    );
    expect(forbiddenRes.status).toBe(403);

    const badActionRes = await POST(makePostRequest({ action: "unknown_action" }));
    expect(badActionRes.status).toBe(400);
  });

  test("GET sla and events views return tracked metrics and emitted CloudEvents", async () => {
    await POST(
      makePostRequest({
        action: "render_dashboard",
        actor: VIEWER_ACTOR,
        dashboardId: "exec-rev-01",
        simulatedRenderMs: 85,
      })
    );

    const slaRes = await GET(new Request(`${ROUTE_URL}?view=sla`));
    expect(slaRes.status).toBe(200);
    const slaJson = await readJsonObject(slaRes);
    const sla = slaJson["data"];
    expect(isRecord(sla) && sla["sampleCount"] === 1 && sla["withinSla"] === true).toBe(true);

    const eventsRes = await GET(
      new Request(`${ROUTE_URL}?view=events`, {
        headers: { "x-tenant-id": "tenant-alpha" },
      })
    );
    expect(eventsRes.status).toBe(200);
    const eventsJson = await readJsonObject(eventsRes);
    const events = eventsJson["data"];
    expect(Array.isArray(events)).toBe(true);
    if (Array.isArray(events)) {
      expect(events).toHaveLength(2);
    }
  });
});
