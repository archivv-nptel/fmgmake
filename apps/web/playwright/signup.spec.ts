import AxeBuilder from "@axe-core/playwright";
import { type Page, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { prisma } from "@formbricks/database";
import { test as base } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { mockUsers } from "./utils/mock";

const { name, password } = mockUsers.signup[0];

// A self-hosted community instance only admits invited users after bootstrap.
// Get a real signed invitation from the API, then exercise signup as the anonymous recipient.
const test = base.extend<{ signup: { email: string; path: string; verifyAccount: () => Promise<void> } }>({
  signup: async ({ users, page, baseURL }, use) => {
    const email = `signup-${randomUUID()}@corporate-example.com`;
    let path = "/auth/signup";
    let invite: { id: string; organizationId: string } | undefined;
    if (!process.env.ENTERPRISE_LICENSE_KEY) {
      const owner = await users.create({ skipSurveySeed: true });
      await owner.login();
      invite = await prisma.invite.create({
        data: {
          organizationId: owner.organizationId,
          creatorId: owner.id,
          email,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
        select: { id: true, organizationId: true },
      });
      if (!baseURL) throw new Error("The signup fixture requires a configured baseURL");
      const link = await page.request.post(`/api/internal/invites/${invite.id}/share-links`, {
        headers: { origin: new URL(baseURL).origin, "content-type": "application/json" },
      });
      expect(link.status()).toBe(201);
      const { data } = await link.json();
      expect(data.inviteToken).toBeTruthy();
      await page.context().clearCookies();
      expect((await page.request.get(path)).status()).toBe(404);
      path += `?inviteToken=${data.inviteToken}`;
    }

    await use({
      email,
      path,
      verifyAccount: async () => {
        // Provisioning runs in Next.js after() and finishes after the success page can render.
        if (invite) {
          const { id } = invite;
          await expect.poll(() => prisma.invite.count({ where: { id } }), { timeout: 15000 }).toBe(0);
        }
        const user = await prisma.user.findUniqueOrThrow({
          where: { email },
          include: { memberships: true },
        });
        expect(user.email).toBe(email);
        if (invite) {
          expect(user.memberships).toEqual([
            expect.objectContaining({
              organizationId: invite.organizationId,
              accepted: true,
              role: "member",
            }),
          ]);
        }
      },
    });
  },
});

// "Continue with Email" is server-rendered, so a click that lands before hydration does nothing and the
// form never opens. Click again until the name field shows; once it does, the button is the disabled
// submit, so it is never clicked a second time.
const openEmailSignup = (page: Page) =>
  clickUntilVisible(page.getByText("Continue with Email"), page.getByTestId("signup-name"));

test.describe("Email Signup Flow Test", async () => {
  test.describe.configure({ mode: "serial" });
  test.beforeEach(async ({ page, signup }) => {
    await page.goto(signup.path);
    await openEmailSignup(page);
  });

  test("Valid User", async ({ page, signup }) => {
    await page.fill('input[name="name"]', name);
    await page.getByPlaceholder("Full Name").press("Tab");
    await page.fill('input[name="email"]', signup.email.replace("signup", "SignUp"));
    await page.getByPlaceholder("work@email.com").press("Tab");
    await page.fill('input[name="password"]', password);
    await page.press('input[name="password"]', "Enter");
    await page.waitForURL(/\/auth\/signup-without-verification-success.*/);
    await expect(page).toHaveURL(/\/auth\/signup-without-verification-success.*/);
    await expect(page).not.toHaveURL(/token=undefined/);
    const normalizedEmailPattern = new RegExp(signup.email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    await expect(page.getByText(normalizedEmailPattern)).toBeVisible();
    await signup.verifyAccount();
  });

  test("No Name", async ({ page, signup }) => {
    await page.fill('input[name="name"]', "");
    await page.getByPlaceholder("Full Name").press("Tab");
    await page.fill('input[name="email"]', signup.email);
    await page.getByPlaceholder("work@email.com").press("Tab");
    await page.fill('input[name="password"]', password);
    await page.press('input[name="password"]', "Enter");
    const button = page.getByText("Continue with Email");
    await expect(button).toBeDisabled();
  });

  test("Invalid Email", async ({ page }) => {
    await page.fill('input[name="name"]', name);
    await page.getByPlaceholder("Full Name").press("Tab");
    await page.fill('input[name="email"]', "invalid");
    await page.getByPlaceholder("work@email.com").press("Tab");
    await page.fill('input[name="password"]', password);
    await page.press('input[name="password"]', "Enter");
    const button = page.getByText("Continue with Email");
    await expect(button).toBeDisabled();
  });

  test("Invalid Password", async ({ page, signup }) => {
    await page.fill('input[name="name"]', name);
    await page.getByPlaceholder("Full Name").press("Tab");
    await page.fill('input[name="email"]', signup.email);
    await page.getByPlaceholder("work@email.com").press("Tab");
    await page.fill('input[name="password"]', "invalid");
    await page.press('input[name="password"]', "Enter");
    const button = page.getByText("Continue with Email");
    await expect(button).toBeDisabled();
  });
});

// ENG-2428. The signed-out screens used to be covered by NoMobileOverlay below 640px, so
// nothing here could run at a phone width. These two guard what removing it bought: the
// layout reflows to 320px (WCAG 1.4.10), and the form is operable and free of AA violations.
const MOBILE = { width: 375, height: 812 };

// The same WCAG AA set survey-accessibility.spec.ts gates on.
const WCAG_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

const horizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("Signed-out screens on a phone", () => {
  test("reflow to 320px without horizontal scrolling", async ({ page, signup }) => {
    // Two widths, each with a reason: 320 is the WCAG 1.4.10 floor, and 430 is the repo's
    // own `xs` breakpoint — the only place the auth surface changes behaviour between them.
    for (const width of [320, 430]) {
      await page.setViewportSize({ width, height: 812 });

      for (const path of ["/auth/login", "/auth/forgot-password", signup.path]) {
        await page.goto(path);
        await page.waitForLoadState("load");
        expect(await horizontalOverflow(page), `${path.split("?")[0]} at ${width}px`).toBe(0);
      }

      // The email step is what actually fills the card — six SSO buttons, two fields and a
      // captcha only exist once it is expanded.
      await page.goto("/auth/login");
      await page.getByRole("button", { name: "Log in with Email" }).dispatchEvent("click");
      await expect(page.getByPlaceholder("work@email.com")).toBeVisible();
      expect(await horizontalOverflow(page), `expanded login at ${width}px`).toBe(0);
    }
  });

  test("the signup form is labelled and operable at 375px", async ({ page, signup }) => {
    await page.setViewportSize(MOBILE);
    await page.goto(signup.path);
    await openEmailSignup(page);

    await page.getByTestId("signup-name").fill(name);
    await page.getByTestId("signup-email").fill(signup.email);
    await page.getByTestId("signup-password").fill(password);

    // axe's `label` rule (wcag2a) is what holds the labels to account — it fails on any
    // input without an accessible name, without pinning the copy to a string in this spec.

    const results = await new AxeBuilder({ page }).withTags(WCAG_AA_TAGS).analyze();
    const summary = results.violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ");
    expect(results.violations, `axe AA violations: ${summary}`).toEqual([]);

    await page.getByTestId("signup-submit").click();
    await page.waitForURL(/\/auth\/signup-without-verification-success.*/);
    await signup.verifyAccount();
  });
});
