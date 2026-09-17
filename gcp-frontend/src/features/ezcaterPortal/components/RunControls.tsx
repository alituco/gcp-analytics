import type { EzcaterDashboardState } from "../hooks/useEzcaterDashboard";
import { buttonClass, inputClass } from "../constants";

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
  invalidDates,
  rangeDays,
}: Props) {
  return (
    <section
      className="mt-6 rounded-xl border border-gray-700 p-6"
      aria-labelledby="manual-heading"
    >
      <h2 id="manual-heading" className="text-lg font-semibold">
        Run scrape
      </h2>
      <p className="mt-2 text-sm text-gray-400">
        Select payment sent dates · Maximum 31 days.
      </p>
      <form
        className="mt-5 flex flex-wrap items-end gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!invalidDates) void request("runs", { ...dates, dryRun });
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
            onChange={(e) => setDryRun(e.target.checked)}
          />{" "}
          Dry run — validate only
        </label>
        <button
          disabled={!!busy || !dashboard || invalidDates}
          className={buttonClass}
        >
          {busy === "runs"
            ? "Queuing…"
            : dryRun
              ? "Run dry run now"
              : `Queue ${accountLabel} extraction`}
        </button>
      </form>
      {dryRun && (
        <p className="mt-3 text-sm text-gray-400">
          Downloads and validates locally. No financial imports or S3 uploads.
          Weekly dry runs are configured in Settings.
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
