import { describe, expect, test } from "vitest";
import {
  R22_F09_CLOUD_EVENT_TYPE,
  R22_F09_FEATURE_ID,
  R22_F09_STORAGE_MODEL,
  createAuthzedRebacService,
  defaultRebacService,
} from "../../../../../../../auth/rebac/index";
import { handleDelete, handleGet, handlePost } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/r22-authzed-rebac-tenant-isolation";

function buildHeaders(tenantId: string, actorId = "actor-1", roles = "rebac_admin"): HeadersInit {
  return {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
  };
}

describe("R22-F09 HTTP route & handlers", () => {
  test("returns 401 when required SES-1 auth headers are missing", async () => {
    const service = createAuthzedRebacService();
    const getRes = await handleGet(new Request(BASE_URL), service);
    const postRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "test",
        }),
      }),
      service
    );
    const deleteRes = await handleDelete(
      new Request(`${BASE_URL}?tupleId=tup_123`, { method: "DELETE" }),
      service
    );

    expect(getRes.status).toBe(401);
    expect(postRes.status).toBe(401);
    expect(deleteRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across GET, POST, and DELETE", async () => {
    const service = createAuthzedRebacService();

    const createRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha", "actor-alpha"),
        body: JSON.stringify({
          action: "write_tuple",
          objectType: "document",
          objectId: "doc-1",
          relation: "viewer",
          subjectType: "user",
          subjectId: "alice",
        }),
      }),
      service
    );
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      readonly tuple: { readonly tupleId: string };
    };

    const idorGet = await handleGet(
      new Request(`${BASE_URL}?tenantId=tenant-alpha`, {
        headers: buildHeaders("tenant-beta", "actor-beta"),
      }),
      service
    );
    const idorPost = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-beta", "actor-beta"),
        body: JSON.stringify({
          action: "check_permission",
          tenantId: "tenant-alpha",
          objectType: "document",
          objectId: "doc-1",
          permission: "viewer",
          subjectType: "user",
          subjectId: "alice",
        }),
      }),
      service
    );
    const idorDelete = await handleDelete(
      new Request(`${BASE_URL}?tupleId=${createdBody.tuple.tupleId}`, {
        method: "DELETE",
        headers: buildHeaders("tenant-beta", "actor-beta"),
      }),
      service
    );

    expect(idorGet.status).toBe(403);
    expect(idorPost.status).toBe(403);
    expect(idorDelete.status).toBe(403);
    expect(service.getAllIncidents()).toHaveLength(3);
  });

  test("returns 400 on invalid POST payloads or missing DELETE tupleId", async () => {
    const service = createAuthzedRebacService();

    const invalidJson = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha"),
        body: "{bad-json",
      }),
      service
    );
    const invalidAction = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "unknown_action",
        }),
      }),
      service
    );
    const missingTupleId = await handleDelete(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: buildHeaders("tenant-alpha"),
      }),
      service
    );

    expect(invalidJson.status).toBe(400);
    expect(invalidAction.status).toBe(400);
    expect(missingTupleId.status).toBe(400);
  });

  test("executes write_tuple, check_permission, GET telemetry, and DELETE lifecycle", async () => {
    const service = createAuthzedRebacService();

    const writeRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha", "actor-alpha"),
        body: JSON.stringify({
          action: "write_tuple",
          objectType: "repo",
          objectId: "fmgmake",
          relation: "editor",
          subjectType: "user",
          subjectId: "dev-1",
        }),
      }),
      service
    );
    expect(writeRes.status).toBe(201);
    const written = (await writeRes.json()) as {
      readonly tuple: { readonly tupleId: string; readonly zanzibarString: string };
      readonly zedToken: string;
    };
    expect(written.tuple.zanzibarString).toBe("repo:fmgmake#editor@user:dev-1");

    const checkRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha", "actor-alpha"),
        body: JSON.stringify({
          action: "check_permission",
          objectType: "repo",
          objectId: "fmgmake",
          permission: "viewer",
          subjectType: "user",
          subjectId: "dev-1",
          consistencyZedToken: written.zedToken,
        }),
      }),
      service
    );
    expect(checkRes.status).toBe(200);
    const checkBody = (await checkRes.json()) as { readonly allowed: boolean };
    expect(checkBody.allowed).toBe(true);

    const telemetryRes = await handleGet(
      new Request(BASE_URL, {
        headers: buildHeaders("tenant-alpha", "actor-alpha"),
      }),
      service
    );
    expect(telemetryRes.status).toBe(200);
    const telemetry = (await telemetryRes.json()) as {
      readonly featureId: string;
      readonly storageModel: string;
      readonly cloudEventType: string;
      readonly tuples: readonly unknown[];
    };
    expect(telemetry.featureId).toBe(R22_F09_FEATURE_ID);
    expect(telemetry.storageModel).toBe(R22_F09_STORAGE_MODEL);
    expect(telemetry.cloudEventType).toBe(R22_F09_CLOUD_EVENT_TYPE);
    expect(telemetry.tuples).toHaveLength(1);

    const deleteRes = await handleDelete(
      new Request(`${BASE_URL}?tupleId=${written.tuple.tupleId}`, {
        method: "DELETE",
        headers: buildHeaders("tenant-alpha", "actor-alpha"),
      }),
      service
    );
    expect(deleteRes.status).toBe(200);
  });

  test("enforces SES-2 degraded fail-closed drill for mutations while preserving verified read cache hits", async () => {
    const service = createAuthzedRebacService();
    const headers = buildHeaders("tenant-alpha", "actor-alpha");

    await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "write_tuple",
          objectType: "vault",
          objectId: "v-1",
          relation: "owner",
          subjectType: "user",
          subjectId: "ops-1",
        }),
      }),
      service
    );

    await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "check_permission",
          objectType: "vault",
          objectId: "v-1",
          permission: "read",
          subjectType: "user",
          subjectId: "ops-1",
        }),
      }),
      service
    );

    const enableDegraded = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "spicedb-failover-drill",
        }),
      }),
      service
    );
    expect(enableDegraded.status).toBe(200);

    const readHitRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "check_permission",
          objectType: "vault",
          objectId: "v-1",
          permission: "read",
          subjectType: "user",
          subjectId: "ops-1",
        }),
      }),
      service
    );
    const readHit = (await readHitRes.json()) as {
      readonly allowed: boolean;
      readonly cacheHit: boolean;
      readonly degradedMode: boolean;
    };
    expect(readHit.allowed).toBe(true);
    expect(readHit.cacheHit).toBe(true);
    expect(readHit.degradedMode).toBe(true);

    const mutateCheckRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "check_permission",
          objectType: "vault",
          objectId: "v-1",
          permission: "delete",
          subjectType: "user",
          subjectId: "ops-1",
        }),
      }),
      service
    );
    const mutateCheck = (await mutateCheckRes.json()) as {
      readonly allowed: boolean;
      readonly degradedMode: boolean;
      readonly incidentId?: string;
    };
    expect(mutateCheck.allowed).toBe(false);
    expect(mutateCheck.degradedMode).toBe(true);
    expect(mutateCheck.incidentId).toBeDefined();

    const blockedWrite = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "write_tuple",
          objectType: "vault",
          objectId: "v-2",
          relation: "viewer",
          subjectType: "user",
          subjectId: "ops-2",
        }),
      }),
      service
    );
    expect(blockedWrite.status).toBe(503);
  });

  test("route.ts GET, POST, and DELETE exports delegate cleanly", async () => {
    defaultRebacService.reset();
    const headers = buildHeaders("tenant-route", "actor-route");

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "write_tuple",
          objectType: "doc",
          objectId: "d-1",
          relation: "viewer",
          subjectType: "user",
          subjectId: "u-1",
        }),
      })
    );
    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as {
      readonly tuple: { readonly tupleId: string };
    };

    const getRes = await GET(new Request(BASE_URL, { headers }));
    expect(getRes.status).toBe(200);

    const deleteRes = await DELETE(
      new Request(`${BASE_URL}?tupleId=${created.tuple.tupleId}`, {
        method: "DELETE",
        headers,
      })
    );
    expect(deleteRes.status).toBe(200);
    defaultRebacService.reset();
  });
});
