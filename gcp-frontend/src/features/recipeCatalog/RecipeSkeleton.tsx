import React from "react";
import styles from "./RecipeSkeleton.module.css";

type Variant =
  | "rows"
  | "detail"
  | "chart"
  | "form"
  | "cards"
  | "list"
  | "line"
  | "flags";

function Bars({ count }: { count: number }) {
  return (
    <div className={styles.rows}>
      {Array.from({ length: count }, (_, i) => (
        <div className={styles.row} key={i}>
          <span />
          <span />
          <span />
        </div>
      ))}
    </div>
  );
}

export default function RecipeSkeleton({
  variant = "rows",
  rows = 4,
  label,
}: {
  variant?: Variant;
  rows?: number;
  label?: string;
}) {
  if (variant === "line") {
    return (
      <span
        className={styles.line}
        role={label ? "status" : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      />
    );
  }

  return (
    <div
      className={styles.skeleton}
      role="status"
      aria-label={label ?? "Loading recipe information"}
    >
      <div className={styles[variant]} aria-hidden="true">
        {(variant === "list" ||
          variant === "detail" ||
          variant === "flags") && (
          <div className={styles.heading}>
            <span />
            <span />
          </div>
        )}
        {(variant === "list" || variant === "form") && (
          <div className={styles.controls}>
            <span />
            <span />
          </div>
        )}
        {(variant === "detail" || variant === "cards") && (
          <div className={styles.tiles}>
            {Array.from({ length: variant === "detail" ? 2 : rows }, (_, i) => (
              <div className={styles.tile} key={i}>
                <span />
                <span />
              </div>
            ))}
          </div>
        )}
        {variant === "chart" ? (
          <svg
            className={styles.plot}
            viewBox="0 0 480 200"
            preserveAspectRatio="none"
            focusable="false"
          >
            <path
              className={styles.gridLines}
              d="M0 20H480 M0 60H480 M0 100H480 M0 140H480 M0 180H480"
            />
            <polyline
              className={styles.trendLine}
              points="0,122 44,122 87,106 131,111 175,96 218,96 262,109 305,92 349,92 393,104 436,89 480,89"
            />
          </svg>
        ) : variant === "flags" ? (
          <div className={styles.panes}>
            <Bars count={rows} />
            <Bars count={rows} />
          </div>
        ) : (
          variant !== "cards" && <Bars count={rows} />
        )}
      </div>
    </div>
  );
}
