import type { AnalyticsModuleId } from "@/src/config/analyticsRegistry";
import {
  getAnalyticsModuleAccess,
  isDbacReportingProfile,
  type ModuleAccessContext,
} from "@/src/lib/auth/moduleAccess";

type MenuItem = {
  children?: MenuItem[];
  moduleId?: AnalyticsModuleId;
  path?: string;
  requiredCapability?: string;
  requiredAnyCapabilities?: string[];
  [key: string]: unknown;
};

function hasMenuCapabilities(
  item: MenuItem,
  capabilities: readonly string[],
): boolean {
  if (
    item.requiredCapability &&
    !capabilities.includes(item.requiredCapability)
  ) {
    return false;
  }
  return !(
    item.requiredAnyCapabilities &&
    item.requiredAnyCapabilities.length > 0 &&
    !item.requiredAnyCapabilities.some((capability) =>
      capabilities.includes(capability),
    )
  );
}

export function filterMenuItemsForAccess(
  items: readonly MenuItem[],
  context: ModuleAccessContext,
): MenuItem[] {
  return items.flatMap((item) => {
    if (
      isDbacReportingProfile(context) &&
      item.path &&
      !item.moduleId &&
      item.path !== "/app/analytics"
    )
      return [];
    if (item.adminOnly && context.role !== "admin") return [];
    if (!hasMenuCapabilities(item, context.capabilities)) return [];

    let nextItem: MenuItem = { ...item };
    if (item.moduleId) {
      const moduleAccess = getAnalyticsModuleAccess(item.moduleId, context);
      if (!moduleAccess.allowed) return [];
      nextItem = { ...nextItem, path: moduleAccess.href };
    }

    if (!Array.isArray(item.children)) return [nextItem];
    const children = filterMenuItemsForAccess(item.children, context);
    if (children.length === 0) return [];
    return [{ ...nextItem, children }];
  });
}
