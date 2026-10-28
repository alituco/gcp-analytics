import {
  reportingThrough,
  type FiscalCalendar,
  type FiscalHorizon,
  type FiscalPeriod,
} from "./fiscalPeriods";
import styles from "./FiscalRangePicker.module.css";

type FiscalRangePickerProps = {
  calendar: FiscalCalendar | null;
  period: FiscalPeriod | undefined;
  horizon: FiscalHorizon;
  onSelectPeriod: (key: string) => void;
  onSelectHorizon: (horizon: FiscalHorizon) => void;
  showRange: boolean;
  flaggedPeriodKeys?: string[];
};

const horizons: { value: FiscalHorizon; label: string }[] = [
  { value: "period", label: "Period" },
  { value: "quarter", label: "QTD" },
  { value: "year", label: "YTD" },
];

function SelectChevron() {
  return (
    <svg
      className={styles.chevron}
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="m4 6 4 4 4-4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function FiscalRangePicker({
  calendar,
  period,
  horizon,
  onSelectPeriod,
  onSelectHorizon,
  showRange,
  flaggedPeriodKeys = [],
}: FiscalRangePickerProps) {
  const today = calendar ? reportingThrough(calendar) : "";
  const years = [
    ...new Set(
      calendar?.periods
        .filter((candidate) => candidate.start <= today)
        .map((candidate) => candidate.year) ?? [],
    ),
  ].sort((a, b) => b - a);
  const yearPeriods = (calendar?.periods ?? [])
    .filter((candidate) => candidate.year === period?.year)
    .sort((a, b) => b.number - a.number);
  const quarter = period ? Math.ceil(period.number / 3) : undefined;
  const quarters = [4, 3, 2, 1].map((number) => {
    const periods = yearPeriods
      .filter((candidate) => Math.ceil(candidate.number / 3) === number)
      .sort((a, b) => a.number - b.number);
    return {
      number,
      first: periods[0],
      current: periods.some(
        (candidate) => candidate.start <= today && today <= candidate.end,
      ),
      flagged: periods.some((candidate) =>
        flaggedPeriodKeys.includes(candidate.key),
      ),
    };
  });

  function selectYear(year: number) {
    const started = (calendar?.periods ?? [])
      .filter(
        (candidate) => candidate.year === year && candidate.start <= today,
      )
      .sort((a, b) => b.number - a.number);
    const next =
      started.find((candidate) => candidate.number === period?.number) ??
      started[0];
    if (next) onSelectPeriod(next.key);
  }

  return (
    <div className={styles.controls}>
      <label className={`${styles.field} ${styles.brand}`}>
        <span>Brand</span>
        <span className={styles.selectWrapper}>
          <select aria-label="Brand" value="dunn_brothers" disabled>
            <option value="dunn_brothers">Dunn Brothers</option>
          </select>
          <SelectChevron />
        </span>
      </label>
      {showRange && (
        <>
          <label className={`${styles.field} ${styles.year}`}>
            <span>Year</span>
            <span className={styles.selectWrapper}>
              <select
                aria-label="Fiscal year"
                disabled={!years.length}
                value={period?.year ?? ""}
                onChange={(event) => selectYear(Number(event.target.value))}
              >
                {!period && (
                  <option value="" disabled>
                    {calendar ? "Select year" : "Loading…"}
                  </option>
                )}
                {years.map((year) => (
                  <option key={year} value={year}>
                    FY{year}
                  </option>
                ))}
              </select>
              <SelectChevron />
            </span>
          </label>
          <div className={`${styles.field} ${styles.range}`}>
            <span>Range</span>
            <div className={styles.segments} role="group" aria-label="Range">
              {horizons.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={horizon === option.value}
                  disabled={!period}
                  onClick={() => onSelectHorizon(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          {horizon === "period" && (
            <label className={`${styles.field} ${styles.context}`}>
              <span>Period</span>
              <span className={styles.selectWrapper}>
                <select
                  aria-label="Fiscal period"
                  disabled={!period}
                  value={period?.key ?? ""}
                  onChange={(event) => onSelectPeriod(event.target.value)}
                >
                  {!period && (
                    <option value="" disabled>
                      {calendar ? "Select period" : "Loading…"}
                    </option>
                  )}
                  {yearPeriods.map((candidate) => (
                    <option
                      key={candidate.key}
                      value={candidate.key}
                      disabled={candidate.start > today}
                    >
                      P{candidate.number}
                      {candidate.start <= today && today <= candidate.end
                        ? " · Current"
                        : ""}
                      {flaggedPeriodKeys.includes(candidate.key) ? " · ⚑" : ""}
                    </option>
                  ))}
                </select>
                <SelectChevron />
              </span>
            </label>
          )}
          {horizon === "quarter" && (
            <label className={`${styles.field} ${styles.context}`}>
              <span>Quarter</span>
              <span className={styles.selectWrapper}>
                <select
                  aria-label="Fiscal quarter"
                  disabled={!period}
                  value={quarter ?? ""}
                  onChange={(event) => {
                    const next = quarters.find(
                      (candidate) =>
                        candidate.number === Number(event.target.value),
                    )?.first;
                    if (next) onSelectPeriod(next.key);
                  }}
                >
                  {!period && (
                    <option value="" disabled>
                      {calendar ? "Select quarter" : "Loading…"}
                    </option>
                  )}
                  {quarters.map((candidate) => (
                    <option
                      key={candidate.number}
                      value={candidate.number}
                      disabled={
                        !candidate.first || candidate.first.start > today
                      }
                    >
                      Q{candidate.number}
                      {candidate.current ? " · to date" : ""}
                      {candidate.flagged ? " · ⚑" : ""}
                    </option>
                  ))}
                </select>
                <SelectChevron />
              </span>
            </label>
          )}
        </>
      )}
    </div>
  );
}
