// Match PostgreSQL EXTRACT(DOW): Sunday = 0, Saturday = 6.
export function validHourlyWeekday(value: unknown): value is string {
  return typeof value === "string" && /^[0-6]$/.test(value);
}

export function hourlyDayCount(start: string, end: string, weekday?: number) {
  const first = new Date(start + "T00:00:00Z");
  const days =
    Math.round(
      (Date.parse(end + "T00:00:00Z") - first.getTime()) / 86_400_000,
    ) + 1;
  if (weekday === undefined) return days;
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return Math.floor((days + 6 - offset) / 7);
}
