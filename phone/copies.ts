/** A copy of a project asked for on the computer: the project, the request's id, and the channel it was given to once that was asked to start in it. */
export interface AskedCopy { key: string; id: string; channel?: string }
/**
 * Whose copy is whose, for work started from this phone. The computer answers one request id with one copy, so a try that
 * failed goes on with its copy, and two channels never share one: a copy in use is out of here until its try fails, and
 * one a channel was asked to start in goes to that same channel only (it may be running there, its answer lost).
 */
export class OwnCopies {
  private kept: AskedCopy | null = null;
  /** The copy left by a failed try for this project (and channel), else a new one. */
  take(key: string, channel?: string): AskedCopy {
    const kept = this.kept; if (kept?.key !== key) return { key, id: crypto.randomUUID() };
    this.kept = null; return !kept.channel || kept.channel === channel ? kept : { key, id: crypto.randomUUID() };
  }
  /** The try failed: the next one may use this copy. */
  keep(copy: AskedCopy) { this.kept = copy; }
}
