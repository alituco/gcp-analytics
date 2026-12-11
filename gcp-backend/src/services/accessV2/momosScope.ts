import { getAccessExecution, getAccessScope } from "./runtime";

/** Momos provides a rolling rating with no business-date facts. Only stores with full-history access can use it. */
export function momosReadableStoreNumbers(
  requested?: readonly number[],
): number[] | undefined {
  const execution = getAccessExecution();
  if (!execution) return requested ? [...requested] : undefined;
  const scope = getAccessScope("rusty_taco")!;
  const eligible = new Set(
    scope.windows
      .filter(
        (window) =>
          window.startDate === null && window.endDateExclusive === null,
      )
      .map((window) => window.storeId),
  );
  const grouped = new Map<number, number[]>();
  for (const store of execution.loaded.stores) {
    if (store.brandKey !== "rusty_taco" || !/^\d+$/.test(store.storeKey))
      continue;
    const number = Number(store.storeKey);
    if (!Number.isSafeInteger(number) || number <= 0) continue;
    grouped.set(number, [...(grouped.get(number) ?? []), store.storeId]);
  }
  return [...grouped]
    .filter(
      ([number, ids]) =>
        ids.length === 1 &&
        eligible.has(ids[0]) &&
        (!requested || requested.includes(number)),
    )
    .map(([number]) => number);
}

export function momosCoversRequestedStores(
  requested?: readonly number[],
): boolean {
  const execution = getAccessExecution();
  if (!execution) return true;
  const readable = new Set(momosReadableStoreNumbers(requested));
  const scope = getAccessScope("rusty_taco")!;
  const selected =
    requested ??
    execution.loaded.stores
      .filter(
        (store) =>
          store.brandKey === "rusty_taco" &&
          scope.windows.some((window) => window.storeId === store.storeId),
      )
      .map((store) => Number(store.storeKey));
  return (
    selected.length > 0 && selected.every((number) => readable.has(number))
  );
}
