export type ScheduleSettings = {
  enabled: boolean;
  weekday: number;
  timeLocal: string;
  timezone: string;
};
export function validateSchedule(value: unknown): ScheduleSettings {
  const v = value as Partial<ScheduleSettings> | null;
  if (
    !v ||
    typeof v.enabled !== "boolean" ||
    !Number.isInteger(v.weekday) ||
    Number(v.weekday) < 0 ||
    Number(v.weekday) > 6
  )
    throw new Error("Choose a valid weekday and enabled setting.");
  if (
    typeof v.timeLocal !== "string" ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(v.timeLocal)
  )
    throw new Error("Choose a valid schedule time.");
  if (typeof v.timezone !== "string" || v.timezone.length > 100)
    throw new Error("Choose a valid timezone.");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v.timezone }).format(
      new Date(),
    );
  } catch {
    throw new Error("Choose a valid timezone.");
  }
  return v as ScheduleSettings;
}
export function validDate(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new Error("Choose a valid date.");
  return value;
}
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(validDate(date)) + days * 86400000)
    .toISOString()
    .slice(0, 10);
}
export function datesBetween(
  start: unknown,
  end: unknown,
  maxDays = 31,
): string[] {
  const a = validDate(start),
    b = validDate(end);
  const count = (Date.parse(b) - Date.parse(a)) / 86400000 + 1;
  if (count < 1 || count > maxDays)
    throw new Error(`Choose a date range of 1–${maxDays} days.`);
  return Array.from({ length: count }, (_, i) => addDays(a, i));
}
export function mostRecentSlot(now: Date, settings: ScheduleSettings): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: settings.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  let days = (new Date(today).getUTCDay() - settings.weekday + 7) % 7;
  if (days === 0 && `${parts.hour}:${parts.minute}` < settings.timeLocal)
    days = 7;
  return addDays(today, -days);
}
export function previousWeek(slot: string): {
  startDate: string;
  endDate: string;
} {
  const weekday = (new Date(validDate(slot)).getUTCDay() + 6) % 7;
  const monday = addDays(slot, -weekday);
  return { startDate: addDays(monday, -7), endDate: addDays(monday, -1) };
}

/** Include the payout day while retaining the previous week's retry overlap. */
export function scheduledPaymentWindow(slot: string): {
  startDate: string;
  endDate: string;
} {
  return { startDate: previousWeek(slot).startDate, endDate: validDate(slot) };
}

/** Resolve a chosen wall-clock minute; reject nonexistent/ambiguous DST times. */
export function scheduledInstant(
  day: unknown,
  time: unknown,
  zone: unknown,
  now = new Date(),
): string {
  const date = validDate(day);
  const s = validateSchedule({
    enabled: false,
    weekday: 0,
    timeLocal: time,
    timezone: zone,
  });
  const label = `${date}T${s.timeLocal}`;
  const localMs = Date.parse(`${label}:00Z`);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: s.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const wall = (ms: number) => {
    const p = Object.fromEntries(
      formatter.formatToParts(new Date(ms)).map((v) => [v.type, v.value]),
    );
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  };
  const candidates = new Set<number>();
  for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
    const probe = localMs + hours * 3600000;
    const offset = Date.parse(`${wall(probe)}:00Z`) - probe;
    const candidate = localMs - offset;
    if (wall(candidate) === label) candidates.add(candidate);
  }
  if (candidates.size !== 1)
    throw new Error(
      "Choose another time: this local time is skipped or repeated by daylight saving time.",
    );
  const instant = [...candidates][0];
  if (instant <= now.getTime() || instant > now.getTime() + 366 * 86400000)
    throw new Error("Choose a future run time within the next year.");
  return new Date(instant).toISOString();
}
