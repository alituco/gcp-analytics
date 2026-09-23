export function canManageDunnHotColdData(
  role: string | undefined,
  capabilities: readonly string[],
): boolean {
  return (
    role?.trim().toLowerCase() === "admin" &&
    capabilities.includes("dunn.plum.admin")
  );
}
