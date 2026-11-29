/** Format a 0–1 fraction as a percentage string. */
export function pct(fraction: number, digits = 1): string {
  return `${(fraction * 100).toFixed(digits)}%`;
}

/** Format a value that is already in display units with an explicit sign. */
export function signed(value: number, digits = 1, unit = '%'): string {
  const rounded = Number(value.toFixed(digits));
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return `${sign}${Math.abs(rounded).toFixed(digits)}${unit}`;
}
