/**
 * What the singing screen and the meter, built by another team, get from this
 * app: the routes they live at, the song's chart and video, and where a score
 * and an octave shift are kept. Reach the library through `useServices()`.
 *
 *   const { library } = useServices();
 *   const chart = await library.chart(id);        // SongChart v1, from chart/
 *   const video = library.videoUri(id);           // file:// on the phone
 *   const meta = await library.meta(id);          // title, octaveShift, bestScore
 *   await library.recordScore(id, 79, new Date()); // after a song: best score + last sung
 *   await library.setOctaveShift(id, -1);          // kept per song, never in the chart
 */

export type { ChartNote, ChartPhrase, ChartSyllable, SongChart } from "../shared/chart";
export type { Library, SongMeta } from "../storage/library";
export { useServices } from "../services";

/** The singing screen's route; `id` is the song's folder (the server's job id). */
export const SING_ROUTE = "/sing/[id]" as const;
export type SingParams = { readonly id: string };

/** The plain pitch meter, with no song. */
export const METER_ROUTE = "/meter" as const;

/** The results after a song; the run itself is handed over in memory (`sing/results.ts`). */
export const RESULTS_ROUTE = "/results/[id]" as const;
