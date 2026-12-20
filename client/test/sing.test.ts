import { describe, expect, test } from "bun:test";

import { SongScoring } from "../src/sing/scoring";
import { SongClock, JUMP_SECONDS, MAX_EXTRAPOLATION_SECONDS } from "../src/sing/clock";
import { createFakeSource } from "../src/mic/fake-source";
import { DEMO_SINGER, demoChart, singerAt, singThrough } from "../src/sing/demo-song";
import { GAP_PX_PER_SECOND, drawnMidi, noteAt, phraseAt, phraseView, shiftPhrase, songStrip, stripX, tileAt, tileOnShow, topAt } from "../src/sing/display";
import { SWAP_MOVED_SECONDS, silentPlayer, videoPlayer, type VideoPort } from "../src/sing/player";
import { offLabel, resultsOf } from "../src/sing/results";
import { scrollX, StageScroll, timeAtScroll } from "../src/sing/scroll";
import { LOOP_LEAD_SECONDS, LOOP_TAIL_SECONDS, SingSession } from "../src/sing/session";

const playing = (position: number, rate = 1) => ({ position, playing: true, rate });

describe("SongClock", () => {
  test("runs on between the player's reports, at the playback rate", () => {
    const clock = new SongClock();
    expect(clock.read(playing(10), 100)).toBe(10);
    // Three frames with no new report: the clock moves on by itself.
    expect(clock.read(playing(10), 100.016)).toBeCloseTo(10.016, 6);
    expect(clock.read(playing(10), 100.1)).toBeCloseTo(10.1, 6);
    // Slowed down, a second of wall time is three quarters of a second of song.
    const slow = new SongClock();
    slow.read(playing(20, 0.75), 0);
    expect(slow.read(playing(20, 0.75), 0.4)).toBeCloseTo(20.3, 6);
    // A player that stops reporting while it says it plays has stalled: the clock waits for it.
    expect(slow.read(playing(20, 0.75), 5)).toBeCloseTo(20 + MAX_EXTRAPOLATION_SECONDS * 0.75, 6);
  });

  test("never runs back when a report comes in a little behind", () => {
    const clock = new SongClock();
    clock.read(playing(10), 0);
    const ahead = clock.read(playing(10), 0.2);
    expect(ahead).toBeCloseTo(10.2, 6);
    // The player reports 10.15 at 0.21: late, but not a jump.
    const next = clock.read(playing(10.15), 0.21);
    expect(next).toBeGreaterThanOrEqual(ahead);
    // And it follows the player again from there.
    expect(clock.read(playing(10.15), 0.31)).toBeCloseTo(10.25, 6);
  });

  test("follows a jump the player made by itself", () => {
    const clock = new SongClock();
    clock.read(playing(50), 0);
    expect(clock.read(playing(12), 0.05)).toBe(12);
    expect(clock.read(playing(12 + JUMP_SECONDS * 2), 0.1)).toBe(12 + JUMP_SECONDS * 2);
  });

  test("a seek moves the clock at once and ignores the player's stale reports", () => {
    const clock = new SongClock();
    clock.read(playing(40), 0);
    clock.seek(5, 0.1);
    // The player still says 40.1 for a few frames.
    expect(clock.read(playing(40.1), 0.116)).toBeCloseTo(5.016, 6);
    expect(clock.read(playing(40.12), 0.132)).toBeCloseTo(5.032, 6);
    // Then it lands.
    expect(clock.read(playing(5.03), 0.14)).toBeCloseTo(5.032, 3);
    expect(clock.read(playing(5.03), 0.24)).toBeCloseTo(5.13, 6);
  });

  test("paused, it shows where the player is", () => {
    const clock = new SongClock();
    expect(clock.read({ position: 3, playing: false, rate: 1 }, 0)).toBe(3);
    expect(clock.read({ position: 3, playing: false, rate: 1 }, 5)).toBe(3);
  });

  test("keeps a stepping player within a frame of the truth", () => {
    let now = 0;
    const player = silentPlayer(200, () => now, 0.1);
    player.play();
    const clock = new SongClock();
    let worst = 0;
    for (now = 0; now < 30; now += 1 / 60) {
      const t = clock.read({ position: player.position, playing: player.playing, rate: player.rate }, now);
      worst = Math.max(worst, Math.abs(t - now));
    }
    expect(worst).toBeLessThan(0.02);
  });
});

describe("SingSession", () => {
  const chart = demoChart();

  function session() {
    let now = 0;
    const player = silentPlayer(chart.source.duration, () => now);
    const sing = new SingSession(chart, player);
    return { sing, player, tick: (dt: number) => (now += dt), now: () => now };
  }

  test("the video's position drives the phrase on show", () => {
    const { sing, tick, now } = session();
    sing.play();
    tick(chart.phrases[1]!.start + 0.1);
    const frame = sing.frame(now());
    expect(frame.t).toBeCloseTo(chart.phrases[1]!.start + 0.1, 6);
    expect(frame.phrase).toBe(1);
  });

  test("a phrase loop goes back before the phrase and judges it afresh", () => {
    const { sing, tick, now } = session();
    const phrase = chart.phrases[0]!;
    sing.play();
    // Sing the first phrase badly: a tritone off.
    for (let t = 0; t < phrase.end + 0.4; t += 0.025) {
      tick(0.025);
      sing.frame(now());
      const midi = singerAt(chart, sing.frame(now()).t, { cents: 600 });
      sing.hearAt(sing.frame(now()).t, midi);
    }
    expect(sing.scoring.syllable(0, 0).colour).toBe("red");
    sing.loop(0, now());
    const back = sing.frame(now());
    expect(back.t).toBeCloseTo(phrase.start - LOOP_LEAD_SECONDS, 6);
    expect(back.loop).toBe(0);
    // The phrase's scoring is gone: nothing is coloured until it is sung again.
    expect(sing.scoring.syllable(0, 0).colour).toBeNull();
    // Sung well this round, it goes green.
    while (sing.frame(now()).t < phrase.end + 0.2) {
      tick(0.025);
      const t = sing.frame(now()).t;
      sing.hearAt(t, singerAt(chart, t));
    }
    expect(sing.scoring.syllable(0, 0).colour).toBe("green");
    // Past the tail it goes round again, and the round starts from nothing.
    tick(LOOP_TAIL_SECONDS);
    const again = sing.frame(now());
    expect(again.t).toBeCloseTo(phrase.start - LOOP_LEAD_SECONDS, 6);
    expect(sing.scoring.syllable(0, 0).colour).toBeNull();
    expect(again.ended).toBe(false);
  });

  test("a seek back forgets what follows; a seek forward keeps what was sung", () => {
    const { sing, tick, now } = session();
    sing.play();
    singThrough(chart, (t, midi) => sing.hearAt(t, midi), DEMO_SINGER, 0, chart.phrases[1]!.end + 0.5);
    tick(chart.phrases[1]!.end + 0.5);
    sing.frame(now());
    expect(sing.scoring.syllable(1, 0).colour).not.toBeNull();
    sing.seek(chart.phrases[1]!.start - 0.5, now());
    expect(sing.scoring.syllable(1, 0).colour).toBeNull();
    expect(sing.scoring.syllable(0, 0).colour).not.toBeNull();
    sing.seek(chart.phrases[3]!.start, now());
    expect(sing.scoring.syllable(0, 0).colour).not.toBeNull();
  });

  test("ends after the last phrase, but never while a phrase loops", () => {
    const { sing, tick, now } = session();
    sing.play();
    tick(chart.phrases.at(-1)!.end + 2.5);
    expect(sing.frame(now()).ended).toBe(true);
    sing.loop(5, now());
    expect(sing.frame(now()).ended).toBe(false);
  });

  test("the demo microphone sings the chart through the detector, on the song's time", async () => {
    const { sing, tick, now } = session();
    const source = createFakeSource({ midiAt: () => singerAt(chart, sing.now, DEMO_SINGER) });
    sing.play();
    await source.start((reading) => sing.hear(reading, now()));
    tick(chart.phrases[0]!.start + 0.1);
    sing.frame(now());
    // The microphone hands its readings over five at a time, every 50 ms.
    for (let burst = 0; burst < 6; burst++) {
      tick(0.05);
      sing.frame(now());
      source.feed(0.05);
    }
    const frame = sing.frame(now());
    expect(frame.judgement?.phrase).toBe(0);
    expect(frame.judgement?.target).toBe(chart.phrases[0]!.syllables[0]!.notes[0]!.midi);
    // Each reading is placed where it was sung, 10 ms apart, not bunched where its burst arrived.
    const times = sing.voice(chart.phrases[0]!).map((reading) => reading.t).slice(5);
    expect(times.length).toBeGreaterThan(15);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeCloseTo(0.01, 6);
    source.stop();
  });
});

describe("octave shift", () => {
  const chart = demoChart();

  test("moves the drawn notes and the note names, not the chart", () => {
    const view = phraseView(chart, 0, 1);
    expect(view.phrase.syllables[3]!.notes[0]!.midi).toBe(chart.phrases[0]!.syllables[3]!.notes[0]!.midi + 12);
    expect(chart.phrases[0]!.syllables[3]!.notes[0]!.midi).toBe(64);
    expect(view.target).toBe(57 + 12);
    const screen = view.layout.screens[0]!;
    expect(noteAt(screen, chart.phrases[0]!.syllables[3]!.start + 0.1)).toBe(64 + 12);
    expect(shiftPhrase(chart.phrases[0]!, 0)).toBe(chart.phrases[0]!);
  });

  test("draws the voice on the shifted note it sings, in any octave", () => {
    const view = phraseView(chart, 0, -1);
    const luz = chart.phrases[0]!.syllables[3]!;
    expect(drawnMidi(view, luz.start + 0.1, 64.2)).toBeCloseTo(52.2, 6);
    expect(drawnMidi(view, luz.start + 0.1, 76.2)).toBeCloseTo(52.2, 6);
  });

  test("never changes the score: the shift reaches only the drawing, and any octave scores the same", () => {
    // The screen's shift goes through `phraseView` alone, which leaves the chart the scorer reads as it was.
    const before = JSON.stringify(chart);
    for (const shift of [-1, 1]) for (let i = 0; i < chart.phrases.length; i += 1) phraseView(chart, i, shift);
    expect(JSON.stringify(chart)).toBe(before);
    // Singing the whole song an octave low or high scores what singing it in place does.
    const scoreOf = (octave: number) => {
      const scoring = new SongScoring(chart);
      singThrough(chart, (t, midi) => scoring.feed(t, midi), { ...DEMO_SINGER, octave });
      return scoring.final().score;
    };
    expect(scoreOf(-1)).toBeCloseTo(scoreOf(0), 6);
    expect(scoreOf(1)).toBeCloseTo(scoreOf(0), 6);
    expect(scoreOf(0)).toBeGreaterThan(50);
  });
});

/** The demo song with gaps of 0.3 s, as real songs often have. */
function tightChart() {
  const chart = demoChart();
  let shift = 0;
  chart.phrases = chart.phrases.map((phrase, i) => {
    if (i > 0) shift += phrase.start - chart.phrases[i - 1]!.end - 0.3;
    const move = (x: number) => x - shift;
    return {
      ...phrase,
      start: move(phrase.start),
      end: move(phrase.end),
      syllables: phrase.syllables.map((syllable) => ({
        ...syllable,
        start: move(syllable.start),
        end: move(syllable.end),
        notes: syllable.notes.map((note) => ({ ...note, start: move(note.start), end: move(note.end) })),
      })),
    };
  });
  return chart;
}

describe("tight gaps and headphone delay", () => {
  const chart = tightChart();

  test("looping a phrase keeps how the phrase before it was sung", () => {
    let now = 0;
    const sing = new SingSession(chart, silentPlayer(60, () => now));
    sing.play();
    const until = chart.phrases[2]!.end + 0.5;
    for (; now < until; now += 0.025) {
      const t = sing.frame(now).t;
      sing.hearAt(t, singerAt(chart, t, DEMO_SINGER));
    }
    const before = chart.phrases[1]!.syllables.map((_, s) => sing.scoring.syllable(1, s));
    sing.loop(2, now);
    // Round after round over the lead-in, which runs over the end of phrase 1.
    for (const end = now + 12; now < end; now += 0.025) {
      const t = sing.frame(now).t;
      sing.hearAt(t, singerAt(chart, t, { cents: 300 }));
    }
    expect(chart.phrases[1]!.syllables.map((_, s) => sing.scoring.syllable(1, s))).toEqual(before);
    expect(sing.frame(now).whole).toBe(true);
  });

  test("a run that starts with a loop, or skips ahead, is not whole", () => {
    let now = 0;
    const looped = new SingSession(chart, silentPlayer(60, () => now));
    looped.loop(3, now);
    expect(looped.frame(now).whole).toBe(false);
    const skipping = new SingSession(chart, silentPlayer(60, () => now));
    skipping.seek(chart.phrases[2]!.start, now);
    expect(skipping.frame(now).whole).toBe(false);
  });

  test("with a 120 ms delay, the adapter scores what one whole-song scorer does", async () => {
    const { SingingScorer } = await import("../../shared/src/audio/score");
    const late = { ...DEMO_SINGER, lateBy: 0.16 };
    const scoring = new SongScoring(chart, { latencyMs: 120 });
    const whole = new SingingScorer(chart, { latencyMs: 120 });
    singThrough(chart, (t, midi) => {
      scoring.feed(t, midi);
      whole.feed(t, midi === null ? null : { midi });
    }, late);
    expect(scoring.final().score).toBeCloseTo(whole.final().score, 6);
  });

  test("the voice is drawn at the time it was sung, the delay taken off", () => {
    let now = 0;
    const sing = new SingSession(chart, silentPlayer(60, () => now), { latencyMs: 120 });
    sing.hearAt(3, 60);
    expect(sing.voice(chart.phrases[0]!)[0]!.t).toBeCloseTo(2.88, 6);
    expect(sing.latencySeconds).toBeCloseTo(0.12, 6);
  });

  test("a seek back to just past a phrase's end judges that phrase again, not twice", () => {
    const scoring = new SongScoring(chart, { latencyMs: 120 });
    const end = chart.phrases[0]!.end;
    singThrough(chart, (t, midi) => scoring.feed(t, midi), DEMO_SINGER, 0, end + 0.3);
    const once = scoring.syllable(0, 6);
    scoring.resetFrom(end + 0.05);
    singThrough(chart, (t, midi) => scoring.feed(t, midi), DEMO_SINGER, end + 0.05, end + 0.3);
    // Reset with the readings that follow: what it hears again is only the tail, never added to the first pass.
    expect(scoring.syllable(0, 6).score ?? 0).toBeLessThanOrEqual(once.score ?? 0);
  });
});

describe("results", () => {
  const chart = demoChart();

  function run(singer = DEMO_SINGER) {
    const scoring = new SongScoring(chart);
    singThrough(chart, (t, midi) => scoring.feed(t, midi), singer);
    return scoring.final();
  }

  test("a clean singer scores near 100 and misses nothing", () => {
    const result = resultsOf(chart, run({}), 1);
    expect(result.score).toBeGreaterThanOrEqual(98);
    expect(result.missed).toEqual([]);
    expect(result.shares.green).toBe(100);
    expect(result.phrases).toBe(chart.phrases.length);
  });

  test("the demo singer: shares add to 100, missed phrases carry coloured words", () => {
    const final = run();
    const result = resultsOf(chart, final, 0.75);
    expect(result.score).toBe(Math.round(final.score));
    expect(result.shares.green + result.shares.amber + result.shares.red).toBe(100);
    expect(result.shares.green).toBeGreaterThan(0);
    expect(result.shares.amber).toBeGreaterThan(0);
    expect(result.shares.red).toBeGreaterThan(0);
    expect(result.rate).toBe(0.75);
    for (const missed of result.missed) {
      expect(final.phrases[missed.index]!.missed).toBe(true);
      expect(missed.start).toBe(chart.phrases[missed.index]!.start);
      const text = missed.words.map((word) => word.map((part) => part.text).join("")).join(" ");
      expect(text.length).toBeGreaterThan(0);
      expect(missed.off).toBe(missed.words.flat().filter((part) => part.colour === "red").length);
    }
  });

  test("a silent singer misses every phrase, all red", () => {
    const result = resultsOf(chart, run({ skip: () => true }), 1);
    expect(result.score).toBe(0);
    expect(result.shares).toEqual({ green: 0, amber: 0, red: 100 });
    expect(result.missed.map((phrase) => phrase.index)).toEqual(chart.phrases.map((_, i) => i));
  });

  test("the score equals the scorer's own for the same singing", async () => {
    const { SingingScorer } = await import("../../shared/src/audio/score");
    const whole = new SingingScorer(chart);
    singThrough(chart, (t, midi) => whole.feed(t, midi === null ? null : { midi }));
    expect(run().score).toBeCloseTo(whole.final().score, 6);
  });

  test("labels", () => {
    expect(offLabel(1)).toBe("1 sílaba fora");
    expect(offLabel(2)).toBe("2 sílabas fora");
    expect(phraseAt(chart.phrases, 0)).toBe(0);
  });
});

describe("the moving strip", () => {
  const chart = demoChart();
  const tiles = songStrip(chart, 0);

  test("every phrase is on it, in order, none on top of another", () => {
    expect(new Set(tiles.map((tile) => tile.view.index)).size).toBe(chart.phrases.length);
    for (let i = 1; i < tiles.length; i += 1) {
      const before = tiles[i - 1]!;
      const tile = tiles[i]!;
      expect(tile.start).toBeGreaterThanOrEqual(before.start);
      expect(tile.offset + tile.firstX).toBeGreaterThan(before.offset + before.lastX);
    }
  });

  test("every phrase shares one grid, so the rows never move", () => {
    const heights = new Set(tiles.map((tile) => tile.view.layout.stage.rowHeight));
    const counts = new Set(tiles.map((tile) => tile.view.layout.stage.rows.length));
    expect(heights.size).toBe(1);
    expect(counts.size).toBe(1);
  });

  test("the place on the strip only moves forward, and never jumps", () => {
    const end = tiles.at(-1)!.end + 1;
    let last = stripX(tiles, 0);
    for (let t = 0; t <= end; t += 1 / 60) {
      const x = stripX(tiles, t);
      expect(x).toBeGreaterThanOrEqual(last - 12);
      expect(x - last).toBeLessThan(40);
      last = x;
    }
    expect(last).toBeCloseTo(tiles.at(-1)!.offset + tiles.at(-1)!.lastX, 3);
  });

  test("in a silence the gutter turns to the next phrase half way across", () => {
    const at = tiles.findIndex((tile, i) => tiles[i + 1] !== undefined && tiles[i + 1]!.start - tile.end > 0.2);
    expect(at).toBeGreaterThanOrEqual(0);
    const tile = tiles[at]!;
    const gap = tiles[at + 1]!.start - tile.end;
    expect(tileAt(tiles, tile.end + gap * 0.9)).toBe(at);
    expect(tileOnShow(tiles, tile.end + gap * 0.25)).toBe(at);
    expect(tileOnShow(tiles, tile.end + gap * 0.75)).toBe(at + 1);
  });

  test("the rows stand still while a phrase is sung and slide to the next one's range in the silence", () => {
    const at = tiles.findIndex((tile, i) => {
      const next = tiles[i + 1];
      return next !== undefined && next.start - tile.end > 0.2 && next.view.layout.stage.top !== tile.view.layout.stage.top;
    });
    if (at < 0) return;
    const tile = tiles[at]!;
    const next = tiles[at + 1]!;
    const from = tile.view.layout.stage.top;
    const to = next.view.layout.stage.top;
    expect(topAt(tiles, (tile.start + tile.end) / 2)).toBe(from);
    expect(topAt(tiles, tile.end)).toBe(from);
    const half = topAt(tiles, (tile.end + next.start) / 2);
    expect(half).toBeCloseTo((from + to) / 2, 5);
    expect(topAt(tiles, next.start)).toBe(to);
  });
});

describe("scrolling the stage", () => {
  const chart = demoChart();
  const tiles = songStrip(chart, 0);
  const duration = chart.source.duration;

  function scrolled(start: number, play: boolean) {
    let now = 0;
    const sing = new SingSession(chart, silentPlayer(duration, () => now));
    sing.seek(start, now);
    if (play) sing.play();
    sing.frame(now);
    const scroll = new StageScroll(sing);
    return {
      sing,
      scroll,
      at: (seconds: number) => {
        now = seconds;
        return sing.frame(now);
      },
    };
  }

  test("the place scrolled to is the place on the strip: the words stay under the finger", () => {
    for (let t = 0; t <= duration; t += 0.05) {
      const x = scrollX(tiles, t);
      expect(scrollX(tiles, timeAtScroll(tiles, x, duration))).toBeCloseTo(x, 3);
    }
  });

  test("a word's width is the word's time; before the first word and after the last, a silence's", () => {
    const word = tiles[0]!.shown.syllables[0]!;
    const from = scrollX(tiles, word.start);
    expect(timeAtScroll(tiles, from + word.box.width, duration)).toBeCloseTo(word.end, 3);
    expect(timeAtScroll(tiles, from - GAP_PX_PER_SECOND, duration)).toBeCloseTo(word.start - 1, 3);
    const end = tiles.at(-1)!.end;
    expect(timeAtScroll(tiles, scrollX(tiles, end) + GAP_PX_PER_SECOND, duration)).toBeCloseTo(end + 1, 3);
  });

  test("scrolling forward goes on in the song, back goes back, by the strip's own scale", () => {
    const phrase = chart.phrases[2]!;
    const { scroll, at } = scrolled(phrase.start, false);
    scroll.begin(tiles, duration);
    const x = scrollX(tiles, phrase.start);
    const ahead = scroll.to(40, 0);
    expect(ahead).toBeGreaterThan(phrase.start);
    expect(scrollX(tiles, ahead)).toBeCloseTo(x + 40, 3);
    expect(at(0).t).toBeCloseTo(ahead, 6);
    const back = scroll.to(-40, 0);
    expect(back).toBeLessThan(phrase.start);
    expect(scrollX(tiles, back)).toBeCloseTo(x - 40, 3);
    expect(at(0).t).toBeCloseTo(back, 6);
    // Every move is measured from where the stage was taken hold of, not added up.
    expect(scroll.to(40, 0)).toBeCloseTo(ahead, 6);
    scroll.end();
  });

  test("it stops at the start and at the end of the song", () => {
    const { scroll, at } = scrolled(3, false);
    scroll.begin(tiles, duration);
    expect(scroll.to(-1e6, 0)).toBe(0);
    expect(at(0).t).toBe(0);
    expect(scroll.to(1e6, 0)).toBe(duration);
    scroll.end();
  });

  test("a playing song holds still while held, and plays on from the new place on release", () => {
    const phrase = chart.phrases[1]!;
    const { sing, scroll, at } = scrolled(phrase.start, true);
    at(0.5);
    scroll.begin(tiles, duration);
    const to = scroll.to(-60, 0.5);
    // Held: time passes, the song does not.
    expect(at(2).t).toBeCloseTo(to, 6);
    expect(at(2).playing).toBe(false);
    scroll.end();
    expect(sing.playing).toBe(true);
    // From there on it runs at the wall's pace, with no jump either way.
    let last = at(2).t;
    expect(last).toBeCloseTo(to, 6);
    for (let wall = 2; wall < 3; wall += 1 / 60) {
      const t = at(wall).t;
      expect(t - last).toBeGreaterThanOrEqual(0);
      expect(t - last).toBeLessThan(1 / 60 + 1e-6);
      last = t;
    }
    expect(last).toBeCloseTo(to + 1, 1);
  });

  test("a paused song stays paused after a scroll", () => {
    const { sing, scroll, at } = scrolled(10, false);
    scroll.begin(tiles, duration);
    const to = scroll.to(120, 0);
    scroll.end();
    expect(sing.playing).toBe(false);
    expect(at(5).t).toBeCloseTo(to, 6);
  });

  test("a scroll is a seek for the score: back forgets what follows", () => {
    const { sing, scroll, at } = scrolled(0, true);
    singThrough(chart, (t, midi) => sing.hearAt(t, midi), DEMO_SINGER, 0, chart.phrases[1]!.end + 0.5);
    at(chart.phrases[1]!.end + 0.5);
    expect(sing.scoring.syllable(1, 0).colour).not.toBeNull();
    scroll.begin(tiles, duration);
    scroll.to(scrollX(tiles, chart.phrases[1]!.start - 0.5) - scrollX(tiles, sing.now), 0);
    scroll.end();
    expect(sing.scoring.syllable(1, 0).colour).toBeNull();
    expect(sing.scoring.syllable(0, 0).colour).not.toBeNull();
  });
});

describe("repeating a stretch of the song", () => {
  const chart = demoChart();

  function started() {
    let now = 0;
    const sing = new SingSession(chart, silentPlayer(60, () => now));
    sing.play();
    return {
      sing,
      at: (seconds: number) => {
        now = seconds;
        return sing.frame(now);
      },
    };
  }

  test("the song goes to the start of the stretch and comes back to it at its end", () => {
    const { sing, at } = started();
    at(1);
    sing.repeat({ from: 10, to: 14 }, 1);
    expect(at(1).t).toBeCloseTo(10, 3);
    expect(at(4.9).t).toBeCloseTo(13.9, 3);
    const round = at(5.1);
    expect(round.t).toBeLessThan(10.2);
    expect(round.section).toEqual({ from: 10, to: 14 });
    expect(round.ended).toBe(false);
  });

  test("a stretch drawn backwards or too short is put right", () => {
    const { sing, at } = started();
    sing.repeat({ from: 20, to: 12 }, 0);
    expect(at(0).section).toEqual({ from: 12, to: 20 });
    sing.repeat({ from: 30, to: 30.2 }, 0);
    expect(at(0).section).toEqual({ from: 30, to: 31 });
    sing.repeat({ from: 59.8, to: 70 }, 0);
    expect(at(0).section).toEqual({ from: 59, to: 60 });
  });

  test("the song never ends while a stretch repeats, and goes on once it stops", () => {
    const { sing, at } = started();
    sing.repeat({ from: 55, to: 60 }, 0);
    expect(at(30).ended).toBe(false);
    sing.repeat(null, 30);
    expect(at(30).section).toBeNull();
  });

  test("a phrase loop and a stretch never run together", () => {
    const { sing, at } = started();
    sing.loop(0, 0);
    sing.repeat({ from: 10, to: 14 }, 0);
    expect(at(0).loop).toBeNull();
    sing.loop(0, 0);
    expect(at(0).section).toBeNull();
  });
});

/**
 * A video player as slow as a phone's at its worst: a new file takes a few
 * polls to open and starts at 0, starts playing by itself (the web player
 * does), forgets the speed (a web video's load does), and a seek reports the
 * old place for a few polls before it lands. `stallPolls` is a browser's
 * video that knows its length but has too little of the file to play yet: it
 * says it plays and stands still. `browser` is a browser's video's seek: it
 * reports the place asked for at once, and lands on the nearest frame (`snap`
 * past it) only once it is set going. `replaceTicks` makes a file's
 * `replaceAsync` settle that many turns later, so two can finish out of order,
 * as on iOS; `stuck` is a file that never opens. After `release` (expo-video
 * letting the player go when the screen closes) every touch counts in
 * `touchedAfterRelease` and throws.
 */
function fakeVideo(
  clock: { now: number },
  options: {
    openPolls?: number;
    seekPolls?: number;
    stallPolls?: number;
    snap?: number;
    browser?: boolean;
    broken?: string;
    stuck?: string;
    replaceTicks?: Record<string, number>;
  } = {},
) {
  const openPolls = options.openPolls ?? 4;
  const seekPolls = options.seekPolls ?? 3;
  let stall = 0;
  let base = 0;
  let since = clock.now;
  let playing = false;
  let rate = 1;
  let opening = 0;
  let seek: { to: number; polls: number } | null = null;
  let released = false;
  const alive = () => {
    if (!released) return;
    video.touchedAfterRelease += 1;
    throw new Error("the player was released");
  };
  const at = () => (options.browser === true && seek !== null ? seek.to : base + (playing && stall === 0 ? (clock.now - since) * rate : 0));
  const rebase = () => {
    base = at();
    since = clock.now;
  };
  const video = {
    src: "song.mp4",
    status: "readyToPlay" as VideoPort["status"],
    duration: 200,
    preservesPitch: true,
    touchedAfterRelease: 0,
    release() {
      released = true;
    },
    get currentTime() {
      alive();
      return at();
    },
    set currentTime(to: number) {
      alive();
      seek = { to, polls: seekPolls };
    },
    get playing() {
      alive();
      return playing;
    },
    get playbackRate() {
      return rate;
    },
    set playbackRate(next: number) {
      rebase();
      rate = next;
    },
    play() {
      alive();
      if (options.browser === true && seek !== null) {
        base = seek.to + (options.snap ?? 0);
        seek = null;
      }
      rebase();
      playing = true;
    },
    pause() {
      alive();
      rebase();
      playing = false;
    },
    async replaceAsync(uri: string) {
      alive();
      for (let tick = 0; tick < (options.replaceTicks?.[uri] ?? 0); tick += 1) await Promise.resolve();
      video.src = uri;
      video.status = "loading";
      video.duration = Number.NaN;
      base = 0;
      since = clock.now;
      rate = 1;
      playing = true;
      seek = null;
      opening = openPolls;
      stall = options.stallPolls ?? 0;
    },
    /** One poll's worth of the player getting on with it. */
    poll() {
      if (opening === 0 && stall > 0 && --stall === 0) since = clock.now;
      if (opening > 0 && video.src !== options.stuck && --opening === 0) {
        video.status = video.src === options.broken ? "error" : "readyToPlay";
        video.duration = video.src === options.broken ? Number.NaN : 200;
      }
      if (seek !== null && options.browser !== true && video.status === "readyToPlay" && --seek.polls <= 0) {
        rebase();
        base = seek.to + (options.snap ?? 0);
        seek = null;
      }
    },
  };
  return video;
}

describe("swapping the song's file mid-song (the piano switch)", () => {
  const chart = demoChart();
  /** Where the song goes on after a swap: the held place, plus the little the new file played to show it plays. */
  const SETTLED = SWAP_MOVED_SECONDS + 0.05;

  /** `onPoll` runs on each of the swap's looks at the file, as a tap on the screen would land between them. */
  function rig(options: Parameters<typeof fakeVideo>[1] = {}, onPoll: (poll: number) => void = () => {}) {
    const clock = { now: 100 };
    const video = fakeVideo(clock, options);
    const reports: { position: number; playing: boolean; holding: boolean; t: number }[] = [];
    let session: SingSession | null = null;
    let polls = 0;
    const player = videoPlayer(video, "song.mp4", async (ms) => {
      clock.now += ms / 1000;
      video.poll();
      onPoll((polls += 1));
      // What the screen would see on a frame during the swap.
      reports.push({ position: player.position, playing: player.playing, holding: player.holding === true, t: session!.frame(clock.now).t });
    });
    session = new SingSession(chart, player);
    const frame = (dt = 1 / 60) => {
      clock.now += dt;
      video.poll();
      return session!.frame(clock.now);
    };
    return { clock, video, player, session, reports, frame };
  }

  test("keeps the place, the playing and the speed, and the clock never jumps", async () => {
    const { video, player, session, reports, frame, clock } = rig();
    session.seek(42, clock.now);
    for (let i = 0; i < 10; i += 1) frame();
    session.setRate(0.75, clock.now);
    session.play();
    for (let i = 0; i < 30; i += 1) frame();
    const before = frame().t;
    const held = player.position;

    expect(await player.use("piano.mp4")).toBe(true);
    expect(video.src).toBe("piano.mp4");
    expect(reports.length).toBeGreaterThan(5);
    for (const report of reports) {
      // Held where it was, paused, until the new file plays there.
      expect(report.position).toBeGreaterThanOrEqual(held);
      expect(report.position).toBeLessThanOrEqual(held + 0.05);
      // The button still says what the singer asked for: playing.
      expect(report.playing).toBe(true);
      expect(report.holding).toBe(true);
      expect(report.t).toBeGreaterThanOrEqual(before - 0.02);
      expect(report.t).toBeLessThanOrEqual(held + 0.05);
    }
    expect(player.playing).toBe(true);
    expect(player.rate).toBe(0.75);
    expect(video.preservesPitch).toBe(true);
    expect(Math.abs(player.position - held)).toBeLessThan(SETTLED);

    // And on from there at the same speed, the clock with it.
    let last = frame().t;
    const resumed = last;
    expect(Math.abs(last - held)).toBeLessThan(SETTLED);
    for (let i = 0; i < 60; i += 1) {
      const t = frame().t;
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
    expect(last - resumed).toBeCloseTo(60 * (1 / 60) * 0.75, 2);
  });

  test("a file that says it plays before it has anything to play is held until it really moves", async () => {
    const { player, session, frame, clock } = rig({ stallPolls: 25 });
    session.seek(60, clock.now);
    session.play();
    for (let i = 0; i < 30; i += 1) frame();
    const held = player.position;
    expect(await player.use("piano.mp4")).toBe(true);
    let last = frame().t;
    expect(last).toBeLessThanOrEqual(held + SETTLED);
    for (let i = 0; i < 60; i += 1) {
      const t = frame().t;
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
    expect(last - held).toBeGreaterThan(1);
    expect(last - held).toBeLessThan(1 + SETTLED);
  });

  test("a browser's seek that lands a frame further on is not taken for the file playing", async () => {
    const { player, session, frame, clock } = rig({ browser: true, snap: 0.04, stallPolls: 25 });
    session.seek(60, clock.now);
    session.play();
    for (let i = 0; i < 30; i += 1) frame();
    const held = player.position;
    expect(await player.use("piano.mp4")).toBe(true);
    let last = frame().t;
    expect(last).toBeLessThanOrEqual(held + SETTLED);
    for (let i = 0; i < 60; i += 1) {
      const t = frame().t;
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
  });

  test("a pause during the swap is taken at once and kept, and the clock never runs on", async () => {
    let session: SingSession | null = null;
    let pausedAt = 0;
    const { video, player, reports, clock, ...rest } = rig({ openPolls: 20 }, (poll) => {
      if (poll !== 5) return;
      session!.pause();
      pausedAt = poll;
    });
    session = rest.session;
    session.seek(30, clock.now);
    session.play();
    for (let i = 0; i < 20; i += 1) rest.frame();
    const held = player.position;
    expect(await player.use("piano.mp4")).toBe(true);
    expect(pausedAt).toBe(5);
    // Playing until the tap, paused from it on: what the button shows.
    expect(reports.slice(0, 4).every((report) => report.playing)).toBe(true);
    expect(reports.slice(4).every((report) => !report.playing)).toBe(true);
    expect(reports.every((report) => report.t >= held - 0.02 && report.t <= held + 0.05)).toBe(true);
    expect(player.playing).toBe(false);
    expect(video.playing).toBe(false);
    expect(Math.abs(player.position - held)).toBeLessThan(0.05);
    expect(rest.frame().playing).toBe(false);
  });

  test("a file that never opens is given up on: the one before plays on from the same place", async () => {
    const { video, player, session, frame, clock } = rig({ stuck: "piano.mp4" });
    session.seek(80, clock.now);
    session.play();
    for (let i = 0; i < 20; i += 1) frame();
    const held = player.position;
    expect(await player.use("piano.mp4")).toBe(false);
    expect(video.src).toBe("song.mp4");
    expect(player.playing).toBe(true);
    expect(player.holding).toBe(false);
    expect(Math.abs(player.position - held)).toBeLessThan(SETTLED);
  });

  test("files asked for one after the other arrive in that order, even when the first is slower", async () => {
    const { video, player, session, clock } = rig({ replaceTicks: { "piano.mp4": 40, "song.mp4": 0 } });
    session.seek(10, clock.now);
    session.play();
    const first = player.use("piano.mp4");
    const second = player.use("song.mp4");
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(video.src).toBe("song.mp4");
    expect(player.playing).toBe(true);
  });

  test("a screen closed mid-swap stops it without touching the released video, and nothing rejects", async () => {
    let player: ReturnType<typeof rig>["player"] | null = null;
    let video: ReturnType<typeof rig>["video"] | null = null;
    const made = rig({ openPolls: 30 }, (poll) => {
      if (poll !== 3) return;
      // The screen's cleanup, then expo-video's release.
      player!.dispose();
      video!.release();
    });
    player = made.player;
    video = made.video;
    made.session.seek(10, made.clock.now);
    made.session.play();
    expect(await made.player.use("piano.mp4")).toBe(false);
    expect(made.video.touchedAfterRelease).toBe(0);
    expect(await made.player.use("song.mp4")).toBe(false);
    expect(made.video.touchedAfterRelease).toBe(0);
  });

  test("a paused song stays paused, and a seek or a speed change made during the swap is kept", async () => {
    const { video, player, session, reports, clock } = rig();
    session.seek(30, clock.now);
    const swapping = player.use("piano.mp4");
    session.seek(50, clock.now);
    session.setRate(0.75, clock.now);
    expect(await swapping).toBe(true);
    for (const report of reports) {
      expect(report.position).toBe(50);
      expect(report.t).toBeCloseTo(50, 6);
    }
    expect(player.playing).toBe(false);
    expect(player.position).toBeCloseTo(50, 6);
    expect(player.rate).toBe(0.75);
    expect(video.src).toBe("piano.mp4");
  });

  test("a file that will not open leaves the one before playing, from the same place", async () => {
    const { video, player, session, frame, clock } = rig({ broken: "piano.mp4" });
    session.seek(20, clock.now);
    session.play();
    for (let i = 0; i < 20; i += 1) frame();
    const held = player.position;
    expect(await player.use("piano.mp4")).toBe(false);
    expect(video.src).toBe("song.mp4");
    expect(player.playing).toBe(true);
    expect(Math.abs(player.position - held)).toBeLessThan(SETTLED);
  });

  test("switched again before the first swap landed, the last one wins and the place still holds", async () => {
    const { video, player, session, reports, clock } = rig({ openPolls: 6 });
    session.seek(10, clock.now);
    session.play();
    const held = player.position;
    const first = player.use("piano.mp4");
    const second = player.use("song.mp4");
    await Promise.all([first, second]);
    expect(await second).toBe(true);
    expect(video.src).toBe("song.mp4");
    expect(reports.every((report) => report.position >= held && report.position <= held + 0.05)).toBe(true);
    expect(player.playing).toBe(true);
    expect(Math.abs(player.position - held)).toBeLessThan(SETTLED);
  });
});
