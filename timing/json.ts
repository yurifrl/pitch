/** Narrowing helpers for service responses whose schema is only partly documented. */

/** JSON object view. The cast is safe: the `typeof`/array guards already ran. */
export function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * First string-valued field among `names`, else null.
 *
 * Numbers are not coerced: a numeric `text` is a response of another shape, and
 * turning it into "42" would hand a syllable a word nobody sang.
 */
export function stringField(object: Record<string, unknown> | null, names: readonly string[]): string | null {
  if (!object) return null;
  for (const name of names) {
    const value = object[name];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

/** First numeric field among `names`; numeric strings are accepted. */
export function numberField(object: Record<string, unknown> | null, names: readonly string[]): number | null {
  if (!object) return null;
  for (const name of names) {
    const value = object[name];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}

/** First array-valued field among `names`, else null. */
export function arrayField(object: Record<string, unknown> | null, names: readonly string[]): unknown[] | null {
  if (!object) return null;
  for (const name of names) {
    const value = object[name];
    if (Array.isArray(value)) return value;
  }
  return null;
}
