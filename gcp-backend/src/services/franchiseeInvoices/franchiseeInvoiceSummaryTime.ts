const INVOICE_SUMMARY_TIMEZONE = "America/Los_Angeles";

export function formatInvoiceRunCreatedAt(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error("invoice run created_at must be a valid timestamp");
  }

  return new Intl.DateTimeFormat("en-US", {
    timeZone: INVOICE_SUMMARY_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  })
    .format(date)
    .replace(/, (?=\d{1,2}:\d{2})/, " at ");
}
