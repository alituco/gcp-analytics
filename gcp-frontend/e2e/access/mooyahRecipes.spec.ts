import { expect, test } from "@playwright/test";

const viewer = {
  id: 1,
  email: "recipe-viewer@example.invalid",
  role: "viewer",
  accessProfile: "standard",
  accessibleBrands: ["mooyah"],
  recipeCatalogBrands: ["mooyah"],
  capabilities: ["analytics.read", "mooyah.recipes.manage"],
  access: {
    version: 2,
    contexts: [
      {
        kind: "staff",
        key: "staff",
        role: "corporate_viewer",
        label: "Corporate reporting",
      },
    ],
    selectedContext: "account",
    effectiveModulesByBrand: { mooyah: ["reciprofity-recipes"] },
    canManagePlatform: false,
    canManageTeam: false,
  },
};
const recipeId = "00000000-0000-4000-8000-000000000001";
const ingredientId = "00000000-0000-4000-8000-000000000002";
const productId = "00000000-0000-4000-8000-000000000003";
const ingredient = {
  ingredientId,
  name: "Preview patty",
  sourceId: "101",
  baseUnit: "ea",
};
const source = { system: "workbook", fileName: null, importedAt: null };
const recipe = {
  recipeId,
  name: "Preview burger",
  recipeType: "menu",
  sourceId: "1",
  source,
  componentCount: 1,
  components: [
    {
      componentId: "line",
      position: 1,
      quantity: "1",
      unit: "ea",
      componentType: "ingredient",
      ingredient,
    },
  ],
};
const cost = {
  complete: true,
  total: 2.5,
  knownSubtotal: 2.5,
  pricedInputs: 1,
  missing: [],
};
const history = {
  basis: "latest_available_purchase_prices",
  scope: "listed_recipe_inputs",
  stores: ["123"],
  histories: [
    {
      storeId: null,
      summary: {
        ...cost,
        requiredInputs: 1,
        lines: [],
        componentCosts: [{ componentId: "line", complete: true, cost: 2.5 }],
      },
      months: [{ ...cost, month: "2026-10", asOf: "2026-10-31" }],
    },
  ],
};

test("a MOOYAH corporate recipe grant covers recipe editing, costs, ingredients and flag answers without sales or administrative tools", async ({
  page,
}) => {
  const forbidden: string[] = [];
  const measurements: unknown[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (/\/sales(?:\/|$)|\/product-matches|\/admin\/itrade/.test(path))
      forbidden.push(path);
    if (path === "/api/auth/me")
      return route.fulfill({ json: { user: viewer } });
    if (!path.startsWith("/api/recipe-catalog/mooyah/"))
      return route.fulfill({ json: {} });
    if (path.endsWith("/pricing-revision"))
      return route.fulfill({ json: { revision: "current" } });
    if (path.endsWith("/recipes"))
      return route.fulfill({
        json: { recipes: [recipe], total: 1, canEdit: true },
      });
    if (path.endsWith("/recipes/" + recipeId))
      return route.fulfill({
        json: { recipe: { ...recipe, currentCosts: history }, canEdit: true },
      });
    if (path.endsWith("/cost-history"))
      return route.fulfill({ json: { history } });
    if (path.endsWith("/ingredients/" + ingredientId))
      return route.fulfill({
        json: {
          ingredient: { ...ingredient, source, usedIn: [recipe], products: [] },
        },
      });
    if (path.endsWith("/editor/options"))
      return route.fulfill({
        json: {
          ingredients: [{ id: ingredientId, name: ingredient.name }],
          preps: [],
          menuItems: [],
        },
      });
    if (path.endsWith("/editor"))
      return route.fulfill({
        json: {
          recipeId,
          revision: "current",
          impact: [],
          history: [],
          definition: {
            name: recipe.name,
            kind: "menu",
            batchYieldOz: null,
            lines: [
              {
                ingredientId,
                subRecipeId: null,
                quantity: 1,
                unit: "ea",
                sourceComponentId: "line",
              },
            ],
          },
        },
      });
    if (path.endsWith("/editor/preview"))
      return route.fulfill({
        json: {
          ...cost,
          pendingCount: 0,
          lines: [{ ...cost, componentId: "line", cost: 2.5 }],
        },
      });
    if (path.endsWith("/flags"))
      return route.fulfill({
        json: {
          asOf: url.searchParams.get("effectiveDate"),
          canReview: true,
          servingGroups: [],
          flags: measurements.length
            ? []
            : [
                {
                  id: "product_measurement:" + productId,
                  kind: "product_measurement",
                  recipeId,
                  ingredientId,
                  productId,
                  recipeName: recipe.name,
                  recipeSource: {
                    id: recipeId,
                    kind: "menu",
                    name: recipe.name,
                  },
                  targetName: ingredient.name,
                  targetSource: {
                    id: ingredientId,
                    kind: "ingredient",
                    name: ingredient.name,
                  },
                  allowedUnits: ["oz"],
                  purchaseUnit: "each",
                  question: "How much does each patty weigh?",
                  prepInputs: [],
                  relatedRecipes: [],
                },
              ],
        },
      });
    if (path.endsWith("/editor/measurements")) {
      measurements.push(route.request().postDataJSON());
      return route.fulfill({ json: { saved: true } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto("/app/analytics");
  const cards = page.locator("a.analytics-home-card");
  await expect(cards).toHaveCount(1);
  await expect(cards).toHaveAttribute(
    "href",
    "/app/analytics/reciprofity-recipes?brand=mooyah",
  );
  await cards.click();
  const name = page.getByRole("textbox", { name: "Recipe name" });
  await page.getByRole("button", { name: /New recipe/ }).click();
  await expect(name).toHaveValue("");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: recipe.name }).click();
  await expect(page.getByRole("row", { name: /Preview patty/ })).toContainText(
    "$2.50",
  );
  await expect(
    page.getByRole("navigation", { name: "Recipe detail" }).getByRole("button"),
  ).toHaveText(["What’s in it", "Cost over time"]);
  await page.getByRole("button", { name: ingredient.name }).click();
  await expect(
    page.getByRole("dialog", { name: ingredient.name }),
  ).toContainText("Purchase history");
  await page.getByRole("button", { name: "Close details" }).click();
  await page.getByRole("button", { name: "Cost over time" }).click();
  await expect(page.getByRole("row", { name: /Oct 2026/ })).toContainText(
    "$2.50",
  );
  await page.getByRole("button", { name: "Duplicate" }).click();
  await expect(name).toHaveValue(recipe.name + " (copy)");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await expect(name).toHaveValue(recipe.name);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: /All recipes/ }).click();
  await page.getByRole("link", { name: "Flags", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Weight per item" }).fill("4");
  await page.getByRole("button", { name: "Save measurement" }).click();
  await expect(
    page.getByRole("heading", { name: "No open flags" }),
  ).toBeVisible();
  expect(measurements).toMatchObject([
    { ingredientId, productId, weightOz: 4 },
  ]);
  expect(forbidden).toEqual([]);
});

test("a staff invitation can assign MOOYAH Recipes without sales or admin grants", async ({
  page,
}) => {
  const moduleId = "reciprofity-recipes";
  const definition = {
    corporateEligible: true,
    corporateEligibleByBrand: { mooyah: "selected" },
    readiness: { mooyah: "ready" },
    actions: ["read", "export"],
  };
  const invites: unknown[] = [];
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me")
      return route.fulfill({
        json: {
          user: {
            ...viewer,
            access: { ...viewer.access, canManagePlatform: true },
          },
        },
      });
    if (path === "/api/access/admin/overview")
      return route.fulfill({
        json: {
          users: [],
          franchisees: [],
          brands: [{ brand_key: "mooyah", display_name: "MOOYAH" }],
          modules: {
            [moduleId]: {
              ...definition,
              actions: [
                ...definition.actions,
                "recipes.manage",
                "mapping.update",
              ],
            },
            "daily-sales": definition,
            "daily-reports": { ...definition, corporateEligible: false },
          },
        },
      });
    if (path === "/api/access/admin/invitations")
      invites.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto("/app/access");
  await page.getByRole("button", { name: /Invite person/ }).click();
  const form = page.getByRole("dialog", { name: "Invite person" });
  await form.getByRole("button", { name: /Corporate staff/ }).click();
  await form
    .getByLabel("Email", { exact: true })
    .fill("new-viewer@example.invalid");
  await form.getByLabel("MOOYAH", { exact: true }).check();
  const recipes = form.getByLabel("Recipes", { exact: true });
  await expect(recipes).not.toBeChecked();
  await recipes.check();
  await expect(form).toContainText("resolve all recipe flags");
  await expect(form.getByLabel("Daily Sales")).not.toBeChecked();
  await expect(form.getByLabel("Daily Reports")).toHaveCount(0);
  await form
    .getByLabel("Reason for this change")
    .fill("Synthetic recipe access");
  await form.getByRole("button", { name: "Create invitation" }).click();
  await expect(form).not.toBeVisible();
  expect(invites).toMatchObject([
    {
      profileKind: "corporate_viewer",
      brandMode: "selected",
      brandKeys: ["mooyah"],
      moduleGrants: [
        { moduleId, action: "read" },
        { moduleId, action: "export" },
      ],
      dbacAccess: null,
    },
  ]);
});
