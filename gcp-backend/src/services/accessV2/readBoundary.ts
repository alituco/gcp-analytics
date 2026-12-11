import type { ModuleId } from "./manifest";
import { authorizeModuleOperation, hasPlatformAccess } from "./policy";
import { getAccessExecution } from "./runtime";

/** Narrow alternative to an administrative capability for already-classified
 * read/export operations. This never grants a capability or changes a role. */
export function canReadAccessModule(
  moduleId: ModuleId,
  brandKey: string,
): boolean {
  const execution = getAccessExecution();
  if (!execution || !execution.context || execution.operation.kind !== "module")
    return false;
  const { operation, context } = execution;
  if (
    operation.moduleId !== moduleId ||
    !["read", "export"].includes(operation.action)
  )
    return false;
  if (operation.brandKey !== undefined && operation.brandKey !== brandKey)
    return false;
  const permission = authorizeModuleOperation(context, {
    moduleId,
    action: operation.action,
    brandKey,
  });
  if (!permission.ok) return false;
  const definition = permission.value;
  if (
    definition.dataScope === "stores" ||
    definition.dataScope === "store_dates"
  ) {
    const scope = execution.scopes[brandKey];
    // These additional corporate modules have not implemented ownership-date
    // slicing. A future policy change cannot silently expose partial histories.
    if (
      !scope ||
      scope.windows.length === 0 ||
      scope.windows.some(
        (window) =>
          window.startDate !== null || window.endDateExclusive !== null,
      )
    )
      return false;
  }
  return true;
}

export function isAccessReportingContext(): boolean {
  const context = getAccessExecution()?.context;
  return (
    context !== undefined && context !== null && !hasPlatformAccess(context)
  );
}
