/**
 * The fakes the service client tests share: a fetch that records what it was
 * asked and answers one canned response, and a song small enough to compare.
 */

import type { FetchLike } from "../src/timing/types";

export interface Seen {
  url: string;
  init: RequestInit | undefined;
}

/** A fetch that records the call and answers with `body` and `status`. */
export function stubFetch(body: string | Uint8Array, status = 200, headers: Record<string, string> = {}): { seen: Seen[]; fetch: FetchLike } {
  const seen: Seen[] = [];
  return {
    seen,
    fetch: async (url, init) => {
      seen.push({ url, init });
      return new Response(body, { status, headers });
    },
  };
}

export const song = { bytes: new Uint8Array([1, 2, 3, 4]), format: "wav" };

/** The file a call uploaded, checked to be the song under the given name. */
export async function uploaded(seen: Seen): Promise<{ name: string; bytes: number[] }> {
  const form = seen.init?.body;
  if (!(form instanceof FormData)) throw new Error("the body was not a form");
  const file = form.get("file");
  if (!(file instanceof File)) throw new Error("the form carried no file");
  return { name: file.name, bytes: [...new Uint8Array(await file.arrayBuffer())] };
}
