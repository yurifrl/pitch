/** Numbers and dates as the screens say them, in Portuguese. Pure. */

/** 228 → "3:48". */
export function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, "0")}`;
}

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** When a song was last sung, relative to now: "cantada hoje", "ontem", "há 3 dias", "em 12/11". */
export function lastSungLabel(iso: string | null, now: Date): string {
  if (iso === null) return "ainda não cantada";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "ainda não cantada";
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  if (days <= 0) return "cantada hoje";
  if (days === 1) return "cantada ontem";
  if (days < 7) return `há ${days} dias`;
  return `em ${String(at.getDate()).padStart(2, "0")}/${String(at.getMonth() + 1).padStart(2, "0")}`;
}

/** Bytes as the settings screen shows them: "0 MB", "23 MB", "1,2 GB". */
export function formatBytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  if (mb < 1000) return `${Math.round(mb)} MB`;
  return `${(mb / 1000).toFixed(1).replace(".", ",")} GB`;
}

/** "1 música", "5 músicas". */
export function songCount(count: number): string {
  return count === 1 ? "1 música" : `${count} músicas`;
}

/** Lines that hold a word, as the lyrics card counts them. */
export function lyricLines(lyrics: string): number {
  return lyrics.split(/\r?\n/).filter((line) => line.trim() !== "").length;
}
