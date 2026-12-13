import { describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SongError } from "../server/api/jobs";
import {
  AUDIO_FILE,
  buildAudioArgs,
  buildProbeArgs,
  buildStreamsArgs,
  buildVideoArgs,
  buildYtDlpArgs,
  JS_RUNTIME,
  songFetcher,
  playerClientArg,
  tail,
  youtubeWatchUrl,
  ytDlpError,
} from "../server/api/media";

/** The argv a hostile title or link would try to break out of. */
const HOSTILE = "https://www.youtube.com/watch?v=dQw4w9WgXcQ; rm -rf / #$(whoami)";

describe("youtubeWatchUrl", () => {
  test("accepts the three shapes of watch link and rebuilds them as one", () => {
    expect(youtubeWatchUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );
    expect(youtubeWatchUrl("https://youtu.be/dQw4w9WgXcQ")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(youtubeWatchUrl("https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=42s")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );
  });

  test("drops everything the singer pasted that is not the id", () => {
    const url = youtubeWatchUrl(
      "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM123&index=4&pp=ugMICgJwdBAB",
    );
    expect(url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });

  test("rewrites a plain http link to https", () => {
    expect(youtubeWatchUrl("http://youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );
  });

  test("refuses a host that only ends with the name", () => {
    expect(youtubeWatchUrl("https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(youtubeWatchUrl("https://www.youtube.com@evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();
  });

  test("refuses anything that is not an http watch link", () => {
    for (const raw of [
      "",
      "   ",
      "dQw4w9WgXcQ",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<h1>x",
      "https://vimeo.com/123456",
      "https://www.youtube.com/watch",
      "https://www.youtube.com/watch?v=abc",
    ]) {
      expect(youtubeWatchUrl(raw)).toBeNull();
    }
  });

  test("refuses an id the alphabet does not allow, however it was encoded", () => {
    expect(youtubeWatchUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ%0Aid")).toBeNull();
    expect(youtubeWatchUrl("https://www.youtube.com/watch?v=../../etc/passwd")).toBeNull();
    expect(youtubeWatchUrl("https://youtu.be/dQw4w9WgXcQ/../..")).toBeNull();
    expect(youtubeWatchUrl("https://youtu.be/")).toBeNull();
  });

  test("refuses a link longer than a link", () => {
    const tail = "&x=" + "a".repeat(2100);
    expect(youtubeWatchUrl(`https://www.youtube.com/watch?v=dQw4w9WgXcQ${tail}`)).toBeNull();
  });
});

/** The caps every real download carries; the tests state them explicitly. */
const CAPS = { maxSeconds: 600, maxBytes: 200 * 1_048_576, maxHeight: 240 } as const;

describe("buildYtDlpArgs", () => {
  test("asks for one song, in mp4, written under the job's folder", () => {
    const args = buildYtDlpArgs({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", dir: "/data/job-1", ...CAPS });
    expect(args).toContain("--no-playlist");
    expect(args[args.indexOf("-o") + 1]).toBe(join("/data/job-1", "source.%(ext)s"));
    expect(args[args.indexOf("--merge-output-format") + 1]).toBe("mp4");
    expect(args.at(-1)).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });

  test("refuses a longer or bigger song before a byte is downloaded", () => {
    const args = buildYtDlpArgs({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", dir: "/d", maxSeconds: 300, maxBytes: 1024, maxHeight: 240 });
    expect(args[args.indexOf("--match-filter") + 1]).toBe("duration<=300");
    expect(args[args.indexOf("--max-filesize") + 1]).toBe("1024");
  });

  test("asks for the height the chart configures, in every branch of the format", () => {
    const args = buildYtDlpArgs({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", dir: "/d", ...CAPS, maxHeight: 720 });
    const format = args[args.indexOf("-f") + 1] ?? "";
    expect(format.match(/height<=720/g)).toHaveLength(3);
    expect(format).not.toContain("480");
  });

  test("names the player client as one argument, and only when asked", () => {
    const plain = buildYtDlpArgs({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", dir: "/d", ...CAPS });
    expect(plain).not.toContain("--extractor-args");
    const asked = buildYtDlpArgs({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", dir: "/d", client: "ios", ...CAPS });
    expect(asked[asked.indexOf("--extractor-args") + 1]).toBe("youtube:player_client=ios");
  });

  test("scopes the player client to the youtube extractor, as IE_KEY:ARGS", () => {
    // A bare `player_client=...` is a usage error: yt-dlp exits 2 before it
    // looks at the link, which is how every client failed in production.
    for (const client of ["default", "android", "ios", "web_safari"]) {
      const args = buildYtDlpArgs({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", dir: "/d", client, ...CAPS });
      const value = args[args.indexOf("--extractor-args") + 1] ?? "";
      expect(value).toBe(`youtube:player_client=${client}`);
      expect(value).toMatch(/^[a-z]+:[a-z_]+=[a-z_]+$/);
    }
    expect(playerClientArg("tv")).toBe("youtube:player_client=tv");
  });

  test("names deno as the JavaScript runtime that solves YouTube's challenges", () => {
    const args = buildYtDlpArgs({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", dir: "/d", ...CAPS });
    expect(JS_RUNTIME).toBe("deno");
    expect(args[args.indexOf("--js-runtimes") + 1]).toBe("deno");
    expect(args.filter((arg) => arg === "--js-runtimes")).toHaveLength(1);
  });

  test("leaves yt-dlp's warnings on, so a failure says why", () => {
    const args = buildYtDlpArgs({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", dir: "/d", ...CAPS });
    expect(args).not.toContain("--no-warnings");
  });

  test("keeps a hostile link as one argument, never as a command", () => {
    const args = buildYtDlpArgs({ url: HOSTILE, dir: "/data/job-1", ...CAPS });
    expect(args.at(-1)).toBe(HOSTILE);
    expect(args.filter((arg) => arg === HOSTILE)).toHaveLength(1);
    expect(args.some((arg) => arg.includes("whoami") && arg !== HOSTILE)).toBe(false);
  });
});

describe("buildVideoArgs", () => {
  test("scales the picture down to the cap and starts the moov atom first", () => {
    const args = buildVideoArgs({ input: "/d/source.mp4", output: "/d/video.mp4", hasVideo: true, maxHeight: 240 });
    expect(args[args.indexOf("-vf") + 1]).toBe("scale=-2:'min(240,ih)'");
    expect(args).toContain("+faststart");
    expect(args[args.indexOf("-pix_fmt") + 1]).toBe("yuv420p");
    expect(args.at(-1)).toBe("/d/video.mp4");
    expect(args).not.toContain("-shortest");
  });

  test("puts a still frame under a song that arrived without one", () => {
    const args = buildVideoArgs({ input: "/d/audio.m4a", output: "/d/video.mp4", hasVideo: false, maxHeight: 240 });
    expect(args[args.indexOf("-f") + 1]).toBe("lavfi");
    expect(args).toContain("color=c=0x101014:s=320x240:r=15");
    expect(args).toContain("-shortest");
    expect(args).not.toContain("-vf");
  });

  test("keeps a hostile path as one argument", () => {
    const args = buildVideoArgs({ input: HOSTILE, output: "/d/video.mp4", hasVideo: true, maxHeight: 240 });
    expect(args[args.indexOf("-i") + 1]).toBe(HOSTILE);
  });
});

describe("the probes and the audio cut", () => {
  test("asks ffprobe for the length, then for the stream kinds", () => {
    expect(buildProbeArgs("/d/source.mp4").at(-1)).toBe("/d/source.mp4");
    expect(buildProbeArgs("/d/source.mp4")).toContain("format=duration");
    expect(buildStreamsArgs("/d/source.mp4")).toContain("stream=codec_type");
  });

  test("cuts a mono 44.1 kHz file the services can both read", () => {
    const args = buildAudioArgs("/d/source.mp4", `/d/${AUDIO_FILE}`);
    expect(args[args.indexOf("-ac") + 1]).toBe("1");
    expect(args[args.indexOf("-ar") + 1]).toBe("44100");
    expect(args).toContain("-vn");
    expect(args.at(-1)).toBe(`/d/${AUDIO_FILE}`);
  });
});

describe("ytDlpError", () => {
  test("tells a refused address from a link that points at nothing", () => {
    expect(ytDlpError("ERROR: Sign in to confirm you're not a bot").code).toBe("youtube_blocked");
    expect(ytDlpError("ERROR: HTTP Error 403: Forbidden").code).toBe("youtube_blocked");
    expect(ytDlpError("ERROR: Video unavailable").code).toBe("youtube_unavailable");
    expect(ytDlpError("ERROR: Private video").code).toBe("youtube_unavailable");
    expect(ytDlpError("something else entirely").code).toBe("youtube_unavailable");
  });

  test("tells a song the downloader filtered out from a broken link", () => {
    expect(ytDlpError("ERROR: The uploaded video does not pass filter (duration<=600)").code).toBe("too_long");
    expect(ytDlpError("WARNING: File is larger than max-filesize (300.00MiB > 200.00MiB)").code).toBe("too_long");
  });

  test("calls a command line yt-dlp refused an internal fault, not a missing video", () => {
    const refused = [
      "Usage: yt-dlp [OPTIONS] URL [URL...]",
      "",
      'yt-dlp: error: wrong --extractor-args formatting; it should be IE_KEY:ARGS, not "player_client=web_safari"',
    ].join("\n");
    expect(ytDlpError(refused).code).toBe("internal");
    expect(ytDlpError("yt-dlp: error: no such option: --bogus").code).toBe("internal");
  });

  test("calls a missing JavaScript runtime an internal fault", () => {
    const stderr = [
      "WARNING: [youtube] No supported JavaScript runtime could be found. Only deno is enabled by default",
      "ERROR: [youtube] dQw4w9WgXcQ: Requested format is not available",
    ].join("\n");
    expect(ytDlpError(stderr).code).toBe("internal");
  });

  test("still names a refusal or a missing video when a runtime warning rides along", () => {
    const warning = "WARNING: [youtube] No supported JavaScript runtime could be found.";
    expect(ytDlpError(`${warning}\nERROR: Sign in to confirm you're not a bot`).code).toBe("youtube_blocked");
    expect(ytDlpError(`${warning}\nERROR: Video unavailable`).code).toBe("youtube_unavailable");
  });

  test("carries a message the phone can show", () => {
    expect(ytDlpError("ERROR: Sign in to confirm you're not a bot").message).toContain("refused");
    expect(ytDlpError("ERROR: Video unavailable").message).toContain("no such video");
  });
});

describe("tail", () => {
  test("keeps the last lines of a complaint on one log line", () => {
    expect(tail("a\n\n  b  \nc\nd\ne\nf\ng")).toBe("c | d | e | f | g");
    expect(tail("one\ntwo\nthree", 1)).toBe("three");
    expect(tail("")).toBe("");
  });
});

describe("songFetcher's downloader", () => {
  test("logs every failed client's own complaint and gives up with the mapped code", async () => {
    const root = await mkdtemp(join(tmpdir(), "pitch-ytdlp-"));
    try {
      // A stand-in yt-dlp that refuses its command line the way the real one did.
      const fake = join(root, "yt-dlp");
      await writeFile(
        fake,
        '#!/bin/sh\necho "Usage: yt-dlp [OPTIONS] URL [URL...]" >&2\necho "yt-dlp: error: wrong --extractor-args formatting" >&2\nexit 2\n',
      );
      await chmod(fake, 0o755);
      const lines: string[] = [];
      const fetchSong = songFetcher({ ...CAPS, ytDlp: fake, clients: ["default", "ios"], log: (line) => lines.push(line) });
      const failure = await fetchSong({
        dir: join(root, "job"),
        youtubeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        signal: new AbortController().signal,
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(SongError);
      expect((failure as SongError).code).toBe("internal");
      expect(lines).toEqual([
        "yt-dlp: client default failed with 2: Usage: yt-dlp [OPTIONS] URL [URL...] | yt-dlp: error: wrong --extractor-args formatting",
        "yt-dlp: client ios failed with 2: Usage: yt-dlp [OPTIONS] URL [URL...] | yt-dlp: error: wrong --extractor-args formatting",
        "yt-dlp: giving up as internal: yt-dlp: error: wrong --extractor-args formatting",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
