import type { RemoteStartModels } from '../shared/remote';

const NONE: RemoteStartModels = { models: [] };
/**
 * The models the + sheet offers: the answer to its latest question alone, and which computer that was asked of, as the
 * phone can go over to another by itself while the sheet is open. None from a computer that lists none (an older Trace
 * answers 404, and refuses a start that names a model).
 */
export class StartModels {
  found = NONE; /** The computer the list is of; null until one is asked. */ computer: string | null = null;
  private turn = 0; private wait: Promise<unknown> = Promise.resolve();
  constructor(private show: () => void) {}
  /** What must be there before the first question (the projects). */
  after(work: Promise<unknown>) { this.wait = work; }
  /** `read` null: nothing to ask, so none are offered. */
  ask(computer: string, read: (() => Promise<RemoteStartModels>) | null) {
    const turn = ++this.turn; this.computer = computer; this.found = NONE; this.show();
    this.wait = read ? read().catch(() => NONE).then((found) => { if (turn !== this.turn) return; this.found = found; this.show(); }) : Promise.resolve();
  }
  /** Once the latest question is answered, also one asked meanwhile: Start pressed before then still sends the model chosen last time. */
  async settled() { for (let seen: unknown; seen !== this.wait;) { seen = this.wait; await seen; } }
  /** Whether what is shown is of the computer a start goes to, once it is settled. */
  async isOf(computer: string) { await this.settled(); return this.computer === computer; }
}
