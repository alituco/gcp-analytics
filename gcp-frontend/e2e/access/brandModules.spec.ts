import { test, expect, login } from "./fixtures";

test("one brand module setting controls franchisee reporting while access screens stay task-focused", async ({
  page,
}, info) => {
  await login(page, "franchiseeplatform");
  await page.goto("/app/access");
  await expect(
    page.getByRole("tab", { name: "People", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByLabel("Manage a person", { exact: true }),
  ).not.toBeVisible();
  await expect(
    page.getByText("Approved franchisee modules", { exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("people-default.png"),
    animations: "disabled",
  });
  await page.getByRole("tab", { name: "Franchisees", exact: true }).click();
  await page
    .getByRole("button", { name: /Preview Valley Restaurants/ })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "Preview Valley Restaurants",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "owner@access-preview.example.invalid" }),
  ).toBeVisible();
  await expect(page.locator("#team-add-person")).toHaveCount(0);
  await expect(page.locator("#team-invite-email")).toHaveCount(0);
  await expect(
    page.getByRole("table", { name: "Franchisee store roster" }),
  ).not.toBeVisible();
  await page.screenshot({
    path: info.outputPath("franchisee-team-simplified.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.screenshot({
    path: info.outputPath("franchisee-team-mobile.png"),
    animations: "disabled",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.getByRole("tab", { name: "People", exact: true }).click();
  await expect(page.locator("#staff-invite-email")).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("people-simplified.png"),
    animations: "disabled",
  });
  await page.getByRole("tab", { name: "Brand reports", exact: true }).click();
  const table = page.getByRole("table", { name: "Brand module availability" });
  const daily = table.getByLabel("Synthetic Rusty · Daily Sales", {
    exact: true,
  });
  await expect(daily).toBeChecked();
  await expect(
    table.getByLabel("Synthetic Dunn · Daily Sales", { exact: true }),
  ).toBeChecked();
  await expect(
    table.getByLabel("Synthetic Rusty · Dunn Hot / Cold Analysis", {
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Save modules", exact: true }),
  ).toBeDisabled();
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
      path: info.outputPath(`brand-modules-${width}.png`),
      animations: "disabled",
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const original = (
    await (await page.request.get("/api/access/admin/overview")).json()
  ).brandModules;
  let changed = false;
  const save = async () => {
    await page
      .getByRole("button", { name: "Save modules", exact: true })
      .click();
    const modal = page.getByRole("dialog");
    await expect(
      modal.getByText(/Applies to every franchisee of these brands/),
    ).toBeVisible();
    await modal
      .getByLabel("Reason for this change")
      .fill("Synthetic brand-wide availability test");
    const saved = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/access/admin/brand-modules" &&
        r.request().method() === "PUT",
    );
    await modal
      .getByRole("button", { name: "Confirm change", exact: true })
      .click();
    expect((await saved).status()).toBe(200);
    await expect(modal).not.toBeVisible();
  };
  try {
    await daily.uncheck();
    await save();
    changed = true;
    await expect(daily).not.toBeChecked();
    const state = (
      await (await page.request.get("/api/access/admin/overview")).json()
    ).brandModules;
    expect(
      state.approvals.find(
        (r: { brand_key: string; module_id: string }) =>
          r.brand_key === "rusty_taco" && r.module_id === "daily-sales",
      ).enabled,
    ).toBe(false);
    expect(
      state.approvals.find(
        (r: { brand_key: string; module_id: string }) =>
          r.brand_key === "dunn_brothers" && r.module_id === "daily-sales",
      ).enabled,
    ).toBe(true);
    await page.getByRole("tab", { name: "Franchisees", exact: true }).click();
    await page
      .getByRole("button", { name: /Preview Valley Restaurants/ })
      .click();
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    const add = page.getByRole("dialog", {
      name: "Invite someone",
      exact: true,
    });
    await expect(
      add.getByRole("button", { name: "Daily Sales", exact: true }),
    ).toHaveCount(0);
    await expect(
      add.getByRole("button", { name: "Weekly Sales", exact: true }),
    ).toBeVisible();
    await add.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("tab", { name: "Brand reports", exact: true }).click();
    await daily.check();
    await save();
    changed = false;
    await page.getByRole("tab", { name: "Franchisees", exact: true }).click();
    await page
      .getByRole("button", { name: /Preview Valley Restaurants/ })
      .click();
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    const restoredInvite = page.getByRole("dialog", {
      name: "Invite someone",
      exact: true,
    });
    await expect(
      restoredInvite.getByRole("button", { name: "Daily Sales", exact: true }),
    ).toBeVisible();
    await restoredInvite
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
  } finally {
    if (changed) {
      const current = (
        await (await page.request.get("/api/access/admin/overview")).json()
      ).brandModules;
      const restored = await page.request.put(
        "/api/access/admin/brand-modules",
        {
          headers: { Origin: new URL(page.url()).origin },
          data: {
            expectedRevision: current.revision,
            reason: "Restore synthetic brand fixture",
            approvals: original.approvals.map(
              (r: {
                brand_key: string;
                module_id: string;
                enabled: boolean;
              }) => ({
                brandKey: r.brand_key,
                moduleId: r.module_id,
                enabled: r.enabled,
              }),
            ),
          },
        },
      );
      expect(restored.status()).toBe(200);
    }
  }
});
