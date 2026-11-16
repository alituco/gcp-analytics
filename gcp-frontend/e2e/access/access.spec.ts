import { test, expect, login } from "./fixtures";

const email = (name: string) => `${name}@access-preview.example.invalid`;
const valley = "Preview Valley Restaurants";
const lake = "Preview Lake Restaurants";

test("mobile accountant has direct account access with no business switcher", async ({
  page,
}, info) => {
  await login(page, "accountant");
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("navigation", { name: "Mobile app navigation" })
    .getByRole("link", { name: /Account/ })
    .click();
  await expect(
    page.getByRole("link", { name: "Switch workspace", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Manage team", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("mobile-accountant-account.png"),
    fullPage: true,
  });
});

test("mobile owner can open team management from Account", async ({
  page,
}, info) => {
  await login(page, "owner", valley);
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("navigation", { name: "Mobile app navigation" })
    .getByRole("link", { name: /Account/ })
    .click();
  await page
    .getByRole("link", { name: "Manage team", exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Manage team", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath("mobile-owner-team.png"),
    fullPage: true,
  });
});

for (const fixture of [
  {
    name: "platform",
    workspace: "Platform administration",
    page: "/app/access",
    heading: "Access administration",
  },
  {
    name: "owner",
    workspace: valley,
    page: "/app/team",
    heading: "Manage team",
  },
  {
    name: "admin",
    workspace: valley,
    page: "/app/team",
    heading: "Manage team",
  },
  {
    name: "viewer",
    workspace: valley,
    page: "/app/access",
    denied: "Platform administration is not available for this account.",
  },
  {
    name: "accountant",
    workspace: valley,
    page: "/app/team",
    denied:
      "Team management is available only for franchisees where you are an owner or admin.",
  },
  {
    name: "corporate",
    workspace: "Corporate reporting",
    page: "/app/access",
    denied: "Platform administration is not available for this account.",
  },
  {
    name: "elizabeth",
    workspace: "Corporate reporting",
    page: "/app/access",
    denied: "Platform administration is not available for this account.",
  },
]) {
  test(`${fixture.name}: direct account entry and direct-page authorization`, async ({
    page,
  }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await login(page, fixture.name, fixture.workspace);
    await page.goto(fixture.page);
    if (fixture.heading)
      await expect(
        page.getByRole("heading", { name: fixture.heading }),
      ).toBeVisible();
    if (fixture.denied)
      await expect(
        page.getByText(fixture.denied, { exact: true }),
      ).toBeVisible();
    if (fixture.name === "owner" || fixture.name === "admin") {
      const ownerRow = page
        .getByRole("row")
        .filter({ hasText: email("owner") });
      await expect(
        ownerRow.getByRole("button", { name: "Edit access" }),
      ).toHaveCount(0);
      const adminRow = page
        .getByRole("row")
        .filter({ hasText: email("admin") });
      await expect(
        adminRow.getByRole("button", { name: "Edit access" }),
      ).toHaveCount(fixture.name === "owner" ? 1 : 0);
      await page
        .getByRole("button", { name: "Add person", exact: true })
        .click();
      const invite = page
        .locator(".card")
        .filter({ has: page.locator("#team-invite-email") });
      await expect(
        invite
          .getByRole("combobox", { name: "Role", exact: true })
          .locator("option"),
      ).toHaveText(fixture.name === "owner" ? ["Admin", "Viewer"] : ["Viewer"]);
    }
    if (["corporate", "elizabeth"].includes(fixture.name)) {
      const user = await page.evaluate(
        async () => (await (await fetch("/api/auth/me")).json()).user,
      );
      expect(user.access.selectedContext).toBe("account");
      expect(user.capabilities).toContain("dbac.sales.read");
      expect(user.access.effectiveModulesByBrand.dunn_brothers).toContain(
        "daily-sales",
      );
      await expect(page.getByLabel("Business or workspace")).toHaveCount(0);
    }
    await page.screenshot({
      path: info.outputPath(`${fixture.name}.png`),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });
}

test("platform forms show a review before mutation and preserve the selected tab", async ({
  page,
}, info) => {
  await login(page, "platform", "Platform administration");
  await page.getByRole("tab", { name: "Franchisees", exact: true }).click();
  const franchiseeSelector = page.getByLabel("Franchisee", { exact: true });
  await franchiseeSelector.selectOption(
    (await franchiseeSelector
      .getByRole("option", { name: new RegExp(`^${valley} ·`) })
      .getAttribute("value"))!,
  );
  await expect(
    page.getByRole("tab", { name: "Franchisees", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByText(`${valley} · Team`, { exact: true }),
  ).toBeVisible();
  const owner = page.getByRole("row").filter({ hasText: email("owner") });
  await expect(
    owner.getByRole("button", { name: "Edit access" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "People", exact: true }).click();
  await page
    .getByLabel("Manage a person", { exact: true })
    .selectOption({ label: email("elizabeth") });
  const existingStaff = page
    .locator(".card")
    .filter({ has: page.getByText("Corporate reporting", { exact: true }) });
  await existingStaff
    .locator("summary")
    .filter({ hasText: /Edit corporate reports/ })
    .click();
  await expect(
    existingStaff.getByLabel("Daily Sales", { exact: true }),
  ).toBeChecked();
  const checkboxIds = await page
    .locator(".tab-pane.active input[type=checkbox]")
    .evaluateAll((inputs) => inputs.map((input) => input.id));
  expect(checkboxIds.length).toBeGreaterThan(10);
  expect(new Set(checkboxIds).size).toBe(checkboxIds.length);
  await page.getByRole("button", { name: "Invite staff", exact: true }).click();
  await page.locator("#staff-invite-email").fill(email("draft-staff"));
  const card = page
    .locator(".card")
    .filter({ has: page.locator("#staff-invite-email") });
  await card
    .locator("summary")
    .filter({ hasText: "Advanced profile settings" })
    .click();
  await card
    .getByRole("combobox", { name: "Access profile", exact: true })
    .selectOption("custom_staff");
  await card.getByLabel("Synthetic Dunn", { exact: true }).check();
  await card.getByLabel("Daily Sales", { exact: true }).check();
  await card
    .locator("summary")
    .filter({ hasText: "Optional DBAC access" })
    .click();
  await card
    .getByRole("combobox", { name: "Optional DBAC access", exact: true })
    .selectOption("manage");
  await card
    .getByRole("button", { name: "Create invitation", exact: true })
    .click();
  const modal = page.getByRole("dialog");
  await expect(
    modal.getByText("Review staff invitation", { exact: true }),
  ).toBeVisible();
  await expect(
    modal.getByText(/No franchisee membership is created/),
  ).toBeVisible();
  await expect(
    modal.getByText("Brands: Synthetic Dunn", { exact: true }),
  ).toBeVisible();
  await expect(
    modal.getByText("Reports: Daily Sales", { exact: true }),
  ).toBeVisible();
  await expect(
    modal.getByText("New DBAC grant: Manage", { exact: true }),
  ).toBeVisible();
  await expect(
    modal.getByRole("button", { name: "Confirm change", exact: true }),
  ).toBeDisabled();
  await modal
    .getByLabel("Reason for this change")
    .fill("Synthetic draft review only");
  await expect(
    modal.getByRole("button", { name: "Confirm change", exact: true }),
  ).toBeEnabled();
  await page.screenshot({
    path: info.outputPath("staff-invitation-review.png"),
    fullPage: true,
  });
  await modal.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(modal).not.toBeVisible();
  await expect(page.getByLabel("Invitation link", { exact: true })).toHaveCount(
    0,
  );
});

test("access administration remains readable at compact desktop and mobile widths", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, "platform", "Platform administration");
  const heading = page.getByRole("heading", { name: "Access administration" });
  await expect(heading).toBeVisible();
  await expect(page.getByLabel("Franchisee", { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const measure = () =>
    page.evaluate(() => {
      const heading = document.querySelector("h1")!.getBoundingClientRect();
      const sidebar = document
        .querySelector(".app-sidebar")!
        .getBoundingClientRect();
      const card = document
        .querySelector(".tab-pane.active .custom-card")!
        .getBoundingClientRect();
      return {
        headingLeft: heading.left,
        cardLeft: card.left,
        sidebarLeft: sidebar.left,
        sidebarRight: sidebar.right,
      };
    });
  await expect
    .poll(async () => {
      const rects = await measure();
      return (
        rects.sidebarLeft === 0 &&
        rects.sidebarRight >= 200 &&
        rects.headingLeft >= rects.sidebarRight &&
        rects.cardLeft >= rects.sidebarRight
      );
    })
    .toBe(true);
  await info.attach("desktop-layout-rectangles", {
    body: JSON.stringify(await measure()),
    contentType: "application/json",
  });
  // fullPage capture temporarily resizes this app's viewport and catches its
  // sidebar transition. Capture the actual viewport, then a scrolled form.
  await page.screenshot({
    path: info.outputPath("platform-1280.png"),
    animations: "disabled",
  });
  const afterCapture = await measure();
  expect(afterCapture.headingLeft).toBeGreaterThanOrEqual(
    afterCapture.sidebarRight,
  );
  expect(afterCapture.cardLeft).toBeGreaterThanOrEqual(
    afterCapture.sidebarRight,
  );
  await page.getByRole("tab", { name: "People", exact: true }).click();
  await page.getByRole("button", { name: "Invite staff", exact: true }).click();
  await page.locator("#staff-invite-email").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: info.outputPath("platform-1280-form.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await heading.scrollIntoViewIfNeeded();
  await expect(heading).toBeVisible();
  await expect
    .poll(async () => {
      const bounds = await heading.boundingBox();
      return Boolean(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
    })
    .toBe(true);
  await page.screenshot({
    path: info.outputPath("platform-mobile.png"),
    fullPage: true,
  });
});

test("accountant combines permitted businesses while each module keeps its own stores", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("dashboard-access-context-v2", "staff");
    sessionStorage.setItem("dashboard-access-brand:staff", "dunn_brothers");
  });
  const contextHeaders: string[] = [];
  page.on("request", (request) => {
    const value = request.headers()["x-access-context"];
    if (value) contextHeaders.push(value);
  });
  await login(page, "accountant");
  const data = await page.evaluate(async () => {
    const user = (await (await fetch("/api/auth/me")).json()).user;
    const stores = async (module: string) =>
      (
        await (
          await fetch(`/api/stores?brand=rusty_taco&accessModule=${module}`)
        ).json()
      ).stores
        .map((store: { store_key: string }) => store.store_key)
        .sort();
    return {
      user,
      daily: await stores("daily-sales"),
      weekly: await stores("weekly-sales"),
      context: sessionStorage.getItem("dashboard-access-context-v2"),
    };
  });
  expect(data.context).toBe("account");
  expect(data.user.access.selectedContext).toBe("account");
  expect(data.daily).toEqual(["9001", "9003"]);
  expect(data.weekly).toEqual(["9003"]);
  expect(data.user.access.effectiveModulesByBrand.rusty_taco).toEqual(
    expect.arrayContaining(["daily-sales", "weekly-sales"]),
  );
  expect(contextHeaders).toEqual([]);
  await page.goto("/app/choose-context");
  await expect(page).toHaveURL(/\/app\/analytics$/);
  await expect(
    page.getByRole("heading", { name: "Choose a workspace" }),
  ).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("accountant-combined-stores.png"),
    fullPage: true,
  });
});

test("owner creates a scoped invitation, keeps the one-time link after refresh, and revokes it", async ({
  page,
  context,
}, info) => {
  await login(page, "owner", valley);
  await page.goto("/app/team");
  const inviteEmail = email(`browser-viewer-${Date.now()}`);
  await page.getByRole("button", { name: "Add person", exact: true }).click();
  await page.locator("#team-invite-email").fill(inviteEmail);
  const invite = page
    .locator(".card")
    .filter({ has: page.locator("#team-invite-email") });
  await invite
    .getByLabel("Preview Valley Central · 9001", { exact: true })
    .check();
  await invite.getByLabel("Daily Sales", { exact: true }).check();
  await invite
    .getByRole("button", { name: "Create invitation", exact: true })
    .click();
  const modal = page.getByRole("dialog");
  await expect(modal.getByText(inviteEmail, { exact: true })).toBeVisible();
  await expect(
    modal.getByRole("button", { name: "Confirm change", exact: true }),
  ).toBeDisabled();
  await modal
    .getByLabel("Reason for this change")
    .fill("Synthetic browser invitation lifecycle");
  await modal
    .getByRole("button", { name: "Confirm change", exact: true })
    .click();
  const linkField = page.getByLabel("Invitation link", { exact: true });
  await expect(linkField).toBeVisible();
  await expect(
    page.getByText(
      "Invitation created. Copy the link for the intended recipient. No email has been sent.",
      { exact: true },
    ),
  ).toBeVisible();
  const link = new URL(await linkField.inputValue());
  expect(link.origin).toBe(new URL(page.url()).origin);
  expect(link.pathname).toBe("/invite");
  expect(link.search).toBe("");
  const token = new URLSearchParams(link.hash.slice(1)).get("token")!;
  expect(Boolean(token && /^[A-Za-z0-9_-]{43}$/.test(token))).toBe(true);
  const urls: string[] = [];
  const logs: string[] = [];
  const recipient = await context.newPage();
  recipient.on("request", (request) => urls.push(request.url()));
  recipient.on("console", (message) => logs.push(message.text()));
  await recipient.goto(link.toString());
  await expect.poll(() => new URL(recipient.url()).hash === "").toBe(true);
  expect(urls.some((url) => url.includes(token))).toBe(false);
  expect(logs.some((line) => line.includes(token))).toBe(false);
  await recipient.close();
  await page.screenshot({
    path: info.outputPath("scoped-invitation-created.png"),
    fullPage: true,
    mask: [linkField],
  });
  await page.getByRole("button", { name: "Dismiss link", exact: true }).click();
  await page
    .locator("summary")
    .filter({ hasText: /^Invitations/ })
    .click();
  const row = page.getByRole("row").filter({ hasText: inviteEmail });
  await row.getByRole("button", { name: "Cancel", exact: true }).click();
  await modal
    .getByLabel("Reason for this change")
    .fill("Close synthetic browser invitation");
  await modal
    .getByRole("button", { name: "Confirm change", exact: true })
    .click();
  await expect(row).toContainText("revoked");
  await expect(
    row.getByRole("button", { name: "Cancel", exact: true }),
  ).toHaveCount(0);
});
