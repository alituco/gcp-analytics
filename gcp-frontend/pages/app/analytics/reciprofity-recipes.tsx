import { ReciprofityRecipeViewer } from "@/src/features/reciprofityRecipes";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(ReciprofityRecipeViewer, {
  moduleId: "reciprofity-recipes",
  moduleBrand: "dunn_brothers",
  auth: {
    requiredBrand: "dunn_brothers",
    requiredCapability: "analytics.read",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "ReciprofityRecipesPage",
});
