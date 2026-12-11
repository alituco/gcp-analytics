import { test, expect, type Page, type Route } from "@playwright/test";

// UI contracts only: all APIs/providers are mocked, never real identity proof.
const token = "A".repeat(43);
const nextToken = "B".repeat(43);
const password = "SyntheticOnly!2026";
const enrollmentId = "11111111-1111-4111-8111-111111111111";
const enrollmentKey = "dashboard-invitation-enrollment";
const expiry = () => new Date(Date.now() + 600_000).toISOString();
const mfaPrompt =
  "Enter the newest sign-in code. This is separate from the email confirmation code.";
const challenge = () => ({
  status: "challenge",
  challenge: "EMAIL_OTP",
  transactionId: "synthetic-challenge",
  expiresAt: expiry(),
});

test.beforeEach(async ({ page, baseURL }) => {
  if (
    !baseURL ||
    !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname)
  )
    throw new Error("Loopback preview required");
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL).origin)
      return route.abort("blockedbyclient");
    if (url.pathname === "/api/auth/me")
      return route.fulfill({ status: 401, json: {} });
    if (url.pathname === "/api/access/invitations/inspect")
      return route.fulfill({
        json: {
          emailHint: "new***@access-preview.example.invalid",
          existingAccount: false,
          currentAccount: null,
        },
      });
    if (url.pathname.startsWith("/api/"))
      return route.fulfill({ status: 503, json: {} });
    return route.continue();
  });
});

async function enterPassword(page: Page) {
  await page.goto(`/invite#token=${token}`);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}
async function confirm(page: Page) {
  await page.getByLabel("Verification code", { exact: true }).fill("123456");
  await page
    .getByRole("button", { name: "Verify and continue", exact: true })
    .click();
}
async function noStoredPassword(page: Page) {
  expect(
    await page.evaluate(
      (password) =>
        [sessionStorage, localStorage].some((storage) =>
          Object.keys(storage).some((key) =>
            (storage.getItem(key) ?? "").includes(password),
          ),
        ),
      password,
    ),
  ).toBe(false);
}

for (const resumed of [false, true]) {
  test(`${resumed ? "resumed" : "fresh"} signup uses the entered password after confirmation without showing another password form`, async ({
    page,
  }) => {
    const expiresAt = expiry();
    await page.route("**/api/access/enrollment/start", (route) =>
      route.fulfill({
        json: {
          status: "confirmation_required",
          resumed,
          enrollmentId,
          expiresAt,
        },
      }),
    );
    await page.route("**/api/access/enrollment/confirm", (route) =>
      route.fulfill({
        json: { status: "password_and_mfa_required", enrollmentId },
      }),
    );
    let loginRoute: Route | undefined;
    let calls = 0;
    await page.route("**/api/access/enrollment/password", (route) => {
      calls++;
      loginRoute = route;
    });
    await enterPassword(page);
    await expect(
      page.getByLabel("Verification code", { exact: true }),
    ).toBeVisible();
    await noStoredPassword(page);
    await confirm(page);
    await expect(page.getByRole("status")).toHaveText("Continuing sign-in…");
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    await expect.poll(() => Boolean(loginRoute)).toBe(true);
    expect(loginRoute!.request().postDataJSON()).toEqual({
      enrollmentId,
      password,
      rememberMe: false,
    });
    await noStoredPassword(page);
    await loginRoute!.fulfill({ json: challenge() });
    await expect(page.getByText(mfaPrompt, { exact: true })).toBeVisible();
    await expect(page.locator("#resume-password")).toHaveCount(0);
    expect(calls).toBe(1);
    expect(
      await page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key)!).expiresAt,
        enrollmentKey,
      ),
    ).toBe(expiresAt);
    await noStoredPassword(page);
  });
}

test("already-confirmed resume authenticates immediately with the returned enrollment expiry", async ({
  page,
}) => {
  const expiresAt = expiry();
  let calls = 0,
    confirmations = 0;
  await page.route("**/api/access/enrollment/start", (route) =>
    route.fulfill({
      json: {
        status: "password_and_mfa_required",
        resumed: true,
        enrollmentId,
        expiresAt,
      },
    }),
  );
  await page.route("**/api/access/enrollment/confirm", (route) => {
    confirmations++;
    return route.fulfill({ status: 400, json: {} });
  });
  await page.route("**/api/access/enrollment/password", (route) => {
    calls++;
    expect(route.request().postDataJSON().password).toBe(password);
    return route.fulfill({ json: challenge() });
  });
  await enterPassword(page);
  await expect(page.getByText(mfaPrompt, { exact: true })).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  expect(calls).toBe(1);
  expect(confirmations).toBe(0);
  expect(
    await page.evaluate(
      (key) => JSON.parse(sessionStorage.getItem(key)!).expiresAt,
      enrollmentKey,
    ),
  ).toBe(expiresAt);
  await noStoredPassword(page);
});

test("editing fields while signup is pending cannot replace the submitted authentication candidate", async ({
  page,
}) => {
  let startRoute: Route | undefined;
  await page.route("**/api/access/enrollment/start", (route) => {
    startRoute = route;
  });
  await page.route("**/api/access/enrollment/confirm", (route) =>
    route.fulfill({
      json: { status: "password_and_mfa_required", enrollmentId },
    }),
  );
  let submittedPassword: string | undefined;
  await page.route("**/api/access/enrollment/password", (route) => {
    submittedPassword = route.request().postDataJSON().password;
    return route.fulfill({ json: challenge() });
  });
  await enterPassword(page);
  await expect.poll(() => Boolean(startRoute)).toBe(true);
  expect(startRoute!.request().postDataJSON().password).toBe(password);
  await page
    .getByLabel("Password", { exact: true })
    .fill("EditedWhileWaiting!2026");
  await page
    .getByLabel("Confirm password", { exact: true })
    .fill("EditedWhileWaiting!2026");
  await startRoute!.fulfill({
    json: {
      status: "confirmation_required",
      enrollmentId,
      expiresAt: expiry(),
    },
  });
  await confirm(page);
  await expect(page.getByText(mfaPrompt, { exact: true })).toBeVisible();
  expect(submittedPassword).toBe(password);
  await noStoredPassword(page);
});

test("reload before confirmation requires a password when the in-memory candidate is gone", async ({
  page,
}) => {
  const state = {
    status: "confirmation_required",
    resumed: true,
    enrollmentId,
    expiresAt: expiry(),
  };
  let calls = 0;
  await page.route("**/api/access/enrollment/start", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/access/enrollment/state", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/access/enrollment/confirm", (route) =>
    route.fulfill({
      json: { status: "password_and_mfa_required", enrollmentId },
    }),
  );
  await page.route("**/api/access/enrollment/password", (route) => {
    calls++;
    return route.fulfill({ status: 400, json: {} });
  });
  await enterPassword(page);
  await page.getByLabel("Verification code", { exact: true }).waitFor();
  await noStoredPassword(page);
  await page.reload();
  await confirm(page);
  await expect(page.locator("#resume-password")).toHaveValue("");
  expect(calls).toBe(0);
});

test("a rejected confirmation code never starts password authentication", async ({
  page,
}) => {
  let calls = 0;
  await page.route("**/api/access/enrollment/start", (route) =>
    route.fulfill({
      json: {
        status: "confirmation_required",
        resumed: true,
        enrollmentId,
        expiresAt: expiry(),
      },
    }),
  );
  await page.route("**/api/access/enrollment/confirm", (route) =>
    route.fulfill({ status: 400, json: { code: "INVALID_CODE" } }),
  );
  await page.route("**/api/access/enrollment/password", (route) => {
    calls++;
    return route.fulfill({ status: 400, json: {} });
  });
  await enterPassword(page);
  await confirm(page);
  await expect(page.locator('main [role="alert"]')).toContainText(
    "That code was not accepted.",
  );
  await expect(
    page.getByLabel("Verification code", { exact: true }),
  ).toBeVisible();
  expect(calls).toBe(0);
  await noStoredPassword(page);
});

test("a late failed authentication cannot clear a different invitation's newly entered password", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (String(input).endsWith("/enrollment/password")) {
        const response = await original(input, { ...init, signal: undefined });
        await response.clone().json();
        (
          window as unknown as { oldPasswordResponse: boolean }
        ).oldPasswordResponse = true;
        return response;
      }
      return original(input, init);
    };
  });
  await page.route("**/api/access/enrollment/start", (route) =>
    route.fulfill({
      json: {
        status: "password_and_mfa_required",
        resumed: true,
        enrollmentId,
        expiresAt: expiry(),
      },
    }),
  );
  let loginRoute: Route | undefined;
  await page.route("**/api/access/enrollment/password", (route) => {
    loginRoute = route;
  });
  await enterPassword(page);
  await expect(page.getByRole("status")).toHaveText("Continuing sign-in…");
  await expect.poll(() => Boolean(loginRoute)).toBe(true);
  await page.goto(`/invite#token=${nextToken}`);
  await page
    .getByLabel("Password", { exact: true })
    .fill("DifferentSynthetic!2026");
  await page
    .getByLabel("Confirm password", { exact: true })
    .fill("DifferentSynthetic!2026");
  await loginRoute!.fulfill({ status: 401, json: { code: "INVALID_AUTH" } });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { oldPasswordResponse?: boolean })
            .oldPasswordResponse,
      ),
    )
    .toBe(true);
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue(
    "DifferentSynthetic!2026",
  );
  await expect(
    page.getByLabel("Confirm password", { exact: true }),
  ).toHaveValue("DifferentSynthetic!2026");
  await expect(page.locator('main [role="alert"]')).toHaveCount(0);
  await noStoredPassword(page);
});
