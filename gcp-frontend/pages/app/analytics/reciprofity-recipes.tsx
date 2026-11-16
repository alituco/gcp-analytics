import { ReciprofityRecipeViewer } from "@/src/features/reciprofityRecipes";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import type { AppPageComponent } from "@/src/lib/pages/createAuthenticatedPage";

const RecipesPage: AppPageComponent = () => {
  const { checking, user } = useRequireAnalyticsModule("reciprofity-recipes", {
    brandOverride: "dunn_brothers",
    requiredBrand: "dunn_brothers",
    requiredCapability: "analytics.read",
    unauthorizedRedirect: "/app/analytics",
  });
  if (checking) return null;
  return (
    <ReciprofityRecipeViewer
      readOnly={Boolean(
        user?.access && user.access.selectedContext !== "platform",
      )}
    />
  );
};
RecipesPage.layout = "ContentLayout";
export default RecipesPage;
