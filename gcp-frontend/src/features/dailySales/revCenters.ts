import revCenterMappingData from "./data/revCenterMapping.json";

const REV_CENTER_NAME_BY_ID = revCenterMappingData.mapping as Record<
  string,
  string
>;
const REV_CENTER_GROUP_ID_BY_ID: Record<string, string> = {
  "7": "2",
};
const DISPLAY_REV_CENTER_IDS = new Set([
  "1",
  "2",
  "3",
  "5",
  "8",
  "777780",
  "777782",
  "777784",
  "7777851",
  "7777852",
  "777788",
  "777789",
  "777791",
  "777794",
]);
const NO_DATA_REV_CENTER_ID = "no-data";

/**
 * Canonical colors keyed by rev center group ID (after grouping).
 * Used on the frontend to normalise colors regardless of what the backend sends.
 */
export const REV_CENTER_COLORS: Record<string, string> = {
  "1": "#10b981", // Dine-In          — green
  "2": "#ef4444", // TOGO             — red
  "3": "#1e40af", // Catering         — dark blue
  "5": "#f59e0b", // Phone To Go      — amber
  "8": "#8b5cf6", // Fundraising      — purple
  "777780": "#06b6d4", // OLO Delivery   — cyan
  "777782": "#0ea5e9", // OLO Dispatch   — sky
  "777784": "#3b82f6", // OLO Pickup     — blue
  "7777851": "#1d4ed8", // eZCater Delivery — blue
  "7777852": "#2563eb", // eZCater Pickup   — blue
  "777788": "#f97316", // UberEats       — orange
  "777789": "#ec4899", // DoorDash       — pink
  "777791": "#14b8a6", // Grubhub        — teal
  "777794": "#a855f7", // PostMates      — violet
  [NO_DATA_REV_CENTER_ID]: "#6b7280",
};

export function getRevCenterColor(revCenterId?: string | null): string {
  const groupId = getRevCenterGroupId(revCenterId);
  return (groupId && REV_CENTER_COLORS[groupId]) ?? "#6b7280";
}

export function getRevCenterGroupId(
  revCenterId?: string | null,
): string | null {
  const normalizedId = String(revCenterId ?? "").trim();

  if (!normalizedId || normalizedId.toLowerCase() === "unknown") {
    return NO_DATA_REV_CENTER_ID;
  }

  const groupedId = REV_CENTER_GROUP_ID_BY_ID[normalizedId] ?? normalizedId;
  return DISPLAY_REV_CENTER_IDS.has(groupedId)
    ? groupedId
    : NO_DATA_REV_CENTER_ID;
}

export function getRevCenterName(revCenterId?: string | null): string | null {
  const groupedId = getRevCenterGroupId(revCenterId);

  if (!groupedId) {
    return null;
  }

  if (groupedId === NO_DATA_REV_CENTER_ID) {
    return "No Data";
  }

  return REV_CENTER_NAME_BY_ID[groupedId] ?? null;
}

export function shouldDisplayRevCenter(revCenterId?: string | null): boolean {
  return Boolean(getRevCenterGroupId(revCenterId));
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
