/** Format a duration in seconds as `m:ss`. */
export function formatSecs(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "0:00";
  const mins = Math.floor(val / 60);
  const secs = Math.floor(val % 60);
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

/** Format a byte count as a human readable size (Bytes, KB, or MB). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 Bytes";
  const units = ["Bytes", "KB", "MB"];
  const scaleToUnit = (idx: number) => Number((bytes / 1024 ** idx).toFixed(2));

  let unitIndex = Math.min(
    Math.max(0, Math.floor(Math.log(bytes) / Math.log(1024))),
    units.length - 1,
  );
  let scaled = scaleToUnit(unitIndex);
  if (scaled >= 1024 && unitIndex < units.length - 1) {
    unitIndex++;
    scaled = scaleToUnit(unitIndex);
  }
  return `${scaled} ${units[unitIndex]}`;
}
