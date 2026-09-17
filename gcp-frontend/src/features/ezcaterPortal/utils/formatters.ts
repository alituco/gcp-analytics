import { timezone } from "../constants";

export function previousWeek() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) =>
    parts.find((item) => item.type === type)!.value;
  const today = new Date(
    `${part("year")}-${part("month")}-${part("day")}T00:00:00Z`,
  );
  const end = new Date(today);
  end.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7) - 1);
  const start = new Date(end);
  start.setUTCDate(end.getUTCDate() - 6);
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  };
}

export function timestamp(value: string | null) {
  if (!value) return "Not yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unavailable";
  return date.toLocaleString("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function amount(value: string) {
  const parsed = Number(value);
  return value.trim() && Number.isFinite(parsed)
    ? parsed.toLocaleString("en-US", { style: "currency", currency: "USD" })
    : value;
}
