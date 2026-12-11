/**
 * The one error type a timing run raises that is not a usage mistake.
 *
 * What the far side said goes into the message as well as the field: the
 * command prints `message`, and a bare "HTTP 422" tells the owner nothing about
 * which field the service wanted.
 */
export class TimingError extends Error {
  /** The service or tool that failed, e.g. "openrouter" or "ffmpeg". */
  readonly source: string;
  /** Whatever the far side said, printed verbatim when there is any. */
  readonly detail: string | null;

  constructor(source: string, message: string, detail: string | null = null) {
    super(detail === null || detail === "" ? `${source}: ${message}` : `${source}: ${message}\n${detail}`);
    this.name = "TimingError";
    this.source = source;
    this.detail = detail;
  }
}
