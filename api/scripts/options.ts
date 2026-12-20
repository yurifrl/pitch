/**
 * The command line's shared rules: flag syntax, the out folder, and the one
 * place that refuses to write into the committed fixtures.
 *
 * Every command parses its flags the same way and lands its files in
 * `out/<song name>` unless told otherwise. Sharing it here keeps a command from
 * importing another command just to get it.
 */

import { basename, resolve } from "node:path";

import { UsageError } from "./errors";

/** `--name value`, `--name=value`, and repeatable flags collected as arrays. */
export function parseFlags(argv: readonly string[]): {
  flags: Record<string, string[]>;
  positionals: string[];
} {
  const flags: Record<string, string[]> = {};
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const equals = token.indexOf("=");
    const name = equals >= 0 ? token.slice(2, equals) : token.slice(2);
    const inline = equals >= 0 ? token.slice(equals + 1) : null;
    const next = argv[index + 1];
    const value = inline ?? (next !== undefined && !next.startsWith("--") ? argv[++index]! : "");
    (flags[name] ??= []).push(value);
  }
  return { flags, positionals };
}

export const first = (flags: Record<string, string[]>, name: string): string | undefined =>
  flags[name]?.[0];

export function required(flags: Record<string, string[]>, name: string): string {
  const value = first(flags, name);
  if (value === undefined || value === "") throw new UsageError(`missing --${name}`);
  return value;
}

/** Refuse a positional argument: every input this program takes is a flag. */
export function refusePositionals(positionals: readonly string[]): void {
  if (positionals.length > 0) {
    throw new UsageError(`unexpected argument "${positionals[0]}"; every input is a flag`);
  }
}

/** The committed fixtures, which no command may write into. */
const FIXTURES_DIR = resolve("fixtures");

/**
 * The folder a command writes into: `--out` when it is given, otherwise
 * `out/<song name>` next to the repo, never the song's own folder.
 */
export function outDirOf(
  requested: string | undefined,
  audioPath: string | null,
  fromDir: string | null,
): string {
  const named = audioPath ?? fromDir;
  const stem = named === null ? "song" : basename(named).replace(/\.[^.]+$/, "");
  const outDir = requested === undefined || requested === "" ? resolve("out", stem) : resolve(requested);
  if (outDir === FIXTURES_DIR || outDir.startsWith(`${FIXTURES_DIR}/`)) {
    throw new UsageError(`--out ${outDir} is inside the committed fixtures; pick another folder`);
  }
  return outDir;
}
