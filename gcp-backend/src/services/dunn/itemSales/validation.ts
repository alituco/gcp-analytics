import { getXformityRule, type XformityRegistry } from "./xformityRegistry";
import type { ItemSalesExportInput, ItemSelection } from "./types";

export const ITEM_SALES_MIN_DATE = "2026-01-19";
export const ITEM_SALES_MAX_DAYS = 366;
export const ITEM_SALES_MAX_ITEMS = 250;
export const ITEM_SALES_MAX_ROWS = 250_000;

export class ItemSalesInputError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "ItemSalesInputError";
  }
}

export function assertDate(value: string, field: string): void {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)) ||
    new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value
  ) {
    throw new ItemSalesInputError(`${field} must be a valid YYYY-MM-DD date.`);
  }
}

export function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function centralToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function validateStores(values: readonly number[]): number[] {
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    values.length > 500 ||
    values.some((value) => !Number.isSafeInteger(value) || value <= 0)
  ) {
    throw new ItemSalesInputError("Select between 1 and 500 valid stores.");
  }
  return [...new Set(values)].sort((a, b) => a - b);
}

export function containsControlCharacters(value: string): boolean {
  return [...value].some(
    (character) =>
      character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  );
}

export function validateItems(
  values: readonly ItemSelection[],
  rules?: XformityRegistry,
): ItemSelection[] {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > ITEM_SALES_MAX_ITEMS
  ) {
    throw new ItemSalesInputError(
      `Select between 1 and ${ITEM_SALES_MAX_ITEMS} items.`,
    );
  }
  const pairs = new Set<string>();
  const pendingIds = new Set<string>();
  const observedIds = new Set<string>();
  return values.map((value) => {
    if (
      !value ||
      typeof value !== "object" ||
      typeof value.itemId !== "string" ||
      !/^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}|xf:[0-9]{1,61})$/.test(
        value.itemId.trim(),
      ) ||
      typeof value.itemName !== "string" ||
      !value.itemName.trim() ||
      value.itemName.length > 200 ||
      containsControlCharacters(value.itemName) ||
      !Array.isArray(value.buttonNames) ||
      value.buttonNames.length > 100
    )
      throw new ItemSalesInputError(
        "Each item needs a valid POS ID, name and exact source names.",
      );
    const itemId = value.itemId.trim();
    if (itemId.startsWith("xf:")) {
      const rule = getXformityRule(itemId, rules);
      if (
        value.buttonNames.length &&
        (!rule ||
          rule.mode === "withheld" ||
          value.buttonNames.length !== 1 ||
          value.buttonNames[0] !== rule.name)
      ) {
        throw new ItemSalesInputError(
          "Choose the matching xFormity product from the item catalog.",
        );
      }
      if (observedIds.has(itemId))
        throw new ItemSalesInputError(
          `xFormity product ${itemId.slice(3)} is selected more than once.`,
        );
      observedIds.add(itemId);
      // A saved placeholder can start reporting as soon as ingestion publishes its rule.
      const publishedSinceSelection = rule && !getXformityRule(itemId);
      return {
        itemId,
        itemName: rule?.name ?? value.itemName.trim(),
        buttonNames:
          rule && (value.buttonNames.length || publishedSinceSelection)
            ? [rule.name]
            : [],
      };
    }
    const buttonNames = [
      ...new Set<string>(
        value.buttonNames.map((name: unknown): string => {
          if (
            typeof name !== "string" ||
            !name.trim() ||
            name.length > 300 ||
            containsControlCharacters(name)
          ) {
            throw new ItemSalesInputError(
              "Source item names must be nonempty text of at most 300 characters.",
            );
          }
          return name;
        }),
      ),
    ];
    if (!buttonNames.length) {
      if (pendingIds.has(itemId) || observedIds.has(itemId))
        throw new ItemSalesInputError(
          `Item ${itemId} is selected more than once.`,
        );
      pendingIds.add(itemId);
    } else {
      if (pendingIds.has(itemId))
        throw new ItemSalesInputError(
          `Remove the pending selection for item ${itemId} first.`,
        );
      observedIds.add(itemId);
      for (const name of buttonNames) {
        const key = JSON.stringify([itemId, name]);
        if (pairs.has(key))
          throw new ItemSalesInputError(
            `Item ${itemId} / ${name} is selected more than once.`,
          );
        pairs.add(key);
      }
    }
    return { itemId, itemName: value.itemName.trim(), buttonNames };
  });
}

export function validateExport(
  input: ItemSalesExportInput,
  minimumDate = ITEM_SALES_MIN_DATE,
  rules?: XformityRegistry,
): ItemSalesExportInput {
  assertDate(input.startDate, "Start date");
  assertDate(input.endDate, "End date");
  if (input.startDate < minimumDate)
    throw new ItemSalesInputError(
      `Daily item exports currently begin on ${minimumDate}.`,
    );
  const days =
    (Date.parse(input.endDate) - Date.parse(input.startDate)) / 86_400_000 + 1;
  if (days < 1 || days > ITEM_SALES_MAX_DAYS)
    throw new ItemSalesInputError(
      `Choose an inclusive date range of 1–${ITEM_SALES_MAX_DAYS} days.`,
    );
  const storeIds = validateStores(input.storeIds);
  const items = validateItems(input.items, rules);
  if (days * storeIds.length * items.length > ITEM_SALES_MAX_ROWS)
    throw new ItemSalesInputError(
      "This export is too large. Select fewer stores, items or days (maximum 250,000 rows).",
    );
  return { ...input, storeIds, items };
}
