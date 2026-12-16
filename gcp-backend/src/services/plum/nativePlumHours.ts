/** The dashboard reports signed cents and native hour indexes, including
 * overnight buckets. Missing hours must stay missing, even on zero-sales days. */
export type NativeHour = { hour: number; netCents: number; checks: number };
export type PlumHourlyRequest = { storeKey: string; businessDate: string };
export type NativeHourlyDay = PlumHourlyRequest & { hours: NativeHour[] };

export function parseNativeHours(raw: unknown): NativeHour[] | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const used = new Set<number>();
  const hours: NativeHour[] = [];
  for (const h of raw) {
    if (
      !h ||
      !Number.isSafeInteger(h.hour) ||
      h.hour < 0 ||
      h.hour > 2147483647 ||
      used.has(h.hour) ||
      !Number.isSafeInteger(h.netCents) ||
      !Number.isSafeInteger(h.checks) ||
      h.checks < 0 ||
      h.checks > 2147483647
    )
      return null;
    used.add(h.hour);
    hours.push({ hour: h.hour, netCents: h.netCents, checks: h.checks });
  }
  return hours.sort((a, b) => a.hour - b.hour);
}
