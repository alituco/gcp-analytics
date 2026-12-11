import { test as base, expect, type Page } from "@playwright/test";
export { expect };
const email = (name: string) => `${name}@access-preview.example.invalid`;
const password = "AccessPreview!2026";
export const test = base.extend<{ syntheticPreview: void }>({
  syntheticPreview: [
    async ({ context, request, page, baseURL }, use) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      context.on("page", (opened) =>
        opened.on("pageerror", (error) => pageErrors.push(error.message)),
      );
      const config = await request.get("/api/auth/config");
      expect(config.headers()["x-access-preview"]).toBe(
        "synthetic-local-preview",
      );
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === baseURL
          ? route.continue()
          : route.abort(),
      );
      await use();
      expect(pageErrors, "No unhandled browser errors").toEqual([]);
    },
    { auto: true },
  ],
});
export async function login(page: Page, name: string, _business?: string) {
  await page.goto("/");
  await page.getByLabel("Email address").fill(email(name));
  await page.getByLabel("Password", { exact: true }).fill(password);
  const signedIn = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/login" &&
      response.request().method() === "POST",
  );
  await page.locator("#legacy-signin-form button[type=submit]").click();
  expect((await signedIn).status(), "Synthetic account sign-in succeeds").toBe(
    200,
  );
  await expect(page).toHaveURL(/\/app\//);
  await expect(
    page.getByRole("heading", { name: "Choose a workspace" }),
  ).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        sessionStorage.getItem("dashboard-access-context-v2"),
      ),
    )
    .toBe("account");
  await expect(page.getByLabel("Business or workspace")).toHaveCount(0);
  if (name === "platform") await page.goto("/app/access");
}
