import { beforeEach, describe, expect, test } from "vitest";
import { defaultGeoReplicationService } from "../../../../../../../infra/multi-region/index";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://api.meridian.local/api/v2/fmgmake/active-active-multi-region-geo-replication";

function makeHeaders(
  tenantId: string,
  actorId = "actor-ops-1",
  roles = "platform_admin,geo_operator"
): HeadersInit {
  return {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
  };
}

describe("R22-F36 active-active-multi-region-geo-replication route", () => {
  beforeEach(() => {
    defaultGeoReplicationService.reset();
  });

  test("returns 401 when required actor auth headers are missing", async () => {
    const getRes = GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "a1" },
        body: JSON.stringify({ action: "set_degraded_mode", enabled: true }),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("blocks cross-tenant IDOR with 403 across GET, POST, and DELETE", async () => {
    const getRes = GET(
      new Request(`${BASE_URL}?tenantId=tenant-victim`, {
        method: "GET",
        headers: makeHeaders("tenant-attacker"),
      })
    );
    expect(getRes.status).toBe(403);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-attacker"),
        body: JSON.stringify({
          action: "register_shard",
          tenantId: "tenant-victim",
          region: "us-east-1",
          role: "primary",
        }),
      })
    );
    expect(postRes.status).toBe(403);

    const delRes = DELETE(
      new Request(`${BASE_URL}?region=us-east-1&tenantId=tenant-victim`, {
        method: "DELETE",
        headers: makeHeaders("tenant-attacker"),
      })
    );
    expect(delRes.status).toBe(403);
  });

  test("returns 400 on invalid POST payloads and missing or invalid DELETE region", async () => {
    const badPost = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-val"),
        body: JSON.stringify({ action: "unknown_action" }),
      })
    );
    expect(badPost.status).toBe(400);

    const badDelete = DELETE(
      new Request(`${BASE_URL}?region=mars-west-9`, {
        method: "DELETE",
        headers: makeHeaders("tenant-val"),
      })
    );
    expect(badDelete.status).toBe(400);
  });

  test("enforces EU residency pinning and executes regional failover promotion", async () => {
    const euRegister = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-eu-api"),
        body: JSON.stringify({
          action: "register_shard",
          region: "eu-central-1",
          role: "primary",
          residencyPolicy: "eu-only",
        }),
      })
    );
    expect(euRegister.status).toBe(201);

    const residencyViolation = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-eu-api"),
        body: JSON.stringify({
          action: "register_shard",
          region: "us-east-1",
          role: "active-replica",
        }),
      })
    );
    expect(residencyViolation.status).toBe(422);

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-global-api"),
        body: JSON.stringify({
          action: "register_shard",
          region: "us-east-1",
          role: "primary",
        }),
      })
    );
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-global-api"),
        body: JSON.stringify({
          action: "register_shard",
          region: "ap-northeast-1",
          role: "active-replica",
        }),
      })
    );

    const failoverRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-global-api"),
        body: JSON.stringify({
          action: "trigger_failover",
          targetRegion: "ap-northeast-1",
          reason: "regional_drill",
          observedRtoMs: 1100,
        }),
      })
    );
    expect(failoverRes.status).toBe(200);
    const failoverBody = (await failoverRes.json()) as {
      newPrimary: string;
      rtoCompliant: boolean;
    };
    expect(failoverBody.newPrimary).toBe("ap-northeast-1");
    expect(failoverBody.rtoCompliant).toBe(true);
  });

  test("executes SES-2 degraded fallback drill and queues cross-region replications", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-drill"),
        body: JSON.stringify({
          action: "register_shard",
          region: "us-east-1",
          role: "primary",
        }),
      })
    );
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-drill"),
        body: JSON.stringify({
          action: "register_shard",
          region: "ap-south-1",
          role: "active-replica",
        }),
      })
    );

    const degradedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-drill"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "wan_partition_drill",
        }),
      })
    );
    expect(degradedRes.status).toBe(200);

    const writeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-drill"),
        body: JSON.stringify({
          action: "replicate_event",
          entityKey: "session:88",
          payload: { active: true },
          sourceRegion: "us-east-1",
          hlc: {
            physicalTimeMs: 1_765_000_010_000,
            logicalCounter: 1,
            regionId: "us-east-1",
          },
        }),
      })
    );
    expect(writeRes.status).toBe(200);
    const writeBody = (await writeRes.json()) as {
      queued: boolean;
      pinnedWriteRegion: string;
    };
    expect(writeBody.queued).toBe(true);
    expect(writeBody.pinnedWriteRegion).toBe("us-east-1");

    const snapshotRes = GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: makeHeaders("tenant-drill"),
      })
    );
    expect(snapshotRes.status).toBe(200);
    const snapshot = (await snapshotRes.json()) as {
      degradedMode: boolean;
      queuedReplicationsCount: number;
    };
    expect(snapshot.degradedMode).toBe(true);
    expect(snapshot.queuedReplicationsCount).toBe(1);
  });

  test("deregisters replica shards via DELETE and protects the active primary shard", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-del"),
        body: JSON.stringify({
          action: "register_shard",
          region: "us-east-1",
          role: "primary",
        }),
      })
    );
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-del"),
        body: JSON.stringify({
          action: "register_shard",
          region: "ap-south-1",
          role: "active-replica",
        }),
      })
    );

    const protectedRes = DELETE(
      new Request(`${BASE_URL}?region=us-east-1`, {
        method: "DELETE",
        headers: makeHeaders("tenant-del"),
      })
    );
    expect(protectedRes.status).toBe(409);

    const removedRes = DELETE(
      new Request(`${BASE_URL}?region=ap-south-1`, {
        method: "DELETE",
        headers: makeHeaders("tenant-del"),
      })
    );
    expect(removedRes.status).toBe(200);
    const removedBody = (await removedRes.json()) as {
      removedRegion: string;
      remainingRegions: string[];
    };
    expect(removedBody.removedRegion).toBe("ap-south-1");
    expect(removedBody.remainingRegions).toEqual(["us-east-1"]);
  });
});
