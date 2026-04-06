import React from "react";

interface CircularProgressProps {
  percent: number;
  size?: number;
  strokeWidth?: number;
  label?: string;
}

export default function CircularProgress({
  percent,
  size = 60,
  strokeWidth = 5,
  label = "vs Budget",
}: CircularProgressProps) {
  const radius = (size - strokeWidth) / 2;
  const circumference = radius * 2 * Math.PI;
  // For values over 100%, show a full circle (percent >= 100 fills completely)
  const displayPercent = Math.min(Math.max(percent, 0), 100);
  const offset = circumference - (displayPercent / 100) * circumference;

  // Color based on performance
  const getColor = () => {
    if (percent >= 100) return "#00dc5a"; // Green - at or above budget
    if (percent >= 95) return "#fbbf24"; // Amber - close to budget
    return "#ef4444"; // Red - below budget
  };

  const color = getColor();

  return (
    <div className="d-flex flex-column align-items-center">
      <div style={{ position: "relative", width: size, height: size }}>
        <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
          {/* Background circle */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.1)"
            strokeWidth={strokeWidth}
          />
          {/* Progress circle */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            strokeLinecap="round"
            style={{ transition: "stroke-dashoffset 0.5s ease" }}
          />
        </svg>
        {/* Center text */}
        <div
          style={{
            position: "absolute",
            top: "50%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            textAlign: "center",
          }}
        >
          <span
            className="fw-semibold"
            style={{ fontSize: size * 0.22, color }}
          >
            {percent.toFixed(1)}%
          </span>
        </div>
      </div>
      <span className="text-muted fs-10 mt-1">{label}</span>
    </div>
  );
}
