import { expect, login, test } from "./fixtures";
import type {
  RecipeDefinition,
  RecipeLine,
} from "../../src/features/recipeCatalog/recipeEditorApi";

test("saving a child batch yield refreshes portion units and keeps the recipe draft", async ({
  page,
}) => {
  const combo = "00000000-0000-4000-8000-000000000001";
  const prep = "00000000-0000-4000-8000-000000000002";
  const name = "Fountain Drink - Regular";
  const original: RecipeLine = {
    ingredientId: null,
    subRecipeId: prep,
    targetName: name,
    quantity: 20,
    unit: "oz",
    sourceComponentId: "00000000-0000-4000-8000-000000000003",
  };
  let prepYield: number | null = null;
  let comboPreview: RecipeDefinition | null = null;

  await login(page, "franchiseeplatform");
  await page.route("**/api/recipe-catalog/mooyah/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/editor/options")) {
      return route.fulfill({
        json: {
          ingredients: [],
          preps: [
            {
              id: prep,
              name,
              portionUnit: prepYield === null ? null : "fl oz",
              batchVolumeFlOz: prepYield,
            },
          ],
          menuItems: [],
        },
      });
    }
    if (path.endsWith("/editor/preview")) {
      const { definition } = route.request().postDataJSON() as {
        definition: RecipeDefinition;
      };
      comboPreview = definition;
      const line = definition.lines[0];
      const cost = prepYield !== null && line.unit === "fl oz" ? 1 : null;
      return route.fulfill({
        json: {
          total: cost,
          knownSubtotal: cost,
          pendingCount: cost === null ? 1 : 0,
          lines: [
            {
              componentId: original.sourceComponentId,
              name,
              cost,
              knownSubtotal: cost,
              missingReason: prepYield === null ? "Batch yield needed" : null,
              portionReview:
                prepYield === null
                  ? { flagId: "prep_yield:" + prep, yieldUnit: "oz" }
                  : undefined,
            },
          ],
        },
      });
    }
    if (path.endsWith("/editor")) {
      const isCombo = path.includes(combo);
      return route.fulfill({
        json: {
          recipeId: isCombo ? combo : prep,
          revision: "current",
          history: [],
          impact: [],
          definition: {
            name: isCombo ? "Double Diablo Combo" : name,
            kind: isCombo ? "menu" : "prep",
            batchYieldOz: null,
            batchYieldFlOz: isCombo ? null : prepYield,
            lines: isCombo ? [original] : [],
          },
        },
      });
    }
    if (path.endsWith("/versions")) {
      const { definition } = route.request().postDataJSON() as {
        definition: RecipeDefinition;
      };
      prepYield = definition.batchYieldFlOz ?? null;
      return route.fulfill({ json: { recipeId: prep, revision: "saved" } });
    }
    return route.fulfill({ json: { flags: [], recipes: [], stores: [] } });
  });

  await page.goto(
    "/app/analytics/reciprofity-recipes?brand=mooyah&editRecipe=edit&recipeId=" +
      combo,
  );
  const recipeName = page.getByRole("textbox", { name: "Recipe name" });
  await recipeName.fill("Double Diablo Combo draft");
  await page.getByRole("button", { name: "Add batch yield" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Batch yield unit").selectOption("fl oz");
  await dialog.getByRole("spinbutton", { name: /Finished volume/ }).fill("22");
  await dialog.getByRole("button", { name: "Save yield" }).click();
  await expect(dialog).toHaveCount(0);
  expect(prepYield).toBe(22);
  await expect(recipeName).toHaveValue("Double Diablo Combo draft");

  const unit = page.getByRole("combobox", { name: name + " unit" });
  await expect(
    unit.getByRole("option", { name: "fl oz", exact: true }),
  ).toBeAttached();
  await expect(page.getByText(/Enter the portion in fl oz/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Use 20 fl oz/ })).toHaveCount(
    0,
  );
  await unit.selectOption("fl oz");
  const volume = page.getByRole("spinbutton", {
    name: name + " volume in fl oz",
  });
  await expect(volume).toHaveValue("");
  await volume.fill("20");
  await expect
    .poll(() => comboPreview)
    .toMatchObject({
      name: "Double Diablo Combo draft",
      lines: [{ subRecipeId: prep, quantity: 20, unit: "fl oz" }],
    });
  await expect(page.getByText("$1.00", { exact: true }).first()).toBeVisible();
});
