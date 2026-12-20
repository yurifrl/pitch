/**
 * The app bundles whatever `src/` imports, and the shared package's test
 * signals (`@shared/audio/signals`) sit beside the synth the demo voice uses,
 * one import away from a screen. They are PCM generators nothing on a phone
 * plays, so the tests keep them and `src/` does not: the door file that once
 * hid them is gone, and the `@shared/*` alias puts every shared module within
 * reach of every file.
 */

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SRC = resolve(import.meta.dir, "../src");
/** The shared module only a test may import. */
const TEST_ONLY = "@shared/audio/signals";

/** The modules a source names, as written: `import`, `export … from`, `import(…)`. */
function importsOf(source: string): string[] {
  return [...source.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((match) => match[1]!);
}

/** The files under `src/` that import a module, as paths from `src/`. */
function reaching(module: string): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name))
    .filter((name) => importsOf(readFileSync(join(SRC, name), "utf8")).includes(module));
}

describe("the app's bundle", () => {
  test("no file under src reaches the shared package's test signals", () => {
    expect(reaching(TEST_ONLY)).toEqual([]);
  });

  test("the scan sees an import, written either way", () => {
    // A scan that matches nothing is green for the wrong reason, so hold it to
    // an import the app really has, and to the dynamic form it has none of.
    expect(reaching("@shared/audio/score")).toContain("sing/scoring.ts");
    expect(importsOf(`const { sine } = await import("${TEST_ONLY}");`)).toContain(TEST_ONLY);
  });
});
