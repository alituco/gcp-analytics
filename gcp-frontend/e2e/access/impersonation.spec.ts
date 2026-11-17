import { test, expect, login } from "./fixtures";
import type { Page } from "@playwright/test";
const email = (name: string) => `${name}@access-preview.example.invalid`;
async function switchAccount(page: Page, name: string) {
  await page
    .getByRole("button", { name: "View as", exact: true })
    .filter({ visible: true })
    .click();
  await page.getByLabel("Find an account", { exact: true }).fill(email(name));
  await page
    .getByRole("option", {
      name: new RegExp(email(name).replaceAll(".", "\\.")),
    })
    .filter({ visible: true })
    .click();
  await expect(
    page.getByText(`Acting as ${email(name)}`, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(`Administrator: ${email("platform")}`, { exact: true }),
  ).toBeVisible();
}

test("platform acts with viewer store permissions in one tab, retains its own session, and exits", async ({
  page,
  context,
}, info) => {
  await login(page, "platform");
  const actor = (await (await page.request.get("/api/auth/me")).json()).user;
  const before = await context.cookies();
  await switchAccount(page, "viewer");
  const result = await page.evaluate(async () => {
    const target = sessionStorage.getItem("dashboard-act-as-user-v1");
    const headers = { "X-Act-As-User": target! };
    const user = (await (await fetch("/api/auth/me", { headers })).json()).user;
    const stores = (
      await (
        await fetch(
          "/api/stores?brand=rusty_taco&accessModule=daily-sales&rustyPlumChecklistOnly=true",
          { headers },
        )
      ).json()
    ).stores;
    return {
      target,
      user,
      stores,
      local: localStorage.getItem("dashboard-act-as-user-v1"),
    };
  });
  expect(result.user.id).toBe(Number(result.target));
  expect(result.user.impersonation.actor.id).toBe(actor.id);
  expect(result.user.access.canManagePlatform).toBe(false);
  expect(result.user.access.canManageTeam).toBe(false);
  expect(
    result.stores.map((store: { store_key: string }) => store.store_key),
  ).toEqual(["9001"]);
  expect(result.local).toBeNull();
  const own = await context.newPage();
  await own.goto("/app/access");
  await expect(
    own.getByRole("heading", { name: "Access", exact: true }),
  ).toBeVisible();
  await expect(
    own.getByText(`Acting as ${email("viewer")}`, { exact: true }),
  ).toHaveCount(0);
  await own.close();
  expect(
    (await context.cookies()).every((cookie) =>
      before.some(
        (previous) =>
          cookie.name === previous.name && cookie.value === previous.value,
      ),
    ),
  ).toBe(true);
  await page.reload();
  await expect(
    page.getByText(`Acting as ${email("viewer")}`, { exact: true }),
  ).toBeVisible();
  await page.goto("/app/account");
  await expect(
    page.getByRole("link", { name: "Add a password", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Connect Google", exact: true }),
  ).toHaveCount(0);
  await page.goto("/invite?mode=add-password");
  await expect(
    page.getByText(
      "Return to your account to manage sign-in or invitation setup.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  const returning = page.waitForEvent(
    "framenavigated",
    (frame) => frame === page.mainFrame(),
  );
  await page
    .getByRole("button", { name: "Return to my account", exact: true })
    .click();
  await returning;
  await page.waitForLoadState("domcontentloaded");
  await expect(async () => {
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("dashboard-act-as-user-v1"),
      ),
    ).toBeNull();
  }).toPass({ timeout: 15_000 });
  await page.goto("/app/access");
  await expect(
    page.getByRole("heading", { name: "Access", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath("own-account-restored.png"),
    fullPage: false,
  });
});

test("acting as an owner permits its team action with the target header", async ({
  page,
}, info) => {
  await login(page, "platform");
  await switchAccount(page, "owner");
  await page.goto("/app/team");
  const target = await page.evaluate(() =>
    sessionStorage.getItem("dashboard-act-as-user-v1"),
  );
  const invited = email(`acting-viewer-${Date.now()}`);
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const modal = page.getByRole("dialog", {
    name: "Invite someone",
    exact: true,
  });
  await modal.getByLabel("Email", { exact: true }).fill(invited);
  const roles = modal.getByRole("group", { name: "Role", exact: true });
  await expect(roles.getByRole("button")).toHaveCount(2);
  await expect(roles.getByRole("button", { name: /^Admin / })).toBeVisible();
  await expect(roles.getByRole("button", { name: /^Viewer / })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await modal
    .getByRole("button", { name: "Preview Valley Central 9001", exact: true })
    .click();
  await modal.getByRole("button", { name: "Daily Sales", exact: true }).click();
  await modal
    .getByLabel("Reason for this change")
    .fill("Synthetic full target-action proof");
  const mutation = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/access\/organizations\/[^/]+\/invitations$/.test(
        new URL(response.url()).pathname,
      ),
  );
  await modal
    .getByRole("button", { name: "Create invite link", exact: true })
    .click();
  const response = await mutation;
  expect(response.ok()).toBe(true);
  expect(response.request().headers()["x-act-as-user"]).toBe(target);
  await expect(
    page.getByLabel("Invitation link", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath("acting-owner-team-action.png"),
    fullPage: false,
    mask: [page.getByLabel("Invitation link", { exact: true })],
  });
});

test("viewer has no switching control and cannot call the account directory", async ({
  page,
}) => {
  await login(page, "viewer");
  await expect(
    page.getByRole("button", { name: "View as", exact: true }),
  ).toHaveCount(0);
  expect((await page.request.get("/api/access/admin/accounts")).status()).toBe(
    403,
  );
});

test("invalid start metadata cannot change the acting account", async ({
  page,
}) => {
  await login(page, "platform");
  await page.route("**/api/access/impersonation/start", (route) =>
    route.fulfill({
      json: {
        impersonation: { active: true, mode: "full", targetUserId: 99999 },
      },
    }),
  );
  await page.getByRole("button", { name: "View as", exact: true }).click();
  await page
    .getByLabel("Find an account", { exact: true })
    .fill(email("viewer"));
  await page.getByRole("option", { name: new RegExp(email("viewer")) }).click();
  await expect(
    page.getByText(
      "Unable to switch to this account. Your current account is unchanged.",
      { exact: true },
    ),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      sessionStorage.getItem("dashboard-act-as-user-v1"),
    ),
  ).toBeNull();
});

test("missing target metadata cannot render real-admin access and explicit exit recovers", async ({
  page,
}) => {
  await login(page, "platform");
  const real = await (await page.request.get("/api/auth/me")).json();
  await switchAccount(page, "viewer");
  const target = await page.evaluate(() =>
    sessionStorage.getItem("dashboard-act-as-user-v1"),
  );
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: real }));
  await page.goto("/app/access");
  await expect(
    page.getByRole("button", { name: "Return to my account", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Access", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      sessionStorage.getItem("dashboard-act-as-user-v1"),
    ),
  ).toBe(target);
  const returning = page.waitForEvent(
    "framenavigated",
    (frame) => frame === page.mainFrame(),
  );
  await page
    .getByRole("button", { name: "Return to my account", exact: true })
    .click();
  await returning;
  await page.waitForLoadState("domcontentloaded");
  await expect(async () => {
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("dashboard-act-as-user-v1"),
      ),
    ).toBeNull();
  }).toPass({ timeout: 15_000 });
  await page.goto("/app/access");
  await expect(
    page.getByRole("heading", { name: "Access", exact: true }),
  ).toBeVisible();
});

for (const stopOutcome of ["failure", "timeout"] as const)
  test(`mobile acting banner remains visible and exit clears state after stop ${stopOutcome}`, async ({
    page,
  }, info) => {
    await login(page, "platform");
    await switchAccount(page, "viewer");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/app/account");
    await expect(
      page.getByRole("button", { name: "Log Out", exact: true }),
    ).toHaveCount(0);
    const banner = page.locator(".acting-account-banner");
    await expect(banner).toBeVisible();
    await expect
      .poll(async () => {
        const rect = await banner.boundingBox();
        return Boolean(rect && rect.x >= 0 && rect.x + rect.width <= 390);
      })
      .toBe(true);
    await expect(
      page
        .getByRole("button", { name: "View as", exact: true })
        .filter({ visible: true }),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath("mobile-acting-account.png"),
      fullPage: false,
    });
    await page.route("**/api/access/impersonation/stop", (route) => {
      if (stopOutcome === "failure")
        return route.fulfill({
          status: 503,
          json: { error: "Synthetic unavailable" },
        });
      // Keep the request pending so the explicit-exit timeout is exercised.
      return undefined;
    });
    const returning = page.waitForEvent(
      "framenavigated",
      (frame) => frame === page.mainFrame(),
    );
    await page
      .getByRole("button", { name: "Return to my account", exact: true })
      .click();
    await returning;
    await page.waitForLoadState("domcontentloaded");
    await expect
      .poll(() =>
        page.evaluate(() => sessionStorage.getItem("dashboard-act-as-user-v1")),
      )
      .toBeNull();
    await expect(page.locator(".acting-account-banner")).toHaveCount(0);
  });

test("View as palette opens with a shortcut, closes with Escape, and selects a real account by keyboard", async ({
  page,
}) => {
  await login(page, "platform");
  await expect(
    page.getByRole("button", { name: "View as", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+j");
  const palette = page.getByRole("dialog", { name: "View as another account" });
  await expect(palette).toBeVisible();
  const search = palette.getByRole("combobox", {
    name: "Find an account",
    exact: true,
  });
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(palette).not.toBeVisible();
  await page.getByRole("button", { name: "View as", exact: true }).click();
  await search.fill(email("viewer"));
  const result = palette.getByRole("option", {
    name: new RegExp(email("viewer")),
  });
  await expect(result).toBeVisible();
  await search.press("ArrowDown");
  await expect(result).toHaveAttribute("aria-selected", "true");
  await search.press("Enter");
  await expect(
    page.getByText(`Acting as ${email("viewer")}`, { exact: true }),
  ).toBeVisible();
  await expect(palette).not.toBeVisible();
});
