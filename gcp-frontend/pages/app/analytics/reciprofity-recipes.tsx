import BrandRecipeViewer from "@/src/features/recipeCatalog/BrandRecipeViewer";
import type { AppPageComponent } from "@/src/lib/pages/createAuthenticatedPage";

const RecipeViewerPage: AppPageComponent = BrandRecipeViewer;
RecipeViewerPage.layout = "ContentLayout";

export default RecipeViewerPage;
