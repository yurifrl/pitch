/**
 * What the singing screen and the meter, built by another team, get from this
 * app: the routes they live at, the song's chart and video, and where a score
 * and an octave shift are kept. Reach the library through `useServices()`.
 *
 *   const { library } = useServices();
 *   const chart = await library.chart(id);        // SongChart v1, from shared/
 *   const video = library.videoUri(id);           // file:// on the phone
 *   const meta = await library.meta(id);          // title, octaveShift, bestScore
 *   await library.recordScore(id, 79, new Date()); // after a song: best score + last sung
 *   await library.setOctaveShift(id, -1);          // kept per song, never in the chart
 */

export type { ChartNote, ChartPhrase, ChartSyllable, SongChart } from "@shared/chart/types";
export type { Library, SongMeta } from "../storage/library";
export { useServices } from "../services";

/** The singing screen's route; `id` is the song's folder (the server's job id). */
export const SING_ROUTE = "/sing/[id]" as const;

/** The plain pitch meter, with no song. */
export const METER_ROUTE = "/meter" as const;

/** The results after a song; the run itself is handed over in memory (`sing/results.ts`). */
export const RESULTS_ROUTE = "/results/[id]" as const;

/**
 * The microphone and the headphone delay, for the singing screen:
 *
 *   const source = singing.pitchSource({ chart, songTime }); // useServices().singing: the app's microphone
 *   const { route, saved } = useSavedDelay();      // route.output for the headphone check, saved?.ms
 *   router.push(DELAY_ROUTE);                      // the delay setup, when none is saved
 *
 * A reading's `t` is when its sound was at the microphone (input latency
 * already off), on the source's clock; `saved.ms` is from the app sending a
 * sound out to it reaching the microphone. `SingSession` places each reading
 * on the song at its `t` and takes `saved.ms` off before judging its
 * `rawMidi`; the smoothed `midi` is only drawn.
 */
export { useSavedDelay } from "../delay/use-delay";

/** The headphone delay setup. */
export const DELAY_ROUTE = "/delay" as const;
