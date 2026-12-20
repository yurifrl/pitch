/**
 * What a restart finds.
 *
 * The queue lives in the process and the songs live in Postgres, so a second
 * `createJobs` over the same database and the same volume stands in for the
 * server coming back up. Boot calls `recover()` before the first request, and
 * these are the things it has to get right: a finished song is still there, a
 * song nobody is making any more is failed, a folder no row claims is dropped,
 * a done row whose video is gone stops promising one, and a piano the last
 * process left coming is made after all, or said not to be coming.
 */

import { describe, expect, test } from "bun:test";
import { jobProgress } from "@shared/contract";
import { STORE_FILES, createJobs } from "../src/jobs";
import { DB_READY } from "./song-db";
import { PIANO_COVER, SONG_URL, fakePiano, harness, songId } from "./song-fakes";

describe.skipIf(!DB_READY)("a server that comes back up", () => {
  test("finds the song the last process finished, chart and all", async () => {
    const id = songId("survivor");
    const first = await harness();
    await first.jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await first.jobs.idle();
    const chart = await first.songs.chart(id);

    const second = createJobs(first.deps);
    expect(await second.recover()).toEqual({ interrupted: 0, strays: 0, lost: 0, pianosResumed: 0, pianosDropped: 0 });

    const view = await second.get(id);
    expect(view?.status).toBe("done");
    expect(view?.files).toEqual({ video: `/songs/${id}/video`, chart: `/songs/${id}/chart`, piano: `/songs/${id}/piano` });
    expect(await second.chart(id)).toBe(chart);
  });

  test("fails the song the last process was making, keeps the step it reached, and takes its files", async () => {
    const id = songId("midflight");
    const { deps, songs, store } = await harness();
    await songs.create({ id, youtubeUrl: SONG_URL, createdAt: deps.now() });
    await songs.update(id, { status: "pitch", reached: "pitch" });
    await store.put(id, "video", "half a song");

    const booted = createJobs(deps);
    expect(await booted.recover()).toMatchObject({ interrupted: 1 });

    const view = await booted.get(id);
    expect(view?.status).toBe("failed");
    // Failed, but at the step it had reached: the phone shows how far it got.
    expect(view?.progress).toBe(jobProgress("pitch"));
    expect(view?.error).toEqual({ code: "internal", message: "the server restarted while this song was being made" });
    expect(view?.files).toBeUndefined();
    // The row is the only thing left: a half-made video serves nobody.
    expect(store.files.size).toBe(0);
  });

  test("drops a folder no row claims, and forgets a done row whose folder is gone", async () => {
    const [kept, lost, stray] = [songId("kept"), songId("lost"), songId("stray")];
    const { deps, songs, store } = await harness();
    for (const id of [kept, lost]) {
      await songs.create({ id, youtubeUrl: SONG_URL, createdAt: deps.now() });
      await songs.update(id, { status: "done", reached: "done", chart: "{}\n", finishedAt: deps.now() });
    }
    await store.put(kept, "video", "a whole song");
    // An upload the last process never got to, and a video whose row expired
    // between the two writes: both are folders no song names.
    await store.put(stray, "upload", "nobody's");

    expect(await createJobs(deps).recover()).toEqual({ interrupted: 0, strays: 1, lost: 1, pianosResumed: 0, pianosDropped: 0 });

    expect([...store.files.keys()]).toEqual([`${kept}/${STORE_FILES.video}`]);
    expect(await songs.ids()).toEqual([kept]);
  });

  /** A done song whose piano the last process was still making, files as `files` says. */
  async function leftComing(files: ReadonlyArray<"video" | "audio">, overrides: Parameters<typeof harness>[0] = {}) {
    const id = songId("coming");
    const fake = await harness(overrides);
    await fake.songs.create({ id, youtubeUrl: SONG_URL, createdAt: fake.deps.now() });
    await fake.songs.update(id, { status: "done", reached: "done", piano: "coming", chart: "{}\n", finishedAt: fake.deps.now() });
    for (const file of files) await fake.store.put(id, file, `the song's ${file}`);
    return { id, ...fake };
  }

  test("resumes a piano the last process left coming, from the audio still in the song's folder", async () => {
    const asked: unknown[] = [];
    const { id, deps, store } = await leftComing(["video", "audio"], {
      piano: fakePiano(async (audio) => (asked.push(audio), PIANO_COVER)),
    });

    const booted = createJobs(deps);
    expect(await booted.recover()).toMatchObject({ pianosResumed: 1, pianosDropped: 0 });
    expect((await booted.get(id))?.piano).toBe("coming");
    await booted.idle();

    expect(asked).toEqual([{ path: `/songs/${id}/${STORE_FILES.audio}` }]);
    const view = await booted.get(id);
    expect(view?.piano).toBe("ready");
    expect(view?.files?.piano).toBe(`/songs/${id}/piano`);
    expect(store.files.get(`${id}/${STORE_FILES.piano}`)).toEqual(PIANO_COVER);
  });

  test("says no piano is coming when the audio it would be made from is gone", async () => {
    const { id, deps } = await leftComing(["video"]);
    const booted = createJobs(deps);
    expect(await booted.recover()).toMatchObject({ lost: 0, pianosResumed: 0, pianosDropped: 1 });

    const view = await booted.get(id);
    expect(view).toMatchObject({ status: "done", piano: "none" });
    expect(view?.files?.piano).toBeUndefined();
  });

  test("says no piano is coming when the server came back without a piano service", async () => {
    const { id, deps } = await leftComing(["video", "audio"], { piano: undefined });
    const booted = createJobs(deps);
    expect(await booted.recover()).toMatchObject({ pianosResumed: 0, pianosDropped: 1 });
    expect((await booted.get(id))?.piano).toBe("none");
  });
});
