import { getAccessExecution, getAccessScope } from "./runtime";
import { coversStoreDateRange, isBusinessDate } from "./scope";

const BRAND = "dunn_brothers";
export type HotColdAccessCoverage = Readonly<{
  policy: "complete_store_weeks";
  status: "complete" | "unavailable";
  expectedStoreWeeks: number;
  coveredStoreWeeks: number;
  withheldStoreWeeks: number;
}>;

export class HotColdScopeUnavailableError extends Error {
  constructor(
    public readonly accessCoverage: HotColdAccessCoverage,
    message = "This selection includes ownership dates that cannot be separated from the stored weekly totals. Choose complete authorized weeks.",
  ) {
    super(message);
  }
}

export function hotColdAccessCoverage(
  storeNumbers: readonly number[],
  startWeek: string,
  endWeek: string,
): HotColdAccessCoverage | undefined {
  const scope = getAccessScope(BRAND);
  if (!scope) return undefined;
  if (
    !isBusinessDate(startWeek) ||
    !isBusinessDate(endWeek) ||
    startWeek > endWeek
  )
    throw new Error("Invalid Hot/Cold scope period");
  const byNumber = new Map(
    getAccessExecution()!
      .loaded.stores.filter(
        (s) => s.brandKey === BRAND && /^\d+$/.test(s.storeKey),
      )
      .map((s) => [Number(s.storeKey), s.storeId]),
  );
  let expectedStoreWeeks = 0;
  let coveredStoreWeeks = 0;
  for (let date = startWeek; date <= endWeek; ) {
    const endDateExclusive = new Date(Date.parse(date) + 7 * 86400000)
      .toISOString()
      .slice(0, 10);
    for (const storeNumber of new Set(storeNumbers)) {
      expectedStoreWeeks++;
      const storeId = byNumber.get(storeNumber);
      if (
        storeId !== undefined &&
        coversStoreDateRange(scope, storeId, {
          startDate: date,
          endDateExclusive,
        })
      )
        coveredStoreWeeks++;
    }
    date = endDateExclusive;
  }
  return {
    policy: "complete_store_weeks",
    status:
      expectedStoreWeeks > 0 && expectedStoreWeeks === coveredStoreWeeks
        ? "complete"
        : "unavailable",
    expectedStoreWeeks,
    coveredStoreWeeks,
    withheldStoreWeeks: expectedStoreWeeks - coveredStoreWeeks,
  };
}

export function requireHotColdCompleteWeeks(
  storeNumbers: readonly number[],
  startWeek: string,
  endWeek: string,
): void {
  const coverage = hotColdAccessCoverage(storeNumbers, startWeek, endWeek);
  if (coverage && coverage.status !== "complete")
    throw new HotColdScopeUnavailableError(coverage);
}

export function hotColdAccessNotice():
  | { policy: "complete_store_weeks"; partialWeeksWithheld: boolean }
  | undefined {
  const scope = getAccessScope(BRAND);
  if (!scope) return undefined;
  return {
    policy: "complete_store_weeks",
    partialWeeksWithheld: scope.windows.some((w) =>
      [w.startDate, w.endDateExclusive].some(
        (date) =>
          date !== null && new Date(`${date}T00:00:00Z`).getUTCDay() !== 1,
      ),
    ),
  };
}
