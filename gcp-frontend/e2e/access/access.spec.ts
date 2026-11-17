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
    page.getByRole("heading", { name: "Your team", exact: true }),
  ).toBeVisible();
  const teamLayout = await page.evaluate(() => {
    const main = document.querySelector("main")!.getBoundingClientRect();
    const table = document.querySelector("main table")!.parentElement!;
    return {
      viewport: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      mainLeft: main.left,
      mainRight: main.right,
      tableRight: table.getBoundingClientRect().right,
      overflow: getComputedStyle(table).overflowX,
    };
  });
  await info.attach("mobile-team-layout", {
    body: JSON.stringify(teamLayout),
    contentType: "application/json",
  });
  expect(
    teamLayout.documentWidth,
    JSON.stringify(teamLayout),
  ).toBeLessThanOrEqual(390);
  expect(teamLayout.mainLeft).toBeGreaterThanOrEqual(0);
  expect(teamLayout.mainRight).toBeLessThanOrEqual(390);
  expect(teamLayout.tableRight).toBeLessThanOrEqual(390);
  expect(teamLayout.overflow).toBe("auto");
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
    heading: "Access",
  },
  {
    name: "owner",
    workspace: valley,
    page: "/app/team",
    heading: "Your team",
  },
  {
    name: "admin",
    workspace: valley,
    page: "/app/team",
    heading: "Your team",
  },
  {
    name: "viewer",
    workspace: valley,
    page: "/app/access",
    denied: "Platform administrator access is required.",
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
    denied: "Platform administrator access is required.",
  },
  {
    name: "elizabeth",
    workspace: "Corporate reporting",
    page: "/app/access",
    denied: "Platform administrator access is required.",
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
      if (fixture.name === "owner") {
        await expect
          .poll(() =>
            page.evaluate(() => {
              const heading = document
                .querySelector("h1")!
                .getBoundingClientRect();
              const sidebar = document
                .querySelector(".app-sidebar")!
                .getBoundingClientRect();
              return (
                heading.left >= sidebar.right &&
                document.documentElement.scrollWidth <= innerWidth
              );
            }),
          )
          .toBe(true);
      }
      const ownerRow = page
        .getByRole("row")
        .filter({ hasText: email("owner") });
      await expect(
        ownerRow.getByRole("button", {
          name: `Edit access for ${email("owner")}`,
          exact: true,
        }),
      ).toHaveCount(0);
      const adminRow = page
        .getByRole("row")
        .filter({ hasText: email("admin") });
      await expect(
        adminRow.getByRole("button", {
          name: `Edit access for ${email("admin")}`,
          exact: true,
        }),
      ).toHaveCount(fixture.name === "owner" ? 1 : 0);
      await page.getByRole("button", { name: "Invite", exact: true }).click();
      const invite = page.getByRole("dialog", {
        name: "Invite someone",
        exact: true,
      });
      await expect(
        invite
          .getByRole("group", { name: "Role", exact: true })
          .locator("button strong"),
      ).toHaveText(fixture.name === "owner" ? ["Admin", "Viewer"] : ["Viewer"]);
      await invite.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(invite).not.toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const heading = document
              .querySelector("h1")!
              .getBoundingClientRect();
            const sidebar = document
              .querySelector(".app-sidebar")!
              .getBoundingClientRect();
            return {
              fits:
                heading.left >= sidebar.right &&
                document.documentElement.scrollWidth <= innerWidth,
              modalOpen: document.body.classList.contains("modal-open"),
            };
          }),
        )
        .toEqual({ fits: true, modalOpen: false });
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
      animations: "disabled",
    });
    expect(errors).toEqual([]);
  });
}

test("platform edits stay explicit until Save and preserve the selected tab", async ({
  page,
}, info) => {
  await login(page, "franchiseeplatform");
  await page.goto("/app/access");
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname.startsWith("/api/access/") &&
      request.method() !== "GET"
    )
      mutations.push(request.url());
  });
  await expect(
    page.getByRole("tab", { name: "People", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Franchisees", exact: true }).click();
  await page.getByLabel("Search franchisees", { exact: true }).fill(valley);
  await page.getByRole("button", { name: new RegExp(valley) }).click();
  await expect(
    page.getByRole("tab", { name: "Franchisees", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("heading", { name: valley, exact: true }),
  ).toBeVisible();
  const owner = page.getByRole("row").filter({ hasText: email("owner") });
  await expect(
    owner.getByRole("button", {
      name: `Edit access for ${email("owner")}`,
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "People", exact: true }).click();
  await page
    .getByLabel("Search people", { exact: true })
    .fill(email("elizabeth"));
  await page
    .getByRole("button", {
      name: `Edit access for ${email("elizabeth")}`,
      exact: true,
    })
    .click();
  const drawer = page.getByRole("dialog", { name: "Edit access", exact: true });
  await drawer
    .locator("summary")
    .filter({ hasText: /^Corporate reporting/ })
    .click();
  await expect(drawer.getByLabel("Daily Sales", { exact: true })).toBeChecked();
  const checkboxIds = await drawer
    .locator("input[type=checkbox]")
    .evaluateAll((inputs) => inputs.map((input) => input.id));
  expect(checkboxIds.length).toBeGreaterThan(10);
  expect(new Set(checkboxIds).size).toBe(checkboxIds.length);
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: /Invite person/ }).click();
  const modal = page.getByRole("dialog", {
    name: "Invite person",
    exact: true,
  });
  await modal.getByRole("button", { name: /^Corporate staff/ }).click();
  await modal.getByLabel("Email", { exact: true }).fill(email("draft-staff"));
  await modal
    .locator("summary")
    .filter({ hasText: "Advanced profile settings" })
    .click();
  await modal
    .getByRole("combobox", { name: "Access profile", exact: true })
    .selectOption("custom_staff");
  await modal.getByLabel("Synthetic Dunn", { exact: true }).check();
  await modal.getByLabel("Daily Sales", { exact: true }).check();
  await modal
    .locator("summary")
    .filter({ hasText: "Optional DBAC access" })
    .click();
  await modal
    .getByRole("combobox", { name: "Optional DBAC access", exact: true })
    .selectOption("manage");
  const save = modal.getByRole("button", {
    name: "Create invitation",
    exact: true,
  });
  await expect(save).toBeDisabled();
  await modal
    .getByLabel("Reason for this change")
    .fill("Synthetic draft only; do not submit");
  await expect(save).toBeEnabled();
  expect(mutations).toEqual([]);
  await page.screenshot({
    path: info.outputPath("staff-invitation-draft.png"),
    fullPage: true,
  });
  await modal.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(modal).not.toBeVisible();
  await expect(
    page.getByRole("tab", { name: "People", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Invitation link", { exact: true })).toHaveCount(
    0,
  );
  expect(mutations).toEqual([]);
});

test("access administration remains readable at compact desktop and mobile widths", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, "platform", "Platform administration");
  const heading = page.getByRole("heading", { name: "Access", exact: true });
  await expect(heading).toBeVisible();
  await expect(page.getByLabel("Search people", { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const measure = () =>
    page.evaluate(() => {
      const heading = document.querySelector("h1")!.getBoundingClientRect();
      const sidebar = document
        .querySelector(".app-sidebar")!
        .getBoundingClientRect();
      const list = document
        .querySelector('[aria-label="People list"]')!
        .getBoundingClientRect();
      return {
        headingLeft: heading.left,
        listLeft: list.left,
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
        rects.listLeft >= rects.sidebarRight
      );
    })
    .toBe(true);
  await info.attach("desktop-layout-rectangles", {
    body: JSON.stringify(await measure()),
    contentType: "application/json",
  });
  await page.screenshot({
    path: info.outputPath("platform-1280.png"),
    animations: "disabled",
  });
  const afterCapture = await measure();
  expect(afterCapture.headingLeft).toBeGreaterThanOrEqual(
    afterCapture.sidebarRight,
  );
  expect(afterCapture.listLeft).toBeGreaterThanOrEqual(
    afterCapture.sidebarRight,
  );
  await page.getByRole("button", { name: /Invite person/ }).click();
  const invite = page.getByRole("dialog", {
    name: "Invite person",
    exact: true,
  });
  await invite.getByRole("button", { name: /^Corporate staff/ }).click();
  await expect(invite.getByLabel("Email", { exact: true })).toBeVisible();
  await page.screenshot({
    path: info.outputPath("platform-1280-form.png"),
    animations: "disabled",
  });
  await invite.getByRole("button", { name: "Cancel", exact: true }).click();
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
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const invite = page.getByRole("dialog", {
    name: "Invite someone",
    exact: true,
  });
  await invite.getByLabel("Email", { exact: true }).fill(inviteEmail);
  await invite
    .getByRole("button", { name: "Preview Valley Central 9001", exact: true })
    .click();
  await invite
    .getByRole("button", { name: "Daily Sales", exact: true })
    .click();
  const create = invite.getByRole("button", {
    name: "Create invite link",
    exact: true,
  });
  await expect(create).toBeDisabled();
  await invite
    .getByLabel("Reason for this change")
    .fill("Synthetic browser invitation lifecycle");
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/api\/access\/organizations\/[^/]+\/invitations$/.test(
        new URL(response.url()).pathname,
      ),
  );
  await create.click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const proposal = response.request().postDataJSON();
  expect(proposal.email).toBe(inviteEmail);
  expect(proposal.role).toBe("viewer");
  expect(proposal.storeMode).toBe("selected");
  expect(proposal.selectedStoreIds).toHaveLength(1);
  expect(proposal.moduleMode).toBe("selected");
  expect(proposal.selectedModuleIds).toEqual(["daily-sales"]);
  expect(proposal.reason).toBe("Synthetic browser invitation lifecycle");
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
  const row = page.getByRole("row").filter({ hasText: inviteEmail });
  await expect(row).toContainText("Daily Sales");
  await expect(row).toContainText("Preview Valley Central");
  await row.getByRole("button", { name: "Cancel invite", exact: true }).click();
  const modal = page.getByRole("dialog").filter({
    has: page.getByRole("heading", {
      name: "Cancel invitation",
      exact: true,
    }),
  });
  await modal
    .getByLabel("Reason for this change")
    .fill("Close synthetic browser invitation");
  const revoked = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/invitations\/[^/]+\/revoke$/.test(new URL(response.url()).pathname),
  );
  await modal
    .getByRole("button", { name: "Confirm change", exact: true })
    .click();
  expect((await revoked).ok()).toBe(true);
  await page
    .locator("summary")
    .filter({ hasText: /^Past invitations/ })
    .click();
  await expect(row).toContainText("revoked");
  await expect(
    row.getByRole("button", { name: "Cancel invite", exact: true }),
  ).toHaveCount(0);
});

test("a successful invitation keeps its one-time link when refreshing the team fails", async ({
  page,
}) => {
  await login(page, "owner", valley);
  await page.goto("/app/team");
  await expect(
    page.getByRole("heading", { name: "Your team", exact: true }),
  ).toBeVisible();
  const token = "R".repeat(43);
  let created = false;
  await page.route(
    /\/api\/access\/organizations\/[^/]+\/team$/,
    async (route) => {
      if (!created) return route.continue();
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Synthetic refresh failure" }),
      });
    },
  );
  await page.route(
    /\/api\/access\/organizations\/[^/]+\/invitations$/,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      created = true;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ invitationToken: token }),
      });
    },
  );
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const invite = page.getByRole("dialog", {
    name: "Invite someone",
    exact: true,
  });
  await invite
    .getByLabel("Email", { exact: true })
    .fill(email("refresh-failure"));
  await invite
    .getByRole("switch", {
      name: "All stores, including new ones",
      exact: true,
    })
    .check();
  await invite
    .getByRole("switch", {
      name: "All approved reports, including new ones",
      exact: true,
    })
    .check();
  await invite
    .getByLabel("Reason for this change")
    .fill("Synthetic successful response followed by failed reload");
  await invite
    .getByRole("button", { name: "Create invite link", exact: true })
    .click();
  const link = page.getByLabel("Invitation link", { exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveValue(new RegExp(`#token=${token}$`));
  await expect(invite).not.toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Your team", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Dismiss link", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Refresh", exact: true }),
  ).toBeEnabled();
});
