import type { ComponentType } from "react";

import type { UseRequireAuthOptions } from "@/src/lib/auth/useRequireAuth";
import type { AnalyticsModuleId } from "@/src/config/analyticsRegistry";
import type { AnalyticsBrand } from "@/src/lib/api/analyticsBrands";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";

export type AppLayoutName = "ContentLayout" | "Authenticationlayout";

export type AppPageComponent = ComponentType & {
  layout?: AppLayoutName;
};

type CreateAuthenticatedPageOptions = {
  auth?: UseRequireAuthOptions;
  moduleId?: AnalyticsModuleId;
  moduleBrand?: AnalyticsBrand;
  displayName?: string;
  layout?: AppLayoutName;
};

export function createAuthenticatedPage(
  Dashboard: ComponentType,
  options: CreateAuthenticatedPageOptions = {},
): AppPageComponent {
  const {
    auth,
    moduleId,
    moduleBrand,
    displayName,
    layout = "ContentLayout",
  } = options;

  const Page: AppPageComponent = () => {
    const { checking } = useRequireAnalyticsModule(moduleId, {
      ...auth,
      brandOverride: moduleBrand,
    });
    if (checking) return null;

    return <Dashboard />;
  };

  const dashboardName =
    Dashboard.displayName ?? Dashboard.name ?? "Authenticated";

  Page.displayName = displayName ?? `${dashboardName}Page`;
  Page.layout = layout;

  return Page;
}
