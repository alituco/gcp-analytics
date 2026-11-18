import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures";
import { syntheticBrowserDatabase } from "./database";
import { frontendOrigin } from "./ports";

const ridge = "Preview Ridge Restaurants";
const email = (name: string) => `${name}@access-preview.example.invalid`;

async function confirmReview(page: Page, path: string) {
  const modal = page.getByRole("dialog");
  await modal
    .getByLabel("Reason for this change")
    .fill("Synthetic franchisee workflow verification");
  const response = page.waitForResponse(
    (result) =>
      new URL(result.url()).pathname === path &&
      result.request().method() !== "GET",
  );
  await modal
    .getByRole("button", { name: "Confirm change", exact: true })
    .click();
  expect((await response).status()).toBe(200);
  await expect(modal).not.toBeVisible();
}

test("existing franchisee roster needs no setup; explicit grants distinguish future from selected stores", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(120_000);
  const db = await syntheticBrowserDatabase();
  const contexts = [];
  let newStoreId: number | undefined;
  try {
    const sourceId = Number(
      (
        await db.query("SELECT id FROM public.franchisees WHERE name=$1", [
          ridge,
        ])
      ).rows[0].id,
    );
    const countProfiles = async () =>
      Number(
        (
          await db.query(
            "SELECT count(*) FROM public.access_organizations WHERE legacy_franchisee_id=$1",
            [sourceId],
          )
        ).rows[0].count,
      );
    const countPeriods = async () =>
      Number(
        (
          await db.query(
            "SELECT count(*) FROM public.store_ownership_periods p JOIN public.stores s ON s.id=p.store_id WHERE s.owner_franchisee_id=$1",
            [sourceId],
          )
        ).rows[0].count,
      );
    expect(await countProfiles()).toBe(0);
    expect(await countPeriods()).toBe(0);
    // Separate synthetic actor keeps suites below the real per-account login
    // limit without disabling or relaxing application rate protection.
    await login(page, "franchiseeplatform");
    await page.goto("/app/access");
    await page.getByRole("tab", { name: "Franchisees", exact: true }).click();
    await expect(
      page.getByLabel("Search franchisees", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Preview Shared Reports/ }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Preview Transfer Destination/ }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Preview Reviewed Empty/ }),
    ).toHaveCount(1);
    // Inactive franchisees can be inspected, but their team cannot be changed.
    await page
      .getByRole("button", { name: /Preview Inactive Franchisee/ })
      .click();
    await expect(
      page.getByText(/Restore access before managing this team/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Invite", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: /All franchisees/ }).click();
    await page
      .getByRole("button", { name: /Preview Ridge Restaurants/ })
      .click();
    await page
      .locator("summary")
      .filter({ hasText: /^View stores/ })
      .click();
    const roster = page.getByRole("table", { name: "Franchisee store roster" });
    await expect(roster.getByRole("row")).toHaveCount(2);
    await expect(
      roster.getByText("Preview Ridge Central · 9004", { exact: true }),
    ).toBeVisible();
    await expect(
      roster.getByText("Currently assigned", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: /Create a business|Review business|Review settings|Confirm current owner/,
      }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Franchisee access status", { exact: true }),
    ).toHaveCount(0);
    expect(await countProfiles()).toBe(0);
    expect(await countPeriods()).toBe(0);
    await page.screenshot({
      path: info.outputPath("existing-franchisee-roster.png"),
      fullPage: false,
    });

    await expect(
      page.getByText("Approved franchisee modules", { exact: true }),
    ).toHaveCount(0);
    expect(await countProfiles()).toBe(0);

    for (const [name, mode] of [
      ["ridgeall", "all_eligible"],
      ["ridgeselected", "selected"],
    ] as const) {
      await page.getByRole("button", { name: "Invite", exact: true }).click();
      const modal = page.getByRole("dialog", {
        name: "Invite someone",
        exact: true,
      });
      await modal
        .getByRole("button", { name: "Existing account", exact: true })
        .click();
      await modal
        .getByRole("combobox", { name: "Person", exact: true })
        .selectOption({ label: email(name) });
      await expect(
        modal
          .getByRole("group", { name: "Role", exact: true })
          .getByRole("button", { name: /^Viewer / }),
      ).toHaveAttribute("aria-pressed", "true");
      if (mode === "all_eligible") {
        await modal
          .getByRole("switch", {
            name: "All stores, including new ones",
            exact: true,
          })
          .check();
      } else {
        await modal
          .getByRole("button", {
            name: "Preview Ridge Central 9004",
            exact: true,
          })
          .click();
      }
      await modal
        .getByRole("switch", {
          name: "All approved reports, including new ones",
          exact: true,
        })
        .check();
      await modal
        .getByLabel("Reason for this change")
        .fill("Synthetic franchisee workflow verification");
      const added = page.waitForResponse(
        (result) =>
          new URL(result.url()).pathname ===
            `/api/access/franchisees/${sourceId}/members` &&
          result.request().method() === "POST",
      );
      await modal
        .getByRole("button", { name: "Add person", exact: true })
        .click();
      expect((await added).status()).toBe(200);
      await expect(modal).not.toBeVisible();
      await expect(
        page.getByRole("row").filter({ hasText: email(name) }),
      ).toBeVisible();
    }

    // A new source assignment appears without any access-profile/ledger edit.
    newStoreId = Number(
      (
        await db.query(
          "INSERT INTO public.stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('9005','rusty_taco','Preview Ridge Future',$1) RETURNING id",
          [sourceId],
        )
      ).rows[0].id,
    );
    await db.query(
      "INSERT INTO public.report_delivery_selected_stores(config_id,store_id_num) SELECT id,9005 FROM public.report_delivery_configs WHERE brand_key='rusty_taco' AND report_key='plum_daily_sales'",
    );
    expect(
      Number(
        (
          await db.query(
            "SELECT count(*) FROM public.store_ownership_periods WHERE store_id=$1",
            [newStoreId],
          )
        ).rows[0].count,
      ),
    ).toBe(0);
    for (const [name, expectedKeys] of [
      ["ridgeall", ["9004", "9005"]],
      ["ridgeselected", ["9004"]],
    ] as const) {
      const context = await browser.newContext({ baseURL: frontendOrigin });
      contexts.push(context);
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === frontendOrigin
          ? route.continue()
          : route.abort(),
      );
      const account = await context.newPage();
      await login(account, name);
      const result = await account.request.get(
        "/api/stores?brand=rusty_taco&accessModule=daily-sales&rustyPlumChecklistOnly=true",
      );
      expect(result.status()).toBe(200);
      expect(
        (await result.json()).stores.map(
          (store: { store_key: string }) => store.store_key,
        ),
      ).toEqual(expectedKeys);
      await account.goto("/app/analytics/daily-sales");
      const picker = account.locator(".daily-sales-header__store-select");
      await expect(picker).toBeEnabled();
      await expect(picker.locator("option")).toHaveText([
        "All Stores",
        ...expectedKeys.map((key) =>
          key === "9004"
            ? "Preview Ridge Central (9004)"
            : "Preview Ridge Future (9005)",
        ),
      ]);
    }

    // Resume the admin workflow in the foreground after visiting both viewers.
    await page.bringToFront();
    await page
      .getByRole("button", { name: "Refresh access", exact: true })
      .click();
    const updatedStores = page.getByText("View stores · 2", { exact: true });
    await expect(updatedStores).toBeVisible();
    if (!(await roster.isVisible())) await updatedStores.click();
    await expect(
      roster.getByText("Preview Ridge Future · 9005", { exact: true }),
    ).toBeVisible();
    await page.getByText("Franchisee access status", { exact: true }).click();
    await page
      .getByRole("button", { name: "Suspend franchisee access", exact: true })
      .click();
    const profileId = (
      await db.query(
        "SELECT id FROM public.access_organizations WHERE legacy_franchisee_id=$1",
        [sourceId],
      )
    ).rows[0].id;
    await confirmReview(page, `/api/access/admin/organizations/${profileId}`);
    await expect(
      page.getByText(/Restore access before managing this team/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Invite", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: /All franchisees/ }).click();
    const suspendedFranchisee = page.getByRole("button", {
      name: /Preview Ridge Restaurants.*Suspended/,
    });
    await expect(suspendedFranchisee).toBeVisible();
    await suspendedFranchisee.click();
    await page.getByText("Franchisee access status", { exact: true }).click();
    await page
      .getByRole("button", { name: "Restore franchisee access", exact: true })
      .click();
    await confirmReview(page, `/api/access/admin/organizations/${profileId}`);
    await expect(
      page.getByRole("button", { name: "Invite", exact: true }),
    ).toBeVisible();
  } finally {
    for (const context of contexts) await context.close();
    if (newStoreId) {
      await db.query(
        "DELETE FROM public.report_delivery_selected_stores WHERE store_id_num=9005",
      );
      await db.query("DELETE FROM public.stores WHERE id=$1", [newStoreId]);
    }
    await db.end();
  }
});

test("advanced transfer targets an existing zero-store franchisee without an access-setup step", async ({
  page,
}) => {
  await login(page, "franchiseeplatform");
  await page.goto("/app/access");
  await page.getByRole("button", { name: /^More/ }).click();
  await page
    .getByRole("button", { name: "Store transfers & history", exact: true })
    .click();
  const store = page.getByLabel("Store", { exact: true });
  await store.selectOption(
    (await store
      .getByRole("option", { name: /Preview Valley Central · 9001/ })
      .getAttribute("value"))!,
  );
  await expect(
    page.getByRole("option", { name: "Confirm current owner", exact: true }),
  ).toHaveCount(0);
  await page
    .getByLabel("New franchisee", { exact: true })
    .selectOption({ label: "Preview Transfer Destination" });
  await page
    .getByLabel("Transfer business date", { exact: true })
    .fill("2026-11-01");
  await page
    .getByLabel("Ownership evidence", { exact: true })
    .fill("Synthetic draft only; no ownership change");
  await page
    .getByRole("button", { name: "Review ownership change", exact: true })
    .click();
  const modal = page.getByRole("dialog");
  await expect(
    modal.getByText("New franchisee: Preview Transfer Destination", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    modal.getByText(/former owner retains only its verified ownership dates/),
  ).toBeVisible();
  await modal.getByRole("button", { name: "Cancel", exact: true }).click();
});
