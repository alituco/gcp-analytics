import { expect, test, type Page } from "@playwright/test";

// No account or report data comes from a backend in these startup tests.
// Every API request is fulfilled below, in a fresh browser context per test.
const asOf = "2026-11-15";
const user = {
  id: 184,
  email: "report-viewer@example.invalid",
  role: "viewer",
  accessibleBrands: ["dunn_brothers"],
  capabilities: [],
  accessProfile: "standard",
  access: {
    version: 2,
    contexts: [],
    selectedContext: "account",
    effectiveModulesByBrand: {
      dunn_brothers: [
        "daily-sales",
        "weekly-sales",
        "hourly-sales",
        "dunn-hot-cold-analysis",
      ],
    },
    canManagePlatform: false,
    canManageTeam: true,
    managementOrganizations: [],
  },
};

const weeklyStore = {
  storeId: "1",
  storeName: "Synthetic Dunn store",
  type: "corporate",
  franchisee_name: "Synthetic franchisee",
  region: "Test",
  salesBand: "$0-25K",
  geography: "Test",
  state: "MN",
  city: "Test",
  latitude: 0,
  longitude: 0,
  weeklySales: 100,
  lastYearWeeklySales: 100,
  yesterdaySales: 10,
  salesChangePercent: 0,
  weeklyTraffic: 10,
  yesterdayTraffic: 1,
  trafficChangePercent: 0,
  isComp: true,
  tags: [],
  weeklyHistory: [],
};

const payloads: Record<string, unknown> = {
  "/api/stores": {
    stores: [
      {
        id: 1,
        store_key: "1",
        brand_key: "dunn_brothers",
        display_name: "Synthetic Dunn store",
        owner_franchisee_id: 1,
        is_active: true,
        comp: true,
      },
    ],
  },
  "/api/dunn/weekly-stores": {
    brand: "dunn_brothers",
    weekStart: "2026-11-09",
    weekEnd: asOf,
    stores: [weeklyStore],
  },
  "/api/dunn/weekly-summary": { asOf, weeks: 12, weeklyData: [] },
  "/api/dunn/weekly-channel-mix": { asOf, channels: [] },
  "/api/dunn/kpis": { kpis: [] },
  "/api/dunn/daily-trend": { dailyTrend: [] },
  "/api/dunn/time-horizons": { timeHorizons: [] },
  "/api/dunn/leaderboard": { topPerformers: [], bottomPerformers: [] },
  "/api/dunn/sales-channels": { salesChannels: [] },
  "/api/dunn/segments": { segments: [] },
  "/api/dunn/daypart-sales": { daypartSales: [] },
  "/api/dunn/hot-cold-analysis": {
    stores: [],
    availableWeeks: [],
    weeklyTrend: [],
    availablePeriods: [],
    periods: [],
    items: [],
    storeBreakdown: [],
    unclassifiedItems: [],
  },
};

async function mockReportRequests(page: Page, acting: boolean) {
  const requests: URL[] = [];
  const unknown: string[] = [];
  const errors: string[] = [];
  let authFailure: "unavailable" | "malformed" | undefined;
  page.on("pageerror", (error) => errors.push(error.message));
  if (acting) {
    await page.addInitScript(() => {
      sessionStorage.setItem("dashboard-act-as-user-v1", "184");
    });
  }
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (url.pathname === "/api/auth/me" && authFailure) {
      await route.fulfill(
        authFailure === "unavailable"
          ? { status: 503, json: { error: "Authentication unavailable" } }
          : { json: { user: { ...user, access: { version: 2 } } } },
      );
      return;
    }
    const payload =
      url.pathname === "/api/auth/me"
        ? {
            user: {
              ...user,
              ...(acting
                ? {
                    impersonation: {
                      active: true,
                      mode: "full",
                      targetUserId: 184,
                      actor: {
                        id: 1,
                        email: "admin@example.invalid",
                        displayName: "Synthetic admin",
                      },
                    },
                  }
                : {}),
            },
          }
        : payloads[url.pathname];
    if (payload === undefined) unknown.push(url.pathname);
    // Make concurrent consumers overlap without relying on machine speed.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.fulfill({ json: payload ?? {} });
  });
  return {
    requests,
    unknown,
    errors,
    failAuth: (failure: "unavailable" | "malformed") => {
      authFailure = failure;
    },
  };
}

for (const acting of [false, true]) {
  for (const slug of [
    "daily-sales",
    "weekly-sales",
    "dunn-hot-cold-analysis",
  ]) {
    test(`${slug} has one account check and one initial report load (${acting ? "switched" : "direct"})`, async ({
      page,
    }) => {
      const evidence = await mockReportRequests(page, acting);
      await page.goto(`/app/analytics/${slug}`, { waitUntil: "networkidle" });
      await expect(page).toHaveURL(new RegExp(`/app/analytics/${slug}$`));
      expect(evidence.unknown).toEqual([]);
      expect(evidence.errors).toEqual([]);
      const count = (path: string) =>
        evidence.requests.filter((request) => request.pathname === path).length;
      expect(count("/api/auth/me")).toBe(1);
      if (slug === "daily-sales") {
        expect(count("/api/stores")).toBe(1);
        for (const widget of [
          "kpis",
          "daily-trend",
          "time-horizons",
          "leaderboard",
          "sales-channels",
          "segments",
          "daypart-sales",
        ]) {
          expect(count(`/api/dunn/${widget}`)).toBe(1);
        }
      } else if (slug === "weekly-sales") {
        expect(count("/api/dunn/weekly-stores")).toBe(1);
        expect(count("/api/dunn/weekly-summary")).toBe(1);
        expect(count("/api/dunn/weekly-channel-mix")).toBe(1);
        const summary = evidence.requests.find(
          (request) => request.pathname === "/api/dunn/weekly-summary",
        )!;
        expect(summary.searchParams.get("asOf")).toBe(asOf);
        expect(summary.searchParams.get("storeIds")).toBe("1");
      } else {
        expect(count("/api/dunn/hot-cold-analysis")).toBe(1);
      }
    });
  }
}

for (const [slug, endpoint] of [
  ["daily-sales", "/api/dunn/kpis"],
  ["weekly-sales", "/api/dunn/weekly-summary"],
  ["dunn-hot-cold-analysis", "/api/dunn/hot-cold-analysis"],
]) {
  test(`${slug} cancels unfinished report requests when leaving the page`, async ({
    page,
  }) => {
    const evidence = await mockReportRequests(page, false);
    let release!: () => void;
    let started!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    await page.route(`**${endpoint}?*`, async (route) => {
      started();
      await held;
      await route.fulfill({ json: payloads[endpoint] });
    });
    try {
      await page.goto(`/app/analytics/${slug}`, {
        waitUntil: "domcontentloaded",
      });
      await requested;
      const documentStartedAt = await page.evaluate(
        () => performance.timeOrigin,
      );
      const aborted = page.waitForEvent("requestfailed", {
        predicate: (request) => new URL(request.url()).pathname === endpoint,
        timeout: 5_000,
      });
      const [request] = await Promise.all([
        aborted,
        page
          .getByRole("link", { name: "Gala Capital Partners", exact: true })
          .click(),
      ]);
      expect(request.failure()?.errorText).toContain("ERR_ABORTED");
      await expect(page).toHaveURL(/\/app\/analytics$/);
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(
        documentStartedAt,
      );
      expect(evidence.errors).toEqual([]);
    } finally {
      release();
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}

for (const failure of ["unavailable", "malformed"] as const) {
  test(`a later ${failure} account check clears existing team navigation`, async ({
    page,
  }) => {
    const evidence = await mockReportRequests(page, false);
    await page.goto("/app/analytics/daily-sales", { waitUntil: "networkidle" });
    await expect(
      page.getByRole("link", { name: "Manage team", exact: true }),
    ).toBeVisible();
    evidence.failAuth(failure);
    await page
      .getByRole("link", { name: "Gala Capital Partners", exact: true })
      .click();
    await expect
      .poll(
        () =>
          evidence.requests.filter((url) => url.pathname === "/api/auth/me")
            .length,
      )
      .toBe(2);
    await expect(
      page.getByRole("link", { name: "Manage team", exact: true }),
    ).toHaveCount(0);
    expect(evidence.errors).toEqual([]);
  });
}
