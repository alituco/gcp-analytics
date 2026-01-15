export type NumLike = number | string | null | undefined;

export function num(x: NumLike): number {
  if (typeof x === "number") return Number.isFinite(x) ? x : 0;
  if (typeof x === "string") {
    const n = parseFloat(x);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function pct(delta: number, base: number): number | null {
  if (!base) return null;
  return (delta / base) * 100;
}

export function money(x: NumLike) {
  const n = num(x);
  const sign = n < 0 ? "-" : "";
  const v = Math.abs(n);

  const formatted = v.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  return `${sign}$${formatted}`;
}
