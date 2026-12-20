/** A time on the song as the editor's start and end rows show it: 74.62 → "1:14,62". Pure. */
export function songTime(seconds: number): string {
  const hundredths = Math.max(0, Math.round(seconds * 100));
  const minutes = Math.floor(hundredths / 6000);
  const rest = hundredths % 6000;
  return `${minutes}:${String(Math.floor(rest / 100)).padStart(2, "0")},${String(rest % 100).padStart(2, "0")}`;
}
