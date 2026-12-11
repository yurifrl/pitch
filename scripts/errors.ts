/** The command line was wrong; the message tells the owner what to type. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}
