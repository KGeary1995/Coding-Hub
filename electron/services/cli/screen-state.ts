/**
 * What an agent's screen says it is doing (1.35.3), from the rules herdr uses for Claude Code and Codex
 * (herdrdev/herdr src/detect/manifests/claude.toml, codex.toml, Apache-2.0; a subset). Trace still learns most states
 * from the CLIs' own signals (hooks, OSC 9, OSC 7501); this is the cross-check that catches an approval those missed
 * and clears a "needs you" left behind once the agent is working again. Blocked is read strictly, as herdr does: only
 * a known approval or question form counts, and anything unknown is not blocked.
 */
import { CLAUDE_STARTUP_QUESTION, CODEX_HOOK_QUESTION, CODEX_TRUST_QUESTION } from '../../../shared/start-order';

export type ScreenState = 'working' | 'blocked' | 'idle' | 'unknown';
const BRAILLE = /^[⠀-⣿◐-◓] /;
const CODEX_SPINNER = /(?:^| )[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏](?: |$)/;
const RULE = /^\s*[─━]{3,}/;
/** The non-empty lines at the bottom of the screen, last `count`. */
const bottom = (lines: string[], count: number) => lines.filter((line) => line.trim()).slice(-count);
/** The last line that matches, or -1. */
const lastLine = (lines: string[], mark: RegExp) => lines.map((line, index) => mark.test(line) ? index : -1).filter((index) => index >= 0).at(-1) ?? -1;
/** The words of the approval and question forms the rules below read (Claude Code's and Codex's): any rules out the idle box. */
const FORM_WORDS = /esc to cancel|enter to|to navigate|allow command\?|enter continue|esc back|enter review|esc close/;
/**
 * The idle input box, read strictly: a rule, one line starting with the CLI's prompt mark, and a rule, the last rules on
 * the screen, with at most three lines after them and none of a form's words there or in the dozen lines above (a form
 * drawn above the box). As Claude Code 2.1.339 (❯) and codex-cli
 * 0.174 (›) draw it, seen 2026-12-07 at 28 to 100 columns. A form, a narrow screen that wraps it, or an older CLI's box
 * reads as unknown, never as idle: only idle says an approval form is gone (ScreenWatch `closed`).
 */
function composer(lines: string[], mark: string) {
  const rules = lines.map((line, index) => RULE.test(line) ? index : -1).filter((index) => index >= 0); const top = rules.at(-2); const end = rules.at(-1);
  if (top === undefined || end === undefined || end !== top + 2 || !lines[top + 1].startsWith(mark)) return false;
  const after = lines.slice(end + 1).filter((line) => line.trim()); const words = [...lines.slice(Math.max(0, top - 12), top), ...after].join(' ').toLowerCase();
  return after.length <= 3 && !FORM_WORDS.test(words);
}

/**
 * Codex's idle box without rules (codex-cli 0.172.0, seen 2026-12-24 after Esc declined a command): the last prompt mark
 * with only its placeholder, so nothing is typed there, and none of a form's words around it, read as strictly as above.
 */
function codexBox(lines: string[]) {
  const at = lastLine(lines, /^›/); if (at < 0 || lines[at].trimEnd() !== '› Ask Codex to do anything') return false;
  const after = lines.slice(at + 1).filter((line) => line.trim());
  return after.length <= 4 && !FORM_WORDS.test([...lines.slice(Math.max(0, at - 12), at), ...after].join(' ').toLowerCase());
}

export function screenState(engine: string, lines: string[], title: string): { state: ScreenState; message?: string } {
  const lower = (items: string[]) => items.join('\n').toLowerCase();
  if (engine === 'claude') {
    // A form after the last horizontal rule: "esc to cancel" with "enter to confirm", or "enter to select" and a way to move.
    const ruleAt = lines.map((line, index) => RULE.test(line) ? index : -1).filter((index) => index >= 0).at(-1) ?? -1;
    const form = lower(lines.slice(ruleAt + 1));
    if (form.includes('esc to cancel') && (form.includes('enter to confirm') || (form.includes('enter to select') && /(?:tab\/arrow keys|arrow keys|arrows|↑\/↓|↑↓) to navigate/.test(form)))) {
      const question = lines.slice(ruleAt + 1).find((line) => /\?\s*$/.test(line.trim()))?.trim();
      return { state: 'blocked', message: question ?? 'Claude Code is waiting for your answer' };
    }
    // Its approval form ends in other words since 2.1.354 (seen 2026-12-24): "tab to amend · … · esc to cancel".
    if (/^\s*tab to amend · .*esc to cancel\s*$/i.test(lines.filter((line) => line.trim()).at(-1) ?? '') && lastLine(lines, /^\s+❯ \d+\. \S/) > ruleAt)
      return { state: 'blocked', message: lines.slice(ruleAt + 1).find((line) => /\?\s*$/.test(line.trim()))?.trim() ?? 'Claude Code is waiting for your answer' };
    // Its questions as it starts (2.1.354, seen 2026-12-24: use my browser, autocompact at 400k): a choice marked ❯ and a
    // last line "enter to confirm · esc to …", with esc doing something else than cancel. Unread, a first request typed
    // into one was lost and its Enter chose for the person.
    const ends = lines.filter((line) => line.trim()); const choice = lastLine(lines, /^\s+❯ \S/);
    if (/^\s*enter to confirm · esc to \S/i.test(ends.at(-1) ?? '') && choice > ruleAt) return { state: 'blocked', message: CLAUDE_STARTUP_QUESTION };
    if (BRAILLE.test(title)) return { state: 'working' };
    if (bottom(lines, 12).some((line) => /^\s*[⏸⏵].*esc to interrupt(?:\s|·|$)/.test(line) || /^\s*[*·✢✳✶✻✽]\s+\S.*…(?:\s+\(\d+[smh](?:\s|·)|\s*$)/.test(line))) return { state: 'working' };
    return { state: composer(lines, '❯') ? 'idle' : 'unknown' };
  }
  if (engine === 'codex') {
    if (title.includes('Action Required')) return { state: 'blocked', message: 'Codex is waiting for your approval' };
    // After the last prompt marker (›): Codex's own approval and question forms.
    const at = lines.map((line, index) => /^›/.test(line) ? index : -1).filter((index) => index >= 0).at(-1) ?? -1;
    const after = lower(lines.slice(at + 1));
    // Its startup questions (codex-cli 0.172, seen 2026-11-25): trust this folder, and review a hook before it runs. Read
    // as asking, so nothing is typed into them (Start in order's first request waits): Enter there trusts the folder,
    // and "t" trusts every hook.
    if (after.includes('enter continue') && after.includes('esc back') && lower(lines).includes('trust this folder')) return { state: 'blocked', message: CODEX_TRUST_QUESTION };
    if (after.includes('enter review') && after.includes('esc close') && lower(lines).includes('needs review')) return { state: 'blocked', message: CODEX_HOOK_QUESTION };
    if (['allow command?', 'press enter to confirm or esc to cancel', 'enter to submit answer', 'enter to submit all'].some((text) => after.includes(text))) return { state: 'blocked', message: lines.slice(at + 1).find((line) => /\?\s*$/.test(line.trim()))?.trim() ?? 'Codex is waiting for your answer' };
    if (CODEX_SPINNER.test(title)) return { state: 'working' };
    return { state: composer(lines, '›') || codexBox(lines) ? 'idle' : 'unknown' };
  }
  return { state: 'unknown' };
}

/**
 * Turns screen readings into changes worth reporting: a state counts once it has been read twice in a row (herdr confirms
 * before trusting a change). `blocked` is reported when the screen first shows an approval form; `resolved`, when a
 * screen that showed one, or a run Trace marked as asking, shows the agent working again; `working`, when it starts
 * working otherwise; and `settled` (1.43.0), when a working screen shows the agent working no more, the cross-check of
 * a turn's end that its own signal may have missed (pty-manager confirms it once the run has stayed quiet); `closed`,
 * when after a form the screen itself showed (read twice) it reads the idle input box: declined with Esc, n or a digit,
 * on the desktop or a phone, which no hook reports. Only idle counts: unknown may be the same form wrapped by a narrow
 * screen or drawn over, whose Enter would answer it. A form only a hook announced (asked) is not enough either, and a
 * resize or a switch between the normal and alternate screen forgets the form (forget).
 */
export class ScreenWatch {
  private pending: ScreenState = 'unknown'; private seen = 0; private stable: ScreenState = 'unknown';
  /** Readings of a form in a row, and whether the screen has shown the current one (twice in a row). */
  private forms = 0; private shown = false;
  push(reading: { state: ScreenState }): 'blocked' | 'resolved' | 'working' | 'settled' | 'closed' | null {
    if (reading.state === this.pending) this.seen++; else { this.pending = reading.state; this.seen = 1; }
    this.forms = reading.state === 'blocked' ? this.forms + 1 : 0; if (this.forms >= 2) this.shown = true;
    if (this.seen < 2 || reading.state === this.stable) return null;
    // Kept through unknown readings (a wrapped form): only working or the idle box ends it.
    const before = this.stable; const shown = this.shown; this.stable = reading.state;
    if (reading.state === 'blocked') return 'blocked';
    if (reading.state === 'working') { this.shown = false; return before === 'blocked' ? 'resolved' : 'working'; }
    if (before === 'working') return 'settled';
    if (reading.state === 'idle' && shown) { this.shown = false; return 'closed'; }
    return null;
  }
  /** The screen was resized or switched buffers: what it showed is not known to be the same form, so it closes nothing. */
  forget() { this.shown = false; this.forms = 0; }
  /**
   * Trace was told by the CLI itself that it asks: a working screen after it clears that, too. Unless the screen shows a
   * form now, this is another question than the form it showed before, which closes nothing (only one it read does).
   */
  asked() { this.stable = 'blocked'; this.pending = 'blocked'; this.seen = 2; if (!this.forms) this.shown = false; }
}
