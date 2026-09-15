import type { EzcaterDashboardState } from "../hooks/useEzcaterDashboard";
import { buttonClass, inputClass, timezone, weekdays } from "../constants";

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

export function SchedulePanel({
  accountLabel,
  dashboard,
  settings,
  settingsDirty,
  updateSettings,
  busy,
  request,
}: Props) {
  return (
    <section
      className="rounded-xl border border-gray-700 p-6"
      aria-labelledby="schedule-heading"
    >
      <h2 id="schedule-heading" className="text-lg font-semibold">
        Weekly staging schedule
      </h2>
      <p className="mt-2 text-sm text-gray-400">
        Each scheduled run for {accountLabel} extracts payments SENT in the
        previous calendar week, Monday through Sunday. Order event dates do not
        determine this range.
      </p>
      <form
        className="mt-5 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void request("settings", settings);
        }}
      >
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={!!busy || !dashboard}
            onChange={(event) =>
              updateSettings({ enabled: event.target.checked })
            }
          />
          Enable weekly staging extraction
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm">
            Run on
            <select
              value={settings.weekday}
              disabled={!!busy || !dashboard}
              onChange={(event) =>
                updateSettings({ weekday: Number(event.target.value) })
              }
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
            Local time
            <input
              type="time"
              required
              value={settings.timeLocal}
              disabled={!!busy || !dashboard}
              onChange={(event) =>
                updateSettings({ timeLocal: event.target.value })
              }
              className={inputClass}
            />
          </label>
        </div>
        <label className="block text-sm">
          Schedule timezone
          <input
            required
            list="ezcater-timezones"
            value={settings.timezone}
            disabled={!!busy || !dashboard}
            onChange={(event) =>
              updateSettings({ timezone: event.target.value })
            }
            className={inputClass}
          />
          <datalist id="ezcater-timezones">
            {[
              timezone,
              "America/Los_Angeles",
              "America/Denver",
              "America/Chicago",
              "America/New_York",
              "UTC",
            ].map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
        </label>
        <p className="text-xs text-gray-400">
          Scheduling is disabled until an administrator enables it.
        </p>
        <button
          disabled={
            !!busy ||
            !dashboard ||
            !settingsDirty ||
            !settings.timeLocal ||
            !settings.timezone
          }
          className={buttonClass}
        >
          {busy === "settings" ? "Saving…" : "Save schedule"}
        </button>
        {settingsDirty && (
          <span className="ml-3 text-xs text-amber-300">Unsaved changes</span>
        )}
      </form>
    </section>
  );
}
