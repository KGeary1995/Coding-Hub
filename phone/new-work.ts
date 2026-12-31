import type { RemoteProject, RemoteStartModels } from '../shared/remote';
import { modelLabel, type ModelChoice } from '../shared/model-name';

const NONE: RemoteStartModels = { models: [] };
/** What the Model menu offers. An agent that did not answer in time still has the one chosen last, which a start would otherwise lose without a word. */
export const offered = (found: RemoteStartModels, last?: { model?: string }): ModelChoice[] => found.models.length || !found.unlisted || !last?.model ? found.models : [{ id: last.model, name: modelLabel(last.model) }];

/**
 * What the + sheet lists: one computer's projects, and the models of the agent chosen there. The phone can go over to
 * another computer by itself while the sheet is open. All of the sheet stays with the computer it was opened for until it
 * is opened for the other one, so a project or model of one never goes to another.
 */
export class NewWork<Computer extends { id: string | null }> {
  found = NONE; private turn = 0; private asked = 0; private wait: Promise<unknown> = Promise.resolve();
  /** `listed`: its projects are there. `show`: its models changed. `on`: the computer the sheet is for. */
  constructor(public on: Computer, private listed: (projects: RemoteProject[]) => void, private show: () => void) {}
  open(on: Computer, read: (on: Computer) => Promise<RemoteProject[]>) {
    const turn = ++this.turn; this.on = on; this.models(null); this.wait = read(on).then((projects) => { if (turn === this.turn) this.listed(projects); });
  }
  /** Asks the sheet's own computer; only the latest question's answer is shown. None from one that lists none (an older Trace answers 404, and refuses a start that names a model). `read` null: nothing to ask. */
  models(read: ((on: Computer) => Promise<RemoteStartModels>) | null) {
    const asked = ++this.asked; const before = this.wait; this.found = NONE; this.show(); if (!read) return;
    const answer = read(this.on).catch(() => NONE).then((found) => { if (asked !== this.asked) return; this.found = found; this.show(); }); this.wait = Promise.all([before, answer]);
  }
  /** Once all that was asked is answered, also what is asked meanwhile: Start pressed before then still sends the model chosen last time. */
  async settled() { for (let seen: unknown; seen !== this.wait;) { seen = this.wait; await seen; } }
}
