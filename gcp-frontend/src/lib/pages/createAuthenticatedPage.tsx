import type { ComponentType } from "react";

import {
  useRequireAuth,
  type UseRequireAuthOptions,
} from "@/src/lib/auth/useRequireAuth";

export type AppLayoutName = "ContentLayout" | "Authenticationlayout";

export type AppPageComponent = ComponentType & {
  layout?: AppLayoutName;
};

type CreateAuthenticatedPageOptions = {
  auth?: UseRequireAuthOptions;
  displayName?: string;
  layout?: AppLayoutName;
};

export function createAuthenticatedPage(
  Dashboard: ComponentType,
  options: CreateAuthenticatedPageOptions = {},
): AppPageComponent {
  const { auth, displayName, layout = "ContentLayout" } = options;

  const Page: AppPageComponent = () => {
    const { checking } = useRequireAuth(auth);
    if (checking) return null;

    return <Dashboard />;
  };

  const dashboardName =
    Dashboard.displayName ?? Dashboard.name ?? "Authenticated";

  Page.displayName = displayName ?? `${dashboardName}Page`;
  Page.layout = layout;

  return Page;
}
