import type { EzcaterDashboardState } from "../hooks/useEzcaterDashboard";
import type { Settings } from "../api/types";
import {
  buttonClass,
  inputClass,
  timezones,
  weekdays,
  initialSettings,
} from "../constants";

type Props = Pick<
  EzcaterDashboardState,
  | "accountLabel"
  | "dashboard"
  | "settings"
  | "settingsDirty"
  | "updateSettings"
  | "busy"
  | "request"
>;
type Weekly = NonNullable<Settings["dryRunSchedule"]>;

function WeeklyFields({
  title,
  value,
  update,
  disabled,
}: {
  title: string;
  value: Weekly;
  update: (patch: Partial<Weekly>) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="space-y-4" disabled={disabled}>
      <legend className="mb-3 text-lg font-semibold">{title}</legend>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(e) => update({ enabled: e.target.checked })}
        />{" "}
        Enable {title.toLowerCase()}
      </label>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="block text-sm">
          Day
          <select
            value={value.weekday}
            onChange={(e) => update({ weekday: Number(e.target.value) })}
            className={inputClass}
          >
            {weekdays.map((day, index) => (
              <option key={day} value={index} className="bg-gray-900">
                {day}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          Time
          <input
            required
            type="time"
            value={value.timeLocal}
            onChange={(e) => update({ timeLocal: e.target.value })}
            className={inputClass}
          />
        </label>
        <label className="block text-sm">
          Timezone
          <select
            required
            value={value.timezone}
            onChange={(e) => update({ timezone: e.target.value })}
            className={inputClass}
          >
            {!timezones.some((zone) => zone.value === value.timezone) && (
              <option value={value.timezone}>{value.timezone}</option>
            )}
            {timezones.map((zone) => (
              <option
                key={zone.value}
                value={zone.value}
                className="bg-gray-900"
              >
                {zone.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </fieldset>
  );
}

export function SchedulePanel({
  dashboard,
  settings,
  settingsDirty,
  updateSettings,
  busy,
  request,
}: Props) {
  const dry = settings.dryRunSchedule || initialSettings.dryRunSchedule!;
  return (
    <section
      className="rounded-xl border border-gray-700 p-6"
      aria-label="Weekly schedules"
    >
      <p className="text-sm text-gray-400">
        Scans the previous Monday through the scheduled day for payments. Runs
        when the worker is online.
      </p>
      <form
        className="mt-5 space-y-6"
        onSubmit={(event) => {
          event.preventDefault();
          void request("settings", { ...settings, dryRunSchedule: dry });
        }}
      >
        <WeeklyFields
          title="Weekly scrape"
          value={settings}
          update={updateSettings}
          disabled={!!busy || !dashboard}
        />
        <div className="border-t border-gray-700 pt-6">
          <WeeklyFields
            title="Weekly dry run"
            value={dry}
            update={(patch) =>
              updateSettings({ dryRunSchedule: { ...dry, ...patch } })
            }
            disabled={!!busy || !dashboard}
          />
          <p className="mt-3 text-sm text-gray-400">
            Validate only. No financial imports or S3 uploads.
          </p>
        </div>
        <button
          disabled={!!busy || !dashboard || !settingsDirty}
          className={buttonClass}
        >
          {busy === "settings" ? "Saving…" : "Save schedules"}
        </button>
        {settingsDirty && (
          <span className="ml-3 text-xs text-amber-300">Unsaved changes</span>
        )}
      </form>
    </section>
  );
}
