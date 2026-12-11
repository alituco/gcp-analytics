import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures";

// UI contract tests only. Enrollment/provider responses are mocked; these do
// not create Cognito users, verify email, or prove server-side identity binding.
const token = "A".repeat(43);
const enrollmentId = "11111111-1111-4111-8111-111111111111";
const expiresAt = () => new Date(Date.now() + 600_000).toISOString();
const enrollmentKey = "dashboard-invitation-enrollment";
const pendingKey = "dashboard-pending-invitation";
const fixturePassword = "SyntheticOnly!2026";

async function inspectNewInvite(page: Page) {
  let calls = 0;
  await page.route("**/api/access/invitations/inspect", (route) => {
    calls++;
    return route.fulfill({
      json: {
        emailHint: "new***@access-preview.example.invalid",
        existingAccount: false,
        currentAccount: null,
      },
    });
  });
  return () => calls;
}

async function enterSyntheticPassword(page: Page) {
  await page.getByLabel("Password", { exact: true }).fill(fixturePassword);
  await page
    .getByLabel("Confirm password", { exact: true })
    .fill(fixturePassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}

test("valid invitation fragment is scrubbed before the mocked enrollment flow [provider contract]", async ({
  page,
}) => {
  await inspectNewInvite(page);
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  await page.goto(`/invite#token=${token}`);
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue with Google", exact: true }),
  ).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).hash === "").toBe(true);
  expect(urls.some((url) => url.includes(token))).toBe(false);
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), pendingKey),
  ).toBe(token);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute(
    "content",
    "no-referrer",
  );
});

test("confirmed signup survives password-start failure and reloads in the original-password stage [provider contract]", async ({
  page,
}, info) => {
  const inspections = await inspectNewInvite(page);
  await page.route("**/api/access/enrollment/start", (route) =>
    route.fulfill({
      json: {
        status: "confirmation_required",
        enrollmentId,
        expiresAt: expiresAt(),
      },
    }),
  );
  await page.route("**/api/access/enrollment/confirm", (route) =>
    route.fulfill({
      json: {
        status: "password_and_mfa_required",
        enrollmentId,
        expiresAt: expiresAt(),
      },
    }),
  );
  let passwordCalls = 0;
  await page.route("**/api/access/enrollment/password", (route) => {
    passwordCalls++;
    return route.fulfill({ status: 503, json: { code: "AUTH_UNAVAILABLE" } });
  });
  await page.route("**/api/access/enrollment/state", (route) =>
    route.fulfill({
      json: {
        status: "password_and_mfa_required",
        enrollmentId,
        expiresAt: expiresAt(),
      },
    }),
  );
  await page.goto(`/invite#token=${token}`);
  await enterSyntheticPassword(page);
  await page.getByLabel("Verification code", { exact: true }).fill("123456");
  await page
    .getByRole("button", { name: "Verify and continue", exact: true })
    .click();
  await expect(
    page.getByText(
      "Your email is confirmed. Enter the password you chose to finish signing in.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.locator('main [role="alert"]').filter({ hasText: "Account setup" }),
  ).toContainText("temporarily unavailable");
  expect(passwordCalls).toBe(1);
  await page.reload();
  await expect(page.locator("#resume-password")).toBeVisible();
  await expect(page.locator("#resume-password")).toHaveValue("");
  await expect(
    page.getByLabel("Verification code", { exact: true }),
  ).toHaveCount(0);
  expect(inspections()).toBe(1);
  await page.screenshot({
    path: info.outputPath("confirmed-signup-password-retry.png"),
  });
});

test("resumed signup tries the entered password once and falls back when it is wrong [provider contract]", async ({
  page,
}) => {
  await inspectNewInvite(page);
  await page.route("**/api/access/enrollment/start", (route) =>
    route.fulfill({
      json: {
        status: "confirmation_required",
        resumed: true,
        enrollmentId,
        expiresAt: expiresAt(),
      },
    }),
  );
  await page.route("**/api/access/enrollment/confirm", (route) =>
    route.fulfill({
      json: {
        status: "password_and_mfa_required",
        enrollmentId,
        expiresAt: expiresAt(),
      },
    }),
  );
  let passwordCalls = 0;
  await page.route("**/api/access/enrollment/password", (route) => {
    passwordCalls++;
    return route.fulfill({ status: 401, json: { code: "INVALID_AUTH" } });
  });
  await page.goto(`/invite#token=${token}`);
  await enterSyntheticPassword(page);
  await page.getByLabel("Verification code", { exact: true }).fill("123456");
  await page
    .getByRole("button", { name: "Verify and continue", exact: true })
    .click();
  await expect(page.locator("#resume-password")).toBeVisible();
  await expect(page.locator("#resume-password")).toHaveValue("");
  expect(passwordCalls).toBe(1);
  await expect(page.locator('main [role="alert"]')).toContainText(
    "That password was not accepted. Enter the password you originally chose.",
  );
  expect(new URL(page.url()).pathname).toBe("/invite");
  expect(
    (await page.context().cookies()).some(
      (cookie) => cookie.name === "gcp_access_preview",
    ),
  ).toBe(false);
});

test("completed authoritative state clears pending state before inspection and opens analytics [provider contract]", async ({
  page,
}) => {
  await login(page, "viewer", "Preview Valley Restaurants");
  await page.evaluate(
    ({ pendingKey, enrollmentKey, token, enrollmentId, expiresAt }) => {
      sessionStorage.setItem(pendingKey, token);
      sessionStorage.setItem(
        enrollmentKey,
        JSON.stringify({
          token,
          linking: false,
          enrollmentId,
          expiresAt,
          phase: "password",
        }),
      );
    },
    { pendingKey, enrollmentKey, token, enrollmentId, expiresAt: expiresAt() },
  );
  let inspections = 0;
  await page.route("**/api/access/invitations/inspect", (route) => {
    inspections++;
    return route.fulfill({
      status: 410,
      json: { code: "INVALID_TRANSACTION" },
    });
  });
  await page.route("**/api/access/enrollment/state", (route) =>
    route.fulfill({
      json: { status: "completed", enrollmentId, expiresAt: expiresAt() },
    }),
  );
  await page.goto(`/invite#token=${token}`);
  await expect(
    page.getByRole("heading", {
      name: "Everything you measure, in one place.",
      exact: true,
    }),
  ).toBeVisible();
  expect(inspections).toBe(0);
  await expect
    .poll(() =>
      page.evaluate(
        ({ pendingKey, enrollmentKey }) => ({
          pending: sessionStorage.getItem(pendingKey),
          enrollment: sessionStorage.getItem(enrollmentKey),
          context: sessionStorage.getItem("dashboard-access-context-v2"),
        }),
        { pendingKey, enrollmentKey },
      ),
    )
    .toEqual({ pending: null, enrollment: null, context: "account" });
});

test("existing Google reservation asks for administrator help and clears local state on return to sign in [provider contract]", async ({
  page,
}, info) => {
  const inspections = await inspectNewInvite(page);
  let starts = 0;
  await page.route("**/api/access/enrollment/start", (route) => {
    starts++;
    return route.fulfill({
      status: 409,
      json: { code: "ENROLLMENT_CONFLICT" },
    });
  });
  await page.addInitScript(
    ({ token, enrollmentKey, pendingKey, enrollmentId }) => {
      if (window.location.pathname !== "/invite") return;
      sessionStorage.setItem(pendingKey, token);
      sessionStorage.setItem(
        enrollmentKey,
        JSON.stringify({ token, linking: false, enrollmentId }),
      );
    },
    { token, enrollmentKey, pendingKey, enrollmentId },
  );
  await page.route("**/api/access/enrollment/state", (route) =>
    route.fulfill({
      json: {
        status: "redirect_required",
        enrollmentId,
        expiresAt: expiresAt(),
      },
    }),
  );
  await page.goto("/invite");
  await expect(
    page.getByText(
      "This earlier account setup needs an administrator’s help. Please contact the person who invited you.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Go to sign in", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Continue with Google", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(
    page.getByLabel("Verification code", { exact: true }),
  ).toHaveCount(0);
  expect(inspections()).toBe(0);
  expect(starts).toBe(0);
  await page.screenshot({
    path: info.outputPath("existing-google-administrator-help.png"),
  });
  await page
    .getByRole("button", { name: "Return to sign in", exact: true })
    .click();
  await expect(page).toHaveURL(/\/$/);
  expect(
    await page.evaluate(
      ({ pendingKey, enrollmentKey }) => ({
        pending: sessionStorage.getItem(pendingKey),
        enrollment: sessionStorage.getItem(enrollmentKey),
      }),
      { pendingKey, enrollmentKey },
    ),
  ).toEqual({ pending: null, enrollment: null });
});
