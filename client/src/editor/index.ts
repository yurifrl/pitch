/**
 * The note editor, for the screens that open it (the song list, the results):
 *
 *   router.push({ pathname: EDIT_ROUTE, params: { id } });
 *
 * Changes are kept in `chart.draft.json` as they are made and become the song's
 * `chart.json` on "Pronto"; a song with a draft opens where the editing stopped.
 */

export const EDIT_ROUTE = "/edit/[id]" as const;
export type EditParams = { readonly id: string };
