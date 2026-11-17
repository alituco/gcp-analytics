import { test, expect, login } from "./fixtures";

const email = (name: string) => `${name}@access-preview.example.invalid`;

test("a successful invitation retains its one-time link when refreshing access fails", async ({
  page,
}) => {
  await login(page, "franchiseeplatform");
  await page.goto("/app/access");
  await expect(page.getByLabel("Search people", { exact: true })).toBeVisible();
  const token = "T".repeat(43);
  let invitationPosts = 0;
  let refreshFailures = 0;
  await page.route("**/api/access/admin/invitations", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    invitationPosts++;
    expect(route.request().postDataJSON()).toMatchObject({
      email: "refresh-failure@access-preview.example.invalid",
      reason: "Synthetic invitation refresh failure test",
    });
    // Only this invitation mutation is mocked. It must never reach the database.
    await route.fulfill({ json: { invitationToken: token } });
  });
  await page.route("**/api/access/admin/overview", (route) => {
    if (!invitationPosts) return route.continue();
    refreshFailures++;
    return route.fulfill({
      status: 503,
      json: { error: "synthetic_refresh_failure" },
    });
  });
  await page
    .getByRole("button", { name: "+ Invite person", exact: true })
    .click();
  const invitation = page.getByRole("dialog", {
    name: "Invite person",
    exact: true,
  });
  await invitation.getByRole("button", { name: /Corporate staff/ }).click();
  await invitation
    .getByLabel("Email", { exact: true })
    .fill("refresh-failure@access-preview.example.invalid");
  await invitation.getByLabel("Synthetic Dunn", { exact: true }).check();
  await invitation.getByLabel("Daily Sales", { exact: true }).check();
  await invitation
    .getByLabel("Reason for this change", { exact: true })
    .fill("Synthetic invitation refresh failure test");
  await invitation
    .getByRole("button", { name: "Create invitation", exact: true })
    .click();
  await expect.poll(() => refreshFailures).toBeGreaterThan(0);
  await expect(invitation).not.toBeVisible();
  await expect(page.getByLabel("Invitation link", { exact: true })).toHaveValue(
    `${new URL(page.url()).origin}/invite#token=${token}`,
  );
  await expect(
    page.getByText(
      "Your change was saved, but the updated list could not load. Refresh the page before making another change. You do not need to submit this change again.",
      { exact: true },
    ),
  ).toBeVisible();
  expect(invitationPosts).toBe(1);
  // A refresh is a read retry, not a second invitation attempt.
  await page.getByRole("button", { name: "Dismiss link", exact: true }).click();
  await page
    .getByRole("button", { name: "Refresh access", exact: true })
    .click();
  await expect.poll(() => refreshFailures).toBeGreaterThan(1);
  expect(invitationPosts).toBe(1);
});

test("people filters preserve separate corporate, DBAC and franchisee assignments", async ({
  page,
}) => {
  await login(page, "franchiseeplatform");
  await page.goto("/app/access");
  const search = page.getByLabel("Search people", { exact: true });
  await search.fill(email("elizabeth"));
  const elizabeth = page.getByRole("button", {
    name: `Edit access for ${email("elizabeth")}`,
    exact: true,
  });
  await expect(elizabeth).toContainText("Custom staff");
  await expect(elizabeth).toContainText("DBAC manager");
  await page.getByRole("button", { name: /^Staff\s*\d*$/ }).click();
  await expect(elizabeth).toBeVisible();
  await page.getByRole("button", { name: /^Franchisee teams\s*\d*$/ }).click();
  await expect(elizabeth).toHaveCount(0);
  await search.fill(email("mixedbrands"));
  const mixed = page.getByRole("button", {
    name: `Edit access for ${email("mixedbrands")}`,
    exact: true,
  });
  await expect(mixed).toContainText("Preview Valley Restaurants");
  await expect(mixed).toContainText("Preview Coffee Group");
  await expect(mixed).toContainText("Synthetic Rusty");
  await expect(mixed).toContainText("Synthetic Dunn");
  await mixed.click();
  const drawer = page.getByRole("dialog", { name: "Edit access", exact: true });
  await expect(
    drawer.getByRole("button", { name: /Preview Valley Restaurants/ }),
  ).toBeVisible();
  await expect(
    drawer.getByRole("button", { name: /Preview Coffee Group/ }),
  ).toBeVisible();
  await expect(drawer).toContainText("Preview Valley Restaurants (viewer)");
  await expect(drawer).toContainText("Preview Coffee Group (viewer)");
});

test("Access tabs support arrow, Home and End keys with a labelled active panel", async ({
  page,
}) => {
  await login(page, "franchiseeplatform");
  await page.goto("/app/access");
  const people = page.getByRole("tab", { name: "People", exact: true });
  const franchisees = page.getByRole("tab", {
    name: "Franchisees",
    exact: true,
  });
  const history = page.getByRole("tab", { name: "History", exact: true });
  await people.focus();
  await people.press("ArrowRight");
  await expect(franchisees).toBeFocused();
  await expect(franchisees).toHaveAttribute("aria-selected", "true");
  await expect(people).toHaveAttribute("tabindex", "-1");
  let panel = page.getByRole("tabpanel", { name: "Franchisees", exact: true });
  await expect(panel).toBeVisible();
  expect(await franchisees.getAttribute("aria-controls")).toBe(
    await panel.getAttribute("id"),
  );
  await franchisees.press("End");
  await expect(history).toBeFocused();
  await expect(history).toHaveAttribute("aria-selected", "true");
  panel = page.getByRole("tabpanel", { name: "History", exact: true });
  await expect(panel).toBeVisible();
  expect(await history.getAttribute("aria-controls")).toBe(
    await panel.getAttribute("id"),
  );
  await history.press("Home");
  await expect(people).toBeFocused();
  await expect(people).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("tabpanel", { name: "People", exact: true }),
  ).toBeVisible();
});
