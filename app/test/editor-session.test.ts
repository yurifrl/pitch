import { describe, expect, test } from "bun:test";
import { openSession } from "../src/editor/session";
import { songTime } from "../src/editor/time";
import { memoryFs } from "../src/storage/fs";
import { createLibrary, SONG_FILES } from "../src/storage/library";
import { BASE, SECRET, fakeServer, sampleChart } from "./fakes";

const files = {
  video: { url: `${BASE}/songs/job-1/video`, headers: { "X-Pitch-Secret": SECRET } },
  chart: { url: `${BASE}/songs/job-1/chart`, headers: { "X-Pitch-Secret": SECRET } },
};

/** A phone with one song on it, and the file writes it sees, in order. */
async function phone() {
  const fs = memoryFs(fakeServer().fetch);
  const library = createLibrary(fs);
  await library.save("job-1", files);
  const writes: string[] = [];
  for (const method of ["write", "replace"] as const) {
    const original = fs[method];
    fs[method] = async (folder, name, text) => {
      writes.push(name);
      return original(folder, name, text);
    };
  }
  const removes: string[] = [];
  const remove = fs.remove;
  fs.remove = async (folder, name) => {
    removes.push(name ?? "*");
    return remove(folder, name);
  };
  return { fs, library, writes, removes };
}

const min = { phrase: 0, syllable: 1 } as const;
const read = async (fs: ReturnType<typeof memoryFs>, name: string) => {
  const text = await fs.read("job-1", name);
  return text === null ? null : JSON.parse(text);
};

describe("the editor's draft", () => {
  test("every change is written to chart.draft.json, and chart.json is left alone", async () => {
    const { fs, library, writes } = await phone();
    const saved = await fs.read("job-1", SONG_FILES.chart);
    const session = await openSession(library, "job-1");
    expect(session.resumed).toBe(false);
    session.apply({ type: "transpose", at: min, note: 0, by: 1 });
    await session.flush();
    expect(writes).toEqual([SONG_FILES.draft]);
    expect((await read(fs, SONG_FILES.draft)).phrases[0].syllables[1].notes[0].midi).toBe(63);
    session.apply({ type: "nudge", at: min, edge: "end", steps: -2 });
    await session.flush();
    expect((await read(fs, SONG_FILES.draft)).phrases[0].syllables[1].end).toBe(0.78);
    expect(await fs.read("job-1", SONG_FILES.chart)).toBe(saved);
  });

  test("a change that changes nothing writes nothing", async () => {
    const { library, writes } = await phone();
    const session = await openSession(library, "job-1");
    session.apply({ type: "join", at: { phrase: 0, syllable: 2 } });
    await session.flush();
    expect(writes).toEqual([]);
    expect(session.dirty()).toBe(false);
  });

  test("a quit and a reopen resumes the draft; undo is written too", async () => {
    const { fs, library } = await phone();
    const first = await openSession(library, "job-1");
    first.apply({ type: "transpose", at: min, note: 0, by: 1 });
    first.apply({ type: "split", at: min, note: 0 });
    first.undo();
    await first.flush();
    // Force-quit: the session is gone, the memory file system is not.
    const again = await openSession(createLibrary(fs), "job-1");
    expect(again.resumed).toBe(true);
    expect(again.dirty()).toBe(true);
    const syllable = again.history().present.phrases[0]!.syllables[1]!;
    expect(syllable.notes).toEqual([{ midi: 63, start: 0.4, end: 0.8 }]);
    expect(syllable).toMatchObject({ edited: true, confidence: 1 });
    expect(again.canUndo()).toBe(false);
  });

  test("Pronto writes chart.json last, updates the summary and deletes the draft", async () => {
    const { fs, library, writes, removes } = await phone();
    expect((await library.meta("job-1")).unsure).toBe(2);
    const session = await openSession(library, "job-1");
    session.apply({ type: "transpose", at: min, note: 0, by: 1 });
    writes.length = 0;
    const meta = await session.finish();

    expect(writes).toEqual([SONG_FILES.draft, SONG_FILES.meta, SONG_FILES.chart]);
    expect(removes).toEqual([SONG_FILES.draft]);
    expect(await fs.read("job-1", SONG_FILES.draft)).toBeNull();
    expect(meta?.unsure).toBe(1);
    expect((await library.meta("job-1")).unsure).toBe(1);
    const chart = await library.chart("job-1");
    expect(chart.phrases[0]!.syllables[1]!.notes[0]!.midi).toBe(63);
    // Reopened, there is nothing to resume.
    const again = await openSession(library, "job-1");
    expect(again.resumed).toBe(false);
    expect(again.history().present).toEqual(chart);
  });

  test("Pronto with nothing changed writes nothing; undone back to the start clears the draft", async () => {
    const { fs, library, writes } = await phone();
    expect(await (await openSession(library, "job-1")).finish()).toBeNull();
    expect(writes).toEqual([]);

    const session = await openSession(library, "job-1");
    session.apply({ type: "transpose", at: min, note: 0, by: 1 });
    session.undo();
    await session.finish();
    expect(await fs.read("job-1", SONG_FILES.draft)).toBeNull();
    expect(await library.chart("job-1")).toEqual(sampleChart());
  });

  test("an edit made while Pronto saves is refused, so the draft never comes back", async () => {
    const { fs, library } = await phone();
    const session = await openSession(library, "job-1");
    session.apply({ type: "transpose", at: min, note: 0, by: 1 });
    const done = session.finish();
    session.apply({ type: "nudge", at: min, edge: "end", steps: -1 });
    await done;
    await session.flush();
    expect(await fs.read("job-1", SONG_FILES.draft)).toBeNull();
    expect((await library.chart("job-1")).phrases[0]!.syllables[1]!.end).toBe(0.8);
  });

  test("a draft that cannot be read is not resumed", async () => {
    const { fs, library } = await phone();
    await fs.write("job-1", SONG_FILES.draft, "{ half a dra");
    expect(await library.draft("job-1")).toBeNull();
    const broken = { ...sampleChart(), phrases: [{ ...sampleChart().phrases[0]!, syllables: [] }] };
    await fs.write("job-1", SONG_FILES.draft, JSON.stringify(broken));
    expect((await openSession(library, "job-1")).resumed).toBe(false);
  });

  test("a song caught between removing chart.json and moving the new one in is kept, from its draft", async () => {
    const { fs, library } = await phone();
    const session = await openSession(library, "job-1");
    session.apply({ type: "transpose", at: min, note: 0, by: 1 });
    await session.flush();
    await fs.remove("job-1", SONG_FILES.chart);
    expect((await library.list()).map((song) => [song.kind, song.id])).toEqual([["ready", "job-1"]]);
    const again = await openSession(library, "job-1");
    expect(again.history().present.phrases[0]!.syllables[1]!.notes[0]!.midi).toBe(63);
    await again.finish();
    expect(await fs.read("job-1", SONG_FILES.chart)).not.toBeNull();
  });

  test("the library refuses to save a chart that is not valid", async () => {
    const { fs, library } = await phone();
    const bad = sampleChart();
    bad.phrases[0]!.syllables[1]!.start = 0.1;
    await expect(library.saveChart("job-1", bad)).rejects.toThrow("not valid");
    expect(await library.chart("job-1")).toEqual(sampleChart());
    expect(await fs.read("job-1", SONG_FILES.chart)).not.toBeNull();
  });

  test("a failed draft write is reported, and the next one clears it", async () => {
    const { fs, library } = await phone();
    const session = await openSession(library, "job-1");
    const replace = fs.replace;
    fs.replace = async () => {
      throw new Error("disk full");
    };
    session.apply({ type: "transpose", at: min, note: 0, by: 1 });
    await session.flush();
    expect(session.error()?.message).toBe("disk full");
    fs.replace = replace;
    session.apply({ type: "transpose", at: min, note: 0, by: 1 });
    await session.flush();
    expect(session.error()).toBeNull();
    expect((await read(fs, SONG_FILES.draft)).phrases[0].syllables[1].notes[0].midi).toBe(64);
  });
});

describe("songTime", () => {
  test("says a song time to the hundredth, with a comma", () => {
    expect(songTime(74.62)).toBe("1:14,62");
    expect(songTime(75.05)).toBe("1:15,05");
    expect(songTime(0)).toBe("0:00,00");
    expect(songTime(59.999)).toBe("1:00,00");
  });
});
