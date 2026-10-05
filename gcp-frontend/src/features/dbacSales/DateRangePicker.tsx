import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { DbacFilters } from "./types";
import {
  formatDate,
  shiftDays,
  todayInTimezone,
  validDateRange,
} from "./utils";
import styles from "./DbacSalesDashboard.module.css";

type DateRange = Pick<DbacFilters, "start" | "end">;

function moveMonth(date: string, offset: number) {
  const value = new Date(`${date}T12:00:00Z`);
  const day = value.getUTCDate();
  value.setUTCDate(1);
  value.setUTCMonth(value.getUTCMonth() + offset);
  const last = new Date(value);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  value.setUTCDate(Math.min(day, last.getUTCDate()));
  return value.toISOString().slice(0, 10);
}

function DateRangePanel({
  range,
  id,
  onApply,
  onClose,
}: {
  range: DateRange;
  id: string;
  onApply: (range: DateRange) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(range);
  const [selecting, setSelecting] = useState<"start" | "end">("start");
  const [focusedDay, setFocusedDay] = useState(range.end);
  const [month, setMonth] = useState(`${range.end.slice(0, 7)}-01`);
  const startRef = useRef<HTMLInputElement>(null);
  const calendarRef = useRef<HTMLTableElement>(null);
  const focusCalendar = useRef(false);
  const today = todayInTimezone();
  const valid = validDateRange(draft.start, draft.end);
  const span = (Date.parse(draft.end) - Date.parse(draft.start)) / 86_400_000;
  const error = !valid
    ? !draft.start || !draft.end
      ? "Choose a start and end date."
      : "Start date must be on or before end date."
    : span > 3660
      ? "Choose a range of 10 years or less."
      : "";
  const monthLabel = new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}T12:00:00Z`));
  const firstDay = shiftDays(
    month,
    -new Date(`${month}T12:00:00Z`).getUTCDay(),
  );

  useEffect(() => {
    startRef.current?.focus();
  }, []);
  useEffect(() => {
    if (focusCalendar.current) {
      calendarRef.current
        ?.querySelector<HTMLButtonElement>(`[data-date="${focusedDay}"]`)
        ?.focus();
      focusCalendar.current = false;
    }
  }, [focusedDay]);

  const showDay = (date: string) => {
    setFocusedDay(date);
    setMonth(`${date.slice(0, 7)}-01`);
  };
  const chooseDay = (date: string) => {
    if (selecting === "start" || !draft.start || date < draft.start) {
      setDraft({ start: date, end: "" });
      setSelecting("end");
    } else {
      setDraft({ ...draft, end: date });
      setSelecting("start");
    }
    showDay(date);
  };
  const calendarKey = (
    event: KeyboardEvent<HTMLButtonElement>,
    date: string,
  ) => {
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    const offsets: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -weekday,
      End: 6 - weekday,
    };
    const next =
      event.key in offsets
        ? shiftDays(date, offsets[event.key])
        : event.key === "PageUp"
          ? moveMonth(date, -1)
          : event.key === "PageDown"
            ? moveMonth(date, 1)
            : null;
    if (!next) return;
    event.preventDefault();
    focusCalendar.current = true;
    showDay(next);
  };

  return (
    <div
      className={styles.datePopover}
      id={id}
      role="dialog"
      aria-labelledby={`${id}-title`}
    >
      <div className={styles.datePopoverHeading}>
        <h2 id={`${id}-title`}>Date range</h2>
        <span>Central Time</span>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!error) onApply(draft);
        }}
      >
        <div className={styles.rangeInputs}>
          {(["start", "end"] as const).map((field) => (
            <label key={field}>
              {field === "start" ? "Start date" : "End date"}
              <input
                ref={field === "start" ? startRef : undefined}
                type="date"
                required
                value={draft[field]}
                aria-describedby={`${id}-hint`}
                onFocus={() => setSelecting(field)}
                onChange={(event) => {
                  const value = event.target.value;
                  setDraft({ ...draft, [field]: value });
                  if (validDateRange(value, value)) showDay(value);
                }}
              />
            </label>
          ))}
        </div>
        <div className={styles.calendarHeading}>
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => showDay(moveMonth(month, -1))}
          >
            ‹
          </button>
          <strong aria-live="polite">{monthLabel}</strong>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => showDay(moveMonth(month, 1))}
          >
            ›
          </button>
        </div>
        <table
          ref={calendarRef}
          className={styles.rangeCalendar}
          role="grid"
          aria-label={monthLabel}
        >
          <thead>
            <tr>
              {[
                "Sunday",
                "Monday",
                "Tuesday",
                "Wednesday",
                "Thursday",
                "Friday",
                "Saturday",
              ].map((day) => (
                <th key={day} scope="col" aria-label={day}>
                  {day.slice(0, 2)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 6 }, (_, week) => (
              <tr key={week}>
                {Array.from({ length: 7 }, (_, day) => {
                  const date = shiftDays(firstDay, week * 7 + day);
                  const selected =
                    valid && date >= draft.start && date <= draft.end;
                  const edge = date === draft.start || date === draft.end;
                  return (
                    <td
                      key={date}
                      aria-selected={selected || edge}
                      className={selected ? styles.rangeSelected : undefined}
                    >
                      <button
                        type="button"
                        data-date={date}
                        data-outside={date.slice(0, 7) !== month.slice(0, 7)}
                        data-edge={edge}
                        tabIndex={date === focusedDay ? 0 : -1}
                        aria-label={formatDate(date)}
                        aria-current={date === today ? "date" : undefined}
                        onClick={() => chooseDay(date)}
                        onKeyDown={(event) => calendarKey(event, date)}
                      >
                        {Number(date.slice(-2))}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p id={`${id}-hint`} className={styles.rangeHint} aria-live="polite">
          {error ||
            `${span + 1} ${span === 0 ? "day" : "days"} · Includes both dates`}
        </p>
        <div className={styles.rangeActions}>
          <button type="button" className={styles.button} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className={styles.rangeApply}
            disabled={Boolean(error)}
          >
            Apply range
          </button>
        </div>
      </form>
    </div>
  );
}

export function DateRangePicker({
  range,
  open,
  setOpen,
  onApply,
}: {
  range: DateRange;
  open: boolean;
  setOpen: (open: boolean) => void;
  onApply: (range: DateRange) => void;
}) {
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !rootRef.current?.contains(event.target)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, setOpen]);
  return (
    <div
      ref={rootRef}
      className={styles.rangePicker}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
      onBlur={(event) => {
        if (
          open &&
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOpen(false);
      }}
    >
      <button
        type="button"
        ref={triggerRef}
        className={styles.rangeTrigger}
        aria-label={`Date range: ${formatDate(range.start)} to ${formatDate(range.end)}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <rect x="3" y="5" width="18" height="16" rx="3" />
          <path d="M7 3v4m10-4v4M3 11h18" />
        </svg>
        <span>
          {formatDate(range.start)}{" "}
          <span className={styles.rangeSeparator}>–</span>{" "}
          {formatDate(range.end)}
        </span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <path d="m3 4.5 3 3 3-3" />
        </svg>
      </button>
      {open && (
        <DateRangePanel
          range={range}
          id={id}
          onClose={close}
          onApply={(value) => {
            onApply(value);
            close();
          }}
        />
      )}
    </div>
  );
}
