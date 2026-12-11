import { test, expect, login } from "./fixtures";

test("corporate viewers cannot discover or open SiteZeus or retrieve its API data", async ({
  page,
}) => {
  await login(page, "corporate");
  await page.goto("/app/analytics?brand=rusty_taco");
  await expect(
    page.getByRole("heading", { name: "Reports", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /SiteZeus Site Analytics/ }),
  ).toHaveCount(0);
  expect((await page.request.get("/api/rusty/site-zeus")).status()).toBe(403);
  await page.goto("/app/analytics/site-zeus");
  await expect(page).toHaveURL(/\/app\/analytics(?:\?.*)?$/);
  await expect(
    page.getByRole("heading", { name: "Reports", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /SiteZeus Site Analytics/ }),
  ).toHaveCount(0);
});

test("platform administrators retain SiteZeus navigation and API access", async ({
  page,
}) => {
  await login(page, "franchiseeplatform");
  await page.goto("/app/analytics?brand=rusty_taco");
  const card = page.getByRole("link", { name: /SiteZeus Site Analytics/ });
  await expect(card.getByText("Beta", { exact: true })).toBeVisible();
  const response = await page.request.get("/api/rusty/site-zeus");
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("private, no-store");
});
