/**
 * What a restart finds.
 *
 * The queue lives in the process and the songs live in Postgres, so a second
 * `createJobs` over the same database and the same volume stands in for the
 * server coming back up. Boot calls `recover()` before the first request, and
 * these are the four things it has to get right: a finished song is still
 * there, a song nobody is making any more is failed, a folder no row claims is
 * dropped, and a done row whose video is gone stops promising one.
 */

import { describe, expect, test } from "bun:test";
import { jobProgress } from "@shared/contract";
import { STORE_FILES, createJobs } from "../src/jobs";
import { DB_READY } from "./song-db";
import { SONG_URL, harness, songId } from "./song-fakes";

describe.skipIf(!DB_READY)("a server that comes back up", () => {
  test("finds the song the last process finished, chart and all", async () => {
    const id = songId("survivor");
    const first = await harness();
    await first.jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await first.jobs.idle();
    const chart = await first.songs.chart(id);

    const second = createJobs(first.deps);
    expect(await second.recover()).toEqual({ interrupted: 0, strays: 0, lost: 0 });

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

    expect(await createJobs(deps).recover()).toEqual({ interrupted: 0, strays: 1, lost: 1 });

    expect([...store.files.keys()]).toEqual([`${kept}/${STORE_FILES.video}`]);
    expect(await songs.ids()).toEqual([kept]);
  });
});
