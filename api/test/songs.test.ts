/**
 * The song store against the real table.
 *
 * Everything here runs on Postgres with the migrations applied, because what
 * is being checked is exactly the half a fake would have to guess at: the
 * defaults the schema fills in, the columns a patch leaves alone, the text the
 * `json` column hands back, and which rows each boot-time sweep picks.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPool } from "../src/core/db";
import { DB_READY, freshSongs } from "./song-db";
import { songId } from "./song-fakes";

/** A fixed moment to measure the others from, so an assertion reads as a clock. */
const NOON = Date.UTC(2026, 11, 20, 12);

describe.skipIf(!DB_READY)("the song store", () => {
  test("a new song starts queued, and reads back the way it was asked for", async () => {
    const songs = await freshSongs();
    const id = songId("new");
    await songs.create({ id, youtubeUrl: "https://youtu.be/dQw4w9WgXcQ", language: "pt", timing: "elevenlabs", createdAt: NOON });

    expect(await songs.get(id)).toEqual({
      id,
      status: "queued",
      reached: "queued",
      title: null,
      duration: null,
      piano: null,
      error: null,
      createdAt: NOON,
      finishedAt: null,
    });
    expect(await songs.chart(id)).toBeNull();
    expect(await songs.get(songId("absent"))).toBeNull();
  });

  test("a patch writes the fields it carries and leaves the rest standing", async () => {
    const songs = await freshSongs();
    const id = songId("patched");
    await songs.create({ id, createdAt: NOON });

    await songs.update(id, { status: "pitch", reached: "pitch", title: "La", duration: 2 });
    await songs.update(id, { piano: "coming" });
    // A step that only moves the status rewrites nothing beside it.
    await songs.update(id, { status: "building", reached: "building" });

    expect(await songs.get(id)).toMatchObject({ status: "building", reached: "building", title: "La", duration: 2, piano: "coming" });
  });

  test("an error is one thing to the phone and two columns here, and can be taken back off", async () => {
    const songs = await freshSongs();
    const id = songId("failed");
    await songs.create({ id, createdAt: NOON });

    await songs.update(id, { status: "failed", error: { code: "too_long", message: "that song is longer than the server takes" }, finishedAt: NOON + 60_000 });
    expect(await songs.get(id)).toMatchObject({
      status: "failed",
      error: { code: "too_long", message: "that song is longer than the server takes" },
      finishedAt: NOON + 60_000,
    });

    await songs.update(id, { error: null });
    expect((await songs.get(id))?.error).toBeNull();
  });

  test("the chart comes back as the bytes the pipeline wrote", async () => {
    const songs = await freshSongs();
    const id = songId("charted");
    await songs.create({ id, createdAt: NOON });
    // `json`, not `jsonb`: the app serves this text unchanged, so the spacing
    // and the closing newline have to survive the round trip.
    const chart = `${JSON.stringify({ version: 1, phrases: [{ at: 0.2 }] }, null, 2)}\n`;

    await songs.update(id, { chart, status: "done", reached: "done", finishedAt: NOON + 1 });

    expect(await songs.chart(id)).toBe(chart);
  });

  test("a restart fails every song nobody is making, and keeps the step each reached", async () => {
    const songs = await freshSongs();
    const [running, done, already] = [songId("running"), songId("done"), songId("already")];
    await songs.create({ id: running, createdAt: NOON });
    await songs.create({ id: done, createdAt: NOON });
    await songs.create({ id: already, createdAt: NOON });
    await songs.update(running, { status: "pitch", reached: "pitch" });
    await songs.update(done, { status: "done", reached: "done", finishedAt: NOON + 1 });
    await songs.update(already, { status: "failed", error: { code: "internal", message: "boom" }, finishedAt: NOON + 1 });

    expect(await songs.failInterrupted(NOON + 2)).toEqual([running]);

    expect(await songs.get(running)).toMatchObject({
      status: "failed",
      reached: "pitch",
      error: { code: "internal", message: "the server restarted while this song was being made" },
      finishedAt: NOON + 2,
    });
    expect(await songs.get(done)).toMatchObject({ status: "done", finishedAt: NOON + 1 });
    expect(await songs.get(already)).toMatchObject({ error: { code: "internal", message: "boom" } });
  });

  test("a done song whose folder is gone is forgotten, and a failed one is left alone", async () => {
    const songs = await freshSongs();
    const [kept, lost, failed] = [songId("kept"), songId("lost"), songId("failed")];
    for (const id of [kept, lost, failed]) await songs.create({ id, createdAt: NOON });
    await songs.update(kept, { status: "done", reached: "done", finishedAt: NOON + 1 });
    await songs.update(lost, { status: "done", reached: "done", finishedAt: NOON + 1 });
    // A failed song has no files by design, so its missing folder proves nothing.
    await songs.update(failed, { status: "failed", error: { code: "internal", message: "boom" }, finishedAt: NOON + 1 });

    expect(await songs.forgetLost([kept])).toBe(1);

    expect((await songs.ids()).sort()).toEqual([kept, failed].sort());
  });

  test("a restart finds the done songs whose piano is still coming, and only those", async () => {
    const songs = await freshSongs();
    const [coming, ready, none, building] = [songId("coming"), songId("ready"), songId("none"), songId("building")];
    for (const id of [coming, ready, none, building]) await songs.create({ id, createdAt: NOON });
    await songs.update(coming, { status: "done", reached: "done", piano: "coming", finishedAt: NOON + 1 });
    await songs.update(ready, { status: "done", reached: "done", piano: "ready", finishedAt: NOON + 1 });
    await songs.update(none, { status: "done", reached: "done", piano: "none", finishedAt: NOON + 1 });
    await songs.update(building, { status: "building", reached: "building" });

    expect(await songs.pianosComing()).toEqual([coming]);
  });

  test("keeps the old piano column true exactly when the piano is ready, for the image before this one", async () => {
    const songs = await freshSongs();
    const id = songId("rollback");
    await songs.create({ id, createdAt: NOON });
    const old = async () => (await getPool().query<{ piano: boolean }>("select piano from songs where id = $1", [id])).rows[0]?.piano;
    expect(await old()).toBe(false);
    for (const [state, piano] of [["coming", false], ["ready", true], ["none", false], [null, false]] as const) {
      await songs.update(id, { piano: state });
      expect(await old()).toBe(piano);
    }
  });

  test("migration 0002 maps the old piano column to a state, and the reads do the same for rows the old image writes", async () => {
    const songs = await freshSongs();
    const [made, without, building] = [songId("made"), songId("without"), songId("building")];
    for (const id of [made, without, building]) await songs.create({ id, createdAt: NOON });
    // Rows as the image before 0002 writes them: a boolean, and no state.
    await getPool().query("update songs set status = 'done', reached = 'done', piano = true, piano_state = null where id = $1", [made]);
    await getPool().query("update songs set status = 'done', reached = 'done', piano = false, piano_state = null where id = $1", [without]);
    await getPool().query("update songs set status = 'building', reached = 'building', piano = false, piano_state = null where id = $1", [building]);

    // Read before the migration runs again: the same mapping.
    expect([(await songs.get(made))?.piano, (await songs.get(without))?.piano, (await songs.get(building))?.piano]).toEqual(["ready", "none", null]);

    await getPool().query(readFileSync(join(import.meta.dir, "..", "db", "migrations", "0002_piano_state.sql"), "utf8"));
    const { rows } = await getPool().query<{ id: string; piano_state: string | null }>("select id, piano_state from songs order by id");
    expect(Object.fromEntries(rows.map((row) => [row.id, row.piano_state]))).toEqual({ [made]: "ready", [without]: "none", [building]: null });
  });

  test("expiry takes the stopped songs asked for before the cut, and nothing else", async () => {
    const songs = await freshSongs();
    const [old, recent, running] = [songId("old"), songId("recent"), songId("running")];
    await songs.create({ id: old, createdAt: NOON });
    await songs.create({ id: recent, createdAt: NOON + 10_000 });
    await songs.create({ id: running, createdAt: NOON });
    await songs.update(old, { status: "done", reached: "done", finishedAt: NOON + 1 });
    await songs.update(recent, { status: "done", reached: "done", finishedAt: NOON + 10_001 });

    // Age counts from when the song was asked for, so one that took a long
    // time to finish cannot outlive its ttl.
    expect(await songs.expire(NOON + 5_000)).toEqual([old]);
    expect((await songs.ids()).sort()).toEqual([recent, running].sort());

    await songs.remove(recent);
    expect(await songs.ids()).toEqual([running]);
  });
});
