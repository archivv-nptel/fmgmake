import { expect } from "@playwright/test";
import { test } from "./lib/fixtures";

test("an owner manages the isolated graph, reloads, and cannot read or write through a foreign workspace", async ({
  page,
  users,
}) => {
  const owner = await users.create({ organizationName: "Decision owner" });
  const other = await users.create({ organizationName: "Separate tenant" });
  if (!owner.workspaceId || !other.workspaceId) throw new Error("Missing tenant fixtures");
  await owner.login();
  await page.goto(`/workspaces/${owner.workspaceId}/surveys`);
  await page.getByRole("link", { name: "ReBAC", exact: true }).click();
  await expect(page).toHaveURL(new RegExp("/" + owner.workspaceId + "/fmgmake/f01$"));
  const input = page.getByLabel("User ID", { exact: true });
  const status = page.locator('section[aria-labelledby="rebac-title"]').getByRole("status");
  const check = page.getByRole("button", { name: "Test", exact: true });
  const api = "/api/v3/rebac-executions";
  await expect(status).toHaveText("No results");
  await input.fill(other.id);
  await input.press("Enter");
  await expect(status).toContainText("read · No", { timeout: 15000 });
  const stream = page.waitForResponse((r) => r.url().endsWith(api) && r.request().method() === "POST");
  const receipt = page.waitForResponse((r) => r.url().includes(api + "?id="));
  await page.getByRole("button", { name: "Add", exact: true }).click();
  expect((await stream).headers()["content-type"]).toContain("text/event-stream");
  const checkpoint = await receipt;
  expect(checkpoint.status()).toBe(200);
  await expect(status).toContainText("Completed · 1");
  const receiptData = await checkpoint.json();
  expect(receiptData.data.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
  const grant = (await stream).request().postDataJSON();
  await page.reload();
  await input.fill(other.id);
  await check.click();
  await expect(status).toContainText("read · Yes", { timeout: 15000 });
  const headers = { "x-workspace-id": other.workspaceId };
  const read = await page.request.get(checkpoint.url(), { headers });
  expect(read.status()).toBe(403);
  expect(await read.text()).not.toContain(receiptData.data.auditChecksum);
  const denied = await page.request.post(api, {
    headers: { ...headers, origin: new URL(page.url()).origin, "idempotency-key": "alternate-workspace" },
    data: grant,
  });
  expect(denied.status()).toBe(403);
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(status).toContainText("Completed · 1");
  await check.click();
  await expect(status).toContainText("read · No");
});
