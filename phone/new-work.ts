import type { RemoteProject, RemoteStartModels } from '../shared/remote';
import { effortChoices, modelLabel, type ModelChoice } from '../shared/model-name';

const NONE: RemoteStartModels = { models: [] };
/** No answer at all (the computer is asleep, or the network went), unlike a refusal: it may list models all the same. */
const SILENT: RemoteStartModels = { models: [], unlisted: true };
/** What the Model menu offers, and whether it is `shown`. A list that is not the agent's own answer (`unlisted`) has the one chosen last too, which a start would otherwise lose without a word; so with an effort alone. */
export function offered(found: RemoteStartModels, last?: { model?: string; effort?: string }): { models: ModelChoice[]; shown: boolean } {
  const models = found.unlisted && last?.model && !found.models.some((item) => item.id === last.model) ? [...found.models, { id: last.model, name: modelLabel(last.model) }] : found.models;
  return { models, shown: models.length > 0 || Boolean(found.unlisted && last?.effort) };
}
/** The efforts offered with `model`. While the agent's own answer is missing (`unlisted`) and nothing says which that model has, the one chosen with it before (`kept`: on this sheet, or at the last start) is offered too: Codex has some (minimal, max) that the levels Trace knows do not name. */
export function offeredEfforts(engine: string, found: RemoteStartModels, models: readonly ModelChoice[], model: string, kept: readonly ({ model?: string; effort?: string } | undefined)[]): readonly string[] {
  const levels = effortChoices(engine, models, model, found.defaults); if (!found.unlisted || models.find((item) => item.id === (model || found.defaults?.model))?.efforts) return levels;
  const own = kept.flatMap((item) => item?.effort && (item.model ?? '') === model ? [item.effort] : []); return [...new Set([...levels, ...own])];
}

/**
 * What the + sheet lists: one computer's projects, and the models of the agent chosen there. The phone can go over to
 * another computer by itself while the sheet is open. All of the sheet stays with the computer it was opened for until it
 * is opened for the other one, so a project or model of one never goes to another.
 */
export class NewWork<Computer extends { id: string | null }> {
  found = NONE; /** The computer did not say which projects it has: a start would go to its open one without the person seeing which. */ silent = false; /** It has not answered yet. */ waiting = false; private turn = 0; private asked = 0; private wait: Promise<unknown> = Promise.resolve(); private places: Promise<unknown> = Promise.resolve();
  /** `listed`: its projects are there. `show`: its models changed. `on`: the computer the sheet is for. */
  constructor(public on: Computer, private listed: (projects: RemoteProject[]) => void, private show: () => void) {}
  open(on: Computer, read: (on: Computer) => Promise<RemoteProject[]>) {
    const turn = ++this.turn; this.on = on; this.silent = false; this.waiting = true; this.models(null);
    this.wait = this.places = read(on).then((projects) => ({ projects, silent: false }), () => ({ projects: [] as RemoteProject[], silent: true })).then(({ projects, silent }) => { if (turn !== this.turn) return; this.silent = silent; this.waiting = false; this.listed(projects); });
  }
  /** Asks the sheet's own computer; only the latest question's answer is shown. None from one that lists none (an older Trace answers 404, and refuses a start that names a model). `read` null: nothing to ask. */
  models(read: ((on: Computer) => Promise<RemoteStartModels>) | null) {
    const asked = ++this.asked; const before = this.wait; this.found = NONE; this.show(); if (!read) return;
    const answer = read(this.on).catch((error: { status?: number }) => error?.status ? NONE : SILENT).then((found) => { if (asked !== this.asked) return; this.found = found; this.show(); }); this.wait = Promise.all([before, answer]);
  }
  /** Once all that was asked is answered, also what is asked meanwhile: Start pressed before then still sends the model chosen last time. */
  async settled() { for (let seen: unknown; seen !== this.wait;) { seen = this.wait; await seen; } }
  /** Once the projects alone are answered, for what needs no model. */
  async placed() { for (let seen: unknown; seen !== this.places;) { seen = this.places; await seen; } }
}
