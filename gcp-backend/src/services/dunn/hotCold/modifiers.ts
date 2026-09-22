/** Exact POS modifier labels that resolve a variable beverage temperature. */
export const DUNN_HOT_MODIFIER_NAMES = [
  "hot/steamed",
  "hot / steamed",
  "hotorsteamed",
] as const;

export const DUNN_COLD_MODIFIER_NAMES = ["iced"] as const;

/** Exact administrative POS items that are known not to be beverages. */
export const DUNN_KNOWN_NON_BEVERAGE_ITEMS = [
  { itemId: "3272", itemName: "giftcardactivate" },
  { itemId: "3275", itemName: "giftcardaddvalue" },
] as const;

const HOT_MODIFIER_NAMES = new Set<string>(DUNN_HOT_MODIFIER_NAMES);
const COLD_MODIFIER_NAMES = new Set<string>(DUNN_COLD_MODIFIER_NAMES);

export function isDunnHotModifierName(value: string): boolean {
  return HOT_MODIFIER_NAMES.has(value.trim().toLowerCase());
}

export function isDunnColdModifierName(value: string): boolean {
  return COLD_MODIFIER_NAMES.has(value.trim().toLowerCase());
}

export function isDunnKnownNonBeverage(
  itemId: string,
  itemName: string,
): boolean {
  const normalizedName = itemName.trim().toLowerCase();
  return DUNN_KNOWN_NON_BEVERAGE_ITEMS.some(
    (item) => item.itemId === itemId && item.itemName === normalizedName,
  );
}
