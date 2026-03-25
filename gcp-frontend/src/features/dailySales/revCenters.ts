import revCenterMappingData from "./data/revCenterMapping.json";

const REV_CENTER_NAME_BY_ID = revCenterMappingData.mapping as Record<
  string,
  string
>;
const REV_CENTER_GROUP_ID_BY_ID: Record<string, string> = {
  "7": "2",
};
const EXCLUDED_REV_CENTER_IDS = new Set(["11"]);

export function getRevCenterGroupId(
  revCenterId?: string | null,
): string | null {
  const normalizedId = String(revCenterId ?? "").trim();

  if (!normalizedId || normalizedId.toLowerCase() === "unknown") {
    return null;
  }

  return REV_CENTER_GROUP_ID_BY_ID[normalizedId] ?? normalizedId;
}

export function getRevCenterName(revCenterId?: string | null): string | null {
  const groupedId = getRevCenterGroupId(revCenterId);

  if (!groupedId) {
    return null;
  }

  return REV_CENTER_NAME_BY_ID[groupedId] ?? null;
}

export function shouldDisplayRevCenter(revCenterId?: string | null): boolean {
  const groupedId = getRevCenterGroupId(revCenterId);

  if (!groupedId) {
    return false;
  }

  if (EXCLUDED_REV_CENTER_IDS.has(groupedId)) {
    return false;
  }

  return Boolean(getRevCenterName(groupedId));
}

export function formatRevCenterLabel(
  revCenterId?: string | null,
  fallback = "Unknown",
): string {
  const groupedId = getRevCenterGroupId(revCenterId);

  if (!groupedId) {
    return fallback;
  }

  return getRevCenterName(groupedId) ?? `Rev Center ${groupedId}`;
}
