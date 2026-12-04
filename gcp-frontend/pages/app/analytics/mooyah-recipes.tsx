import { useRouter } from "next/router";
import { useEffect } from "react";

import RecipeSkeleton from "@/src/features/recipeCatalog/RecipeSkeleton";
import { RECIPE_VIEWER_PATH } from "@/src/features/recipeCatalog/brandViewerState";

export default function MooyahRecipesRedirect() {
  const router = useRouter();
  useEffect(() => {
    if (!router.isReady) return;
    void router.replace({
      pathname: RECIPE_VIEWER_PATH,
      query: { ...router.query, brand: "mooyah" },
    });
  }, [router]);
  return <RecipeSkeleton variant="list" label="Loading recipes" />;
}

MooyahRecipesRedirect.layout = "ContentLayout";
