/**
 * The song server's image holds what its Dockerfile copies, and nothing else.
 * A folder the server imports from but the image lacks does not fail the
 * build: the container exits at boot, on the cluster. This follows the imports
 * from the server's entry point and holds the Dockerfile to them.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const DOCKERFILE = join(ROOT, "server/api/Dockerfile");
const ENTRY = join(ROOT, "server/api/main.ts");

/** The relative imports of one source file, as written. */
function importsOf(source: string): string[] {
  return [...source.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)].map((match) => match[1]!);
}

/** The file an import names: itself, with `.ts`, or a folder's `index.ts`. */
function fileOf(from: string, specifier: string): string {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base, `${base}.ts`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`${relative(ROOT, from)} imports ${specifier}, which is not a file`);
}

/** Every file the entry point reaches through relative imports, itself included, as repo paths. */
function reachable(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of importsOf(readFileSync(file, "utf8"))) queue.push(fileOf(file, specifier));
  }
  return [...seen].map((file) => relative(ROOT, file));
}

/** The repo paths a Dockerfile copies into the image. */
function copied(dockerfile: string): string[] {
  return [...dockerfile.matchAll(/^COPY\s+(?!--from)(.+)\s+\S+\s*$/gm)].flatMap((match) => match[1]!.trim().split(/\s+/));
}

/** The reachable files no copied path holds. */
function missingFrom(dockerfile: string): string[] {
  const sources = copied(dockerfile).map((source) => source.replace(/\/$/, ""));
  return reachable(ENTRY).filter((file) => !sources.some((source) => file === source || file.startsWith(`${source}/`)));
}

describe("the song server's image", () => {
  test("copies every folder the server imports from", () => {
    expect(missingFrom(readFileSync(DOCKERFILE, "utf8"))).toEqual([]);
  });

  test("a Dockerfile without the piano client's folders is caught", () => {
    const without = readFileSync(DOCKERFILE, "utf8")
      .split("\n")
      .filter((line) => !/^COPY (piano|service) /.test(line))
      .join("\n");
    expect(missingFrom(without)).toEqual(expect.arrayContaining(["piano/client.ts", "service/client.ts"]));
  });
});
