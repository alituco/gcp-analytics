import { test as base, expect, type Page } from "@playwright/test";
export { expect };
const email = (name: string) => `${name}@access-preview.example.invalid`;
const password = "AccessPreview!2026";
export const test = base.extend<{ syntheticPreview: void }>({
  syntheticPreview: [
    async ({ context, request, page }, use) => {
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
        new URL(route.request().url()).origin === "http://localhost:3040"
          ? route.continue()
          : route.abort(),
      );
      await use();
      expect(pageErrors, "No unhandled browser errors").toEqual([]);
    },
    { auto: true },
  ],
});
export async function login(page: Page, name: string, workspace: string) {
  await page.goto("/");
  await page.getByLabel("Email address").fill(email(name));
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.locator("#legacy-signin-form button[type=submit]").click();
  await expect(
    page.getByRole("heading", { name: "Choose a workspace" }),
  ).toBeVisible();
  await page.getByRole("button", { name: new RegExp(workspace) }).click();
  await expect(page.getByLabel("Business or workspace")).toBeVisible();
  await expect(
    page.getByLabel("Business or workspace").locator("option:checked"),
  ).toHaveText(workspace);
}
