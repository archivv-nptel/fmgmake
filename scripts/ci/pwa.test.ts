import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";

const origin = "https://workspace.example";
const script = readFileSync("apps/web/public/fmgmake-sw.js", "utf8");
const manifest = "/fmgmake-manifest.webmanifest";

const worker = () => {
  const listeners = new Map<string, (event: object) => void>();
  const cache = { add: vi.fn(), put: vi.fn(), match: vi.fn() };
  const caches = {
    open: vi.fn(async () => cache),
    keys: async () => ["fmgmake-shell-v1", "fmgmake-shell-v2", "another-app"],
    delete: vi.fn(),
  };
  const fetch = vi.fn(async () => new Response("asset"));
  runInNewContext(script, {
    self: {
      location: { origin },
      clients: { claim: vi.fn() },
      skipWaiting: vi.fn(),
      addEventListener: (name: string, handler: (event: object) => void) => listeners.set(name, handler),
    },
    caches,
    fetch,
    URL,
    Response,
  });
  const dispatch = (event: string, request?: object) => {
    let pending: Promise<Response> | undefined;
    const collect = (value: Promise<Response>) => {
      pending = value;
    };
    const handler = listeners.get(event);
    if (!handler) throw new Error("Missing worker handler " + event);
    handler({ request, waitUntil: collect, respondWith: collect });
    return pending;
  };
  return { caches, cache, fetch, dispatch };
};

test("installs the real manifest and removes only stale FmgMake shell caches", async () => {
  const { caches, cache, dispatch } = worker();
  expect(JSON.parse(readFileSync("apps/web/public" + manifest, "utf8"))).toMatchObject({
    start_url: "/",
    display: "standalone",
  });
  await dispatch("install");
  expect(cache.add.mock.calls).toEqual([[manifest]]);
  await dispatch("activate");
  expect(caches.delete.mock.calls).toEqual([["fmgmake-shell-v1"]]);
});

test("does not replay a workspace, intercept another origin or claim that an offline read was queued", async () => {
  const { caches, fetch, dispatch } = worker();
  const request = { method: "GET", url: origin + "/workspaces/team-a", mode: "navigate" };
  fetch.mockResolvedValueOnce(new Response("signed-in workspace"));
  expect(await (await dispatch("fetch", request))?.text()).toBe("signed-in workspace");
  fetch.mockRejectedValue(new Error("offline"));
  expect((await dispatch("fetch", request))?.status).toBe(503);
  const api = await dispatch("fetch", { ...request, url: origin + "/api/v3/contacts" });
  expect(api?.status).toBe(503);
  expect(await api?.json()).toEqual({ offline: true, queued: false });
  expect(dispatch("fetch", { ...request, url: "https://other.example/" })).toBeUndefined();
  expect(dispatch("fetch", { ...request, method: "POST" })).toBeUndefined();
  expect(caches.open).not.toHaveBeenCalled();
});

test("reuses static files offline and respects no-store responses", async () => {
  const { dispatch, fetch, cache } = worker();
  const request = { method: "GET", url: origin + "/_next/static/client.js" };
  fetch.mockResolvedValueOnce(new Response("private", { headers: { "Cache-Control": "no-store" } }));
  await dispatch("fetch", request);
  expect(cache.put).not.toHaveBeenCalled();
  await dispatch("fetch", request);
  expect(cache.put).toHaveBeenCalledOnce();
  cache.match.mockResolvedValueOnce(cache.put.mock.calls[0][1]);
  expect(await (await dispatch("fetch", request))?.text()).toBe("asset");
  expect(fetch).toHaveBeenCalledTimes(2);
});
