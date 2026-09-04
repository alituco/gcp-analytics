const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Format a QU store-local wall time without applying the viewer's timezone. */
export function formatSourceLocalTimestamp(value: string | null): string {
  if (!value) return "—";
  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/,
  );
  if (!match) return value;

  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const parsedDate = new Date(Date.UTC(year, month - 1, day));
  if (
    parsedDate.getUTCFullYear() !== year ||
    parsedDate.getUTCMonth() !== month - 1 ||
    parsedDate.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59
  ) {
    return value;
  }

  const displayHour = hour % 12 || 12;
  const period = hour < 12 ? "AM" : "PM";
  return `${MONTHS[month - 1]} ${day}, ${year}, ${displayHour}:${minuteText} ${period}`;
}
