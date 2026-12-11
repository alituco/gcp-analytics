import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures";

// Presentation/redirect contracts only. Mocked inspection and acceptance do not
// prove provider identity; the backend integration suite enforces that binding.
const token = "W".repeat(43);
const pendingKey = "dashboard-pending-invitation";
const invitationHint = "a***@access-preview.example.invalid";
const wrongEmail = "another@access-preview.example.invalid";
async function inspect(
  page: Page,
  existingAccount: boolean,
  currentAccount: { email: string; matchesInvitation: boolean } | null,
) {
  await page.route("**/api/access/invitations/inspect", (route) =>
    route.fulfill({
      json: { emailHint: invitationHint, existingAccount, currentAccount },
    }),
  );
}
async function storedToken(page: Page) {
  return page.evaluate((key) => sessionStorage.getItem(key), pendingKey);
}

for (const existing of [true, false]) {
  test(`wrong signed-in account has one switch action for ${existing ? "existing" : "new"} invitee even when masked hints collide [presentation contract]`, async ({
    page,
  }, info) => {
    await inspect(page, existing, {
      email: wrongEmail,
      matchesInvitation: false,
    });
    let accepts = 0,
      starts = 0;
    await page.route("**/api/access/invitations/accept", (route) => {
      accepts++;
      return route.fulfill({ status: 403, json: { code: "REAUTH_REQUIRED" } });
    });
    await page.route("**/api/access/enrollment/start", (route) => {
      starts++;
      return route.fulfill({
        status: 403,
        json: { code: "ACCOUNT_NOT_APPROVED" },
      });
    });
    await page.goto(`/invite#token=${token}`);
    await expect(
      page.getByRole("heading", {
        name: "Switch accounts to continue",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByText(wrongEmail, { exact: false })).toBeVisible();
    await expect(
      page.getByText(invitationHint, { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Switch account", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Accept invitation", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
    await expect(page.locator("main .btn-primary")).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "Continue with Google", exact: true }),
    ).toHaveCount(0);
    expect(await storedToken(page)).toBe(token);
    expect(accepts).toBe(0);
    expect(starts).toBe(0);
    if (existing)
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect
          .poll(() =>
            page.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth,
            ),
          )
          .toBe(true);
        await page.screenshot({
          path: info.outputPath(`wrong-account-${width}.png`),
          fullPage: true,
          animations: "disabled",
        });
      }
    await page.route("**/api/auth/logout", (route) =>
      route.fulfill({ json: { logoutUrl: "/?reauth=1" } }),
    );
    const signedOut = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/auth/logout",
    );
    await page
      .getByRole("button", { name: "Switch account", exact: true })
      .click();
    expect((await signedOut).method()).toBe("POST");
    await expect(page).toHaveURL(/\/\?reauth=1$/);
    expect(await storedToken(page)).toBe(token);
    expect(accepts).toBe(0);
    expect(starts).toBe(0);
  });
}

test("failed account switching keeps the invitation and clear switch action without accepting or starting signup [presentation contract]", async ({
  page,
}) => {
  await inspect(page, false, { email: wrongEmail, matchesInvitation: false });
  await page.route("**/api/auth/logout", (route) =>
    route.fulfill({ status: 503, json: { code: "AUTH_UNAVAILABLE" } }),
  );
  await page.goto(`/invite#token=${token}`);
  await page
    .getByRole("button", { name: "Switch account", exact: true })
    .click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Unable to sign out. Please try again.",
  );
  await expect(
    page.getByRole("heading", {
      name: "Switch accounts to continue",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Switch account", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Accept invitation", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
  expect(await storedToken(page)).toBe(token);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(await storedToken(page)).toBe(null);
});

test("matching account has one acceptance action and returns to its authorized reporting scope [presentation contract]", async ({
  page,
}, info) => {
  await login(page, "viewer");
  const storesUrl = "/api/stores?brand=rusty_taco&accessModule=daily-sales";
  const before = await page.request.get(storesUrl);
  expect(before.status()).toBe(200);
  const beforeStores = (await before.json()).stores.map(
    (store: { id: number }) => store.id,
  );
  await inspect(page, true, {
    email: "viewer@access-preview.example.invalid",
    matchesInvitation: true,
  });
  let acceptedBody: unknown;
  await page.route("**/api/access/invitations/accept", (route) => {
    acceptedBody = route.request().postDataJSON();
    return route.fulfill({ json: { status: "accepted" } });
  });
  await page.goto(`/invite#token=${token}`);
  await expect(
    page.getByRole("heading", { name: "Accept your invitation", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Accept invitation", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Use another account", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Switch account", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("matching-account.png"),
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  await expect(page).toHaveURL(/\/app\/analytics$/);
  expect(acceptedBody).toEqual({ invitationToken: token });
  expect(await storedToken(page)).toBe(null);
  const after = await page.request.get(storesUrl);
  expect(after.status()).toBe(200);
  expect(
    (await after.json()).stores.map((store: { id: number }) => store.id),
  ).toEqual(beforeStores);
  await expect(page.getByLabel("Business or workspace")).toHaveCount(0);
});

test("signed-out existing invitee sees sign-in only and keeps the invitation through navigation [presentation contract]", async ({
  page,
}) => {
  await inspect(page, true, null);
  await page.goto(`/invite#token=${token}`);
  await expect(
    page.getByRole("heading", { name: "Sign in to accept", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Accept invitation", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Switch account", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
  await page
    .getByRole("button", { name: "Sign in to continue", exact: true })
    .click();
  await expect(page).toHaveURL(/\/\?reauth=1$/);
  expect(await storedToken(page)).toBe(token);
});
