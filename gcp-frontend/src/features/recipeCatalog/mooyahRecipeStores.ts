import type { MooyahReportStore } from "../dailyReports/mooyahStoreSettingsApi";

export function purchasingStoreNumber(id: string) {
  const number = /^(\d+)(?::|$)/.exec(id)?.[1];
  return number ? Number(number) : null;
}

export function mooyahRecipeStores(
  roster: MooyahReportStore[],
  purchasingIds: string[],
  selectedId?: string | null,
) {
  const ids = new Map<number, string>();
  for (const id of purchasingIds) {
    const number = purchasingStoreNumber(id);
    if (number !== null && !ids.has(number)) ids.set(number, id);
  }
  if (selectedId) {
    const number = purchasingStoreNumber(selectedId);
    if (number !== null) ids.set(number, selectedId);
  }
  return roster
    .filter((store) => store.included)
    .map((store) => ({
      locationId: ids.get(store.storeIdNum) ?? store.storeKey,
      name: `${store.displayName} (${store.storeKey})`,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
