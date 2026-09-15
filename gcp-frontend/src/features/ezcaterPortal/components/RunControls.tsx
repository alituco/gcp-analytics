import type { EzcaterDashboardState } from "../hooks/useEzcaterDashboard";
import { buttonClass, inputClass, timezone } from "../constants";

type Props = Pick<
  EzcaterDashboardState,
  | "accountLabel"
  | "dashboard"
  | "busy"
  | "request"
  | "dates"
  | "setDates"
  | "dryRun"
  | "setDryRun"
  | "runLater"
  | "setRunLater"
  | "runDate"
  | "setRunDate"
  | "runTime"
  | "setRunTime"
  | "runTimezone"
  | "setRunTimezone"
  | "invalidDates"
  | "rangeDays"
>;

export function RunControls({
  accountLabel,
  dashboard,
  busy,
  request,
  dates,
  setDates,
  dryRun,
  setDryRun,
  runLater,
  setRunLater,
  runDate,
  setRunDate,
  runTime,
  setRunTime,
  runTimezone,
  setRunTimezone,
  invalidDates,
  rangeDays,
}: Props) {
  return (
    <section
      className="mt-6 rounded-xl border border-gray-700 p-6"
      aria-labelledby="manual-heading"
    >
      <h2 id="manual-heading" className="text-lg font-semibold">
        Run an import or dry run
      </h2>
      <p className="mt-2 text-sm text-gray-400">
        Extract {accountLabel} payments by PAYMENT SENT dates, inclusive, up to
        31 days per run. Jobs run on the staging worker and continue after this
        page closes.
      </p>
      <form
        className="mt-5 flex flex-wrap items-end gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!invalidDates)
            void request("runs", {
              ...dates,
              dryRun,
              ...(dryRun && runLater
                ? { runDate, runTime, timezone: runTimezone }
                : {}),
            });
        }}
      >
        <label className="block text-sm">
          Payment sent from
          <input
            type="date"
            required
            value={dates.startDate}
            max={dates.endDate || undefined}
            disabled={!!busy}
            onChange={(event) =>
              setDates((old) => ({ ...old, startDate: event.target.value }))
            }
            className={inputClass}
          />
        </label>
        <label className="block text-sm">
          Payment sent through
          <input
            type="date"
            required
            value={dates.endDate}
            min={dates.startDate || undefined}
            disabled={!!busy}
            onChange={(event) =>
              setDates((old) => ({ ...old, endDate: event.target.value }))
            }
            className={inputClass}
          />
        </label>
        <label className="block text-sm">
          <input
            type="checkbox"
            checked={dryRun}
            disabled={!!busy}
            onChange={(e) => {
              setDryRun(e.target.checked);
              if (!e.target.checked) setRunLater(false);
            }}
          />{" "}
          Dry run — validate only, do not import financial records
        </label>
        {dryRun && (
          <label className="block text-sm">
            <input
              type="checkbox"
              checked={runLater}
              disabled={!!busy}
              onChange={(e) => setRunLater(e.target.checked)}
            />{" "}
            Schedule this dry run for a specific date and time
          </label>
        )}
        {dryRun && runLater && (
          <>
            <label className="block text-sm">
              Run date
              <input
                required
                type="date"
                className={inputClass}
                value={runDate}
                disabled={!!busy}
                onChange={(e) => setRunDate(e.target.value)}
              />
            </label>
            <label className="block text-sm">
              Run time
              <input
                required
                type="time"
                className={inputClass}
                value={runTime}
                disabled={!!busy}
                onChange={(e) => setRunTime(e.target.value)}
              />
            </label>
            <label className="block text-sm">
              Run timezone
              <input
                required
                className={inputClass}
                value={runTimezone}
                list="ezcater-timezones"
                disabled={!!busy}
                onChange={(e) => setRunTimezone(e.target.value)}
              />
            </label>
          </>
        )}
        <button
          disabled={!!busy || !dashboard || invalidDates}
          className={buttonClass}
        >
          {busy === "runs"
            ? "Queuing…"
            : dryRun
              ? runLater
                ? "Schedule dry run"
                : "Run dry run now"
              : `Queue ${accountLabel} extraction`}
        </button>
      </form>
      {dryRun && (
        <p className="mt-3 text-sm text-gray-400">
          A dry run uses the real portal session, may generate/download reports,
          and saves local evidence plus job history. It never inserts or updates
          the imported payment, order or advertising tables, and does not upload
          files to S3. One-time tests are separate from the weekly schedule; if
          the laptop is offline, the test runs when its worker is available.
        </p>
      )}
      {dates.startDate && dates.endDate && dates.startDate > dates.endDate && (
        <p className="mt-3 text-sm text-red-300">
          The end date must be on or after the start date.
        </p>
      )}
      {rangeDays > 31 && (
        <p className="mt-3 text-sm text-red-300">
          Choose a range of no more than 31 days.
        </p>
      )}
    </section>
  );
}
