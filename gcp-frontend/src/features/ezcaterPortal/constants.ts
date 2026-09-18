import type { Settings } from "./api/types";

export const timezone = "America/Phoenix";
export const timezones = [
  { value: "America/Phoenix", label: "Phoenix — Arizona" },
  { value: "America/Los_Angeles", label: "Los Angeles — Pacific" },
  { value: "America/Chicago", label: "Dallas — Central" },
  { value: "America/Denver", label: "Denver — Mountain" },
  { value: "America/New_York", label: "New York — Eastern" },
  { value: "UTC", label: "UTC" },
];
export const weekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
export const initialSettings: Settings = {
  enabled: false,
  weekday: 1,
  timeLocal: "10:00",
  timezone,
  dryRunSchedule: { enabled: false, weekday: 1, timeLocal: "10:00", timezone },
};
export const buttonClass =
  "rounded-lg bg-white px-4 py-2 text-sm text-black disabled:opacity-50";
export const inputClass =
  "mt-2 block w-full rounded-lg border border-gray-600 bg-transparent p-3 text-inherit";
