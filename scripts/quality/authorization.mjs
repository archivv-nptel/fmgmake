import yaml from "js-yaml";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

async function probe(origin, method, path, fixture) {
  const url = new URL(path.replace(/\{[^}]+\}/g, fixture), origin);
  url.searchParams.set("tenantId", fixture);
  const result = await fetch(url, {
    method: method.toUpperCase(),
    headers: {
      origin,
      "x-tenant-id": fixture,
      "x-organization-id": fixture,
      "x-user-id": fixture,
      "content-type": "application/json",
    },
    body: ["post", "put", "patch"].includes(method)
      ? JSON.stringify({ tenantId: fixture, actorId: fixture })
      : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  if (result.status !== 401)
    throw new Error(
      method + " " + path + " accepted forged identity or did not authenticate first: " + result.status
    );
  await result.body?.cancel();
}
export async function checkIdentityBoundary(api, origin) {
  const fixture = "cm00000000000000000000000";
  let checked = 0;
  for (const [path, methods] of Object.entries(api.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      if (
        !operation.responses ||
        !(operation.security ?? api.security)?.length ||
        operation.tags?.includes("V3 Feedback Records")
      )
        continue;
      if (!path.startsWith("/api/v3/") || !operation.responses["401"])
        throw new Error("Missing authentication contract for " + path);
      await probe(origin, method, path, fixture);
      checked++;
    }
  }
  if (!checked) throw new Error("No protected operations checked");
  return checked;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const api = yaml.load(readFileSync("docs/api-v3-reference/openapi.yml", "utf8"));
  const checked = await checkIdentityBoundary(api, "http://localhost:3000");
  if (checked < 86) throw new Error("Protected operation count fell below the reviewed baseline");
  console.log(checked + " protected operations rejected forged identity");
}
