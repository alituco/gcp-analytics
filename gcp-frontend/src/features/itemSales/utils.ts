import type { CatalogItem, ItemSelection } from "./api/itemSalesApi";

export function itemKey(item: ItemSelection): string {
  if (item.itemId.startsWith("xf:") && item.buttonNames.length > 0)
    return item.itemId;
  return JSON.stringify([item.itemId, [...item.buttonNames].sort()]);
}

export function sameItems(
  left: ItemSelection[],
  right: ItemSelection[],
): boolean {
  const keys = (items: ItemSelection[]) =>
    items.map((item) => JSON.stringify([itemKey(item), item.itemName])).sort();
  return JSON.stringify(keys(left)) === JSON.stringify(keys(right));
}

export function sameStores(left: number[], right: number[]): boolean {
  return (
    JSON.stringify([...left].sort((a, b) => a - b)) ===
    JSON.stringify([...right].sort((a, b) => a - b))
  );
}

export function parsePastedIds(
  text: string,
  xformity = false,
): {
  ids: string[];
  invalid: string[];
  duplicates: number;
} {
  const ids = new Set<string>();
  const invalid: string[] = [];
  let duplicates = 0;
  for (const raw of text.split(/[\s,;]+/).filter(Boolean)) {
    const id = raw.replace(/^["']+|["']+$/g, "");
    const valid = xformity
      ? /^\d{1,64}$/.test(id)
      : /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id);
    if (!valid) invalid.push(raw);
    else if (ids.has(id)) duplicates += 1;
    else ids.add(id);
  }
  return { ids: [...ids], invalid, duplicates };
}

export function rangeDays(start: string, end: string): number | null {
  const valid = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return (
      Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  };
  if (!valid(start) || !valid(end) || start > end) return null;
  return (
    Math.round(
      (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) /
        86400000,
    ) + 1
  );
}

export function shiftDate(date: string, amount: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

export function displayDate(date: string | null): string {
  if (!date) return "Not available";
  const value = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(value.getTime())
    ? new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      }).format(value)
    : "Not available";
}

export function addSelection(
  current: ItemSelection[],
  incoming: ItemSelection,
): ItemSelection[] {
  if (current.some((item) => itemKey(item) === itemKey(incoming)))
    return current;
  // Resolving a planned ID replaces its placeholder rather than selecting it twice.
  return [
    ...current.filter(
      (item) => item.itemId !== incoming.itemId || item.buttonNames.length > 0,
    ),
    incoming,
  ];
}

export function displayItemId(id: string, dunn: boolean): string {
  if (!dunn) return id;
  return id.startsWith("xf:") ? id.slice(3) : "Unmapped";
}

export function resolvePastedCodes(ids: string[], matches: CatalogItem[]) {
  const byCode = new Map(matches.map((item) => [item.itemId, item]));
  const additions: CatalogItem[] = [];
  const unavailable: string[] = [];
  for (const code of ids) {
    const item = byCode.get(`xf:${code}`);
    if (item && item.mappingStatus !== "unmapped" && item.buttonNames.length) {
      additions.push(item);
    } else {
      unavailable.push(code);
    }
  }
  return { additions, unavailable };
}
