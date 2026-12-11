import { test, expect, type Page, type Route } from "@playwright/test";

// Isolated UI contracts: every API and external request is intercepted. These
// exercise real browser navigation, not Cognito enrollment or identity proof.
const firstToken = "A".repeat(43);
const secondToken = "B".repeat(43);
const pendingKey = "dashboard-pending-invitation";
const enrollmentId = "11111111-1111-4111-8111-111111111111";
const firstHint = "first***@access-preview.example.invalid";
const secondHint = "second***@access-preview.example.invalid";
const pageErrors = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page, baseURL }) => {
  const errors: string[] = [];
  pageErrors.set(page, errors);
  page.on("pageerror", (error) => errors.push(error.message));
  if (
    !baseURL ||
    !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname)
  )
    throw new Error("Invitation navigation tests require a loopback preview");
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL).origin)
      return route.abort("blockedbyclient");
    if (url.pathname === "/api/auth/me")
      return route.fulfill({ status: 401, json: {} });
    if (url.pathname.startsWith("/api/"))
      return route.fulfill({ status: 503, json: {} });
    return route.continue();
  });
});

test.afterEach(async ({ page }) => {
  expect(pageErrors.get(page)).toEqual([]);
});

function inspect(route: Route, existingAccount = false) {
  const token = route.request().postDataJSON().invitationToken;
  return route.fulfill({
    json: {
      existingAccount,
      currentAccount: null,
      emailHint: token === firstToken ? firstHint : secondHint,
    },
  });
}

async function assertCurrent(
  page: Page,
  token: string,
  hint: string,
  requestUrls: string[],
) {
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(page.getByText(hint, { exact: false })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue with Google", exact: true }),
  ).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), pendingKey),
  ).toBe(token);
  expect(
    requestUrls.some(
      (url) => url.includes(firstToken) || url.includes(secondToken),
    ),
  ).toBe(false);
}

test("bare invite accepts a same-document native hash navigation and survives reload", async ({
  page,
}) => {
  const requestUrls: string[] = [];
  page.on("request", (request) => requestUrls.push(request.url()));
  let inspections = 0;
  await page.route("**/api/access/invitations/inspect", (route) => {
    inspections++;
    return inspect(route);
  });
  await page.goto("/invite");
  await expect(
    page.getByText("Open the invitation link you received to continue."),
  ).toBeVisible();
  await page.evaluate(() => {
    (
      window as unknown as { invitationNavigationMarker: boolean }
    ).invitationNavigationMarker = true;
  });
  await page.goto(`/invite#token=${firstToken}`);
  await assertCurrent(page, firstToken, firstHint, requestUrls);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { invitationNavigationMarker?: boolean })
          .invitationNavigationMarker,
    ),
  ).toBe(true);
  await expect(
    page.getByText("Open the invitation link you received to continue."),
  ).toHaveCount(0);
  expect(inspections).toBe(1);
  await page.reload();
  await assertCurrent(page, firstToken, firstHint, requestUrls);
  expect(inspections).toBe(2);
});

test("a Next hash navigation replaces a pending invitation and ignores its delayed response", async ({
  page,
}) => {
  // Deliberately ignore abort for the old request: its eventual response must
  // still be rejected by the invitation identity check, not just by fetch.
  await page.addInitScript((firstToken) => {
    const fetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (
        String(input).endsWith("/invitations/inspect") &&
        String(init?.body).includes(firstToken)
      ) {
        const response = await fetch(input, { ...init, signal: undefined });
        await response.clone().json();
        (
          window as unknown as { oldInvitationResponseDelivered: boolean }
        ).oldInvitationResponseDelivered = true;
        return response;
      }
      return fetch(input, init);
    };
  }, firstToken);
  const requestUrls: string[] = [];
  page.on("request", (request) => requestUrls.push(request.url()));
  let oldRoute: Route | undefined;
  let inspections = 0;
  await page.route("**/api/access/invitations/inspect", (route) => {
    inspections++;
    if (route.request().postDataJSON().invitationToken === firstToken) {
      oldRoute = route;
      return;
    }
    return inspect(route);
  });
  await page.goto(`/invite#token=${firstToken}`);
  await expect.poll(() => Boolean(oldRoute)).toBe(true);
  // Next Link uses this same router path; native hashchange is covered above.
  await page.evaluate(async (href) => {
    const next = (
      window as unknown as {
        next: { router: { push: (href: string) => Promise<boolean> } };
      }
    ).next;
    await next.router.push(href);
  }, `/invite#token=${secondToken}`);
  await assertCurrent(page, secondToken, secondHint, requestUrls);
  await inspect(oldRoute!, true);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { oldInvitationResponseDelivered?: boolean })
            .oldInvitationResponseDelivered,
      ),
    )
    .toBe(true);
  await expect(page.getByText(firstHint, { exact: false })).toHaveCount(0);
  await assertCurrent(page, secondToken, secondHint, requestUrls);
  expect(inspections).toBe(2);
});

test("a new link clears password form values and a previous confirmation flow", async ({
  page,
}) => {
  const requestUrls: string[] = [];
  page.on("request", (request) => requestUrls.push(request.url()));
  await page.route("**/api/access/invitations/inspect", (route) =>
    inspect(route),
  );
  await page.route("**/api/access/enrollment/start", (route) =>
    route.fulfill({
      json: {
        status: "confirmation_required",
        enrollmentId,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    }),
  );
  await page.goto(`/invite#token=${firstToken}`);
  await page.getByLabel("Password", { exact: true }).fill("SyntheticOnly!2026");
  await page
    .getByLabel("Confirm password", { exact: true })
    .fill("SyntheticOnly!2026");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Verification code", { exact: true }).fill("123456");
  await page.goto(`/invite#token=${secondToken}`);
  await assertCurrent(page, secondToken, secondHint, requestUrls);
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(
    page.getByLabel("Confirm password", { exact: true }),
  ).toHaveValue("");
  await expect(
    page.getByLabel("Verification code", { exact: true }),
  ).toHaveCount(0);
});
