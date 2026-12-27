import type { ModelChange } from '../../../shared/chat';
import { chatModelLabel, effortLabel, modelLabel } from '../../../shared/model-name';

/**
 * What a chat's replies run on, so the thread says once that a model or effort the person chose has begun. When it does
 * differs by agent (checked live 2026-12-27: Claude Code 2.1.358, codex-cli 0.172, agy 1.6.4): Claude takes a model from
 * its next step and an effort from the next message; Codex and Gemini take both from the next message. One changed and
 * changed back before it began says nothing. A change nobody chose here (a fallback, `/effort`) is only kept.
 */
export class ModelUse {
  private model = ''; private effort = ''; private chosen = { model: false, effort: false };
  /** As plain values, for a checkpoint (chat-tape.ts); a chat kept by an earlier Trace has none. */
  save() { return { model: this.model, effort: this.effort, chosen: { ...this.chosen } }; }
  restore(kept: unknown) { if (kept) Object.assign(this, kept); }
  /** What the chat started on. */
  is({ model, effort }: { model?: string | null; effort?: unknown }) { if (model) this.model = model; if (effort !== undefined) this.effort = effortLabel(effort); }
  /** The person chose another; it has not begun yet. */
  choose({ model, effort }: ModelChange) { if (model) this.chosen.model = true; if (effort !== undefined) this.chosen.effort = true; }
  /** A reply, or its next step, runs on these: the line to say, or null. */
  begins({ model, effort }: { model?: string; effort?: string }): string | null {
    const other = Boolean(model) && modelLabel(model!) !== modelLabel(this.model); const level = effort !== undefined && effort !== this.effort;
    const said = (other && this.chosen.model && this.model !== '') || (level && this.chosen.effort);
    if (model) this.model = model; if (effort !== undefined) this.effort = effort;
    if (other) this.chosen.model = false; if (effort !== undefined) this.chosen.effort = false;
    return said ? `Now using ${chatModelLabel(this.model, this.effort, true).replace(' | ', ', ')}.` : null;
  }
}
