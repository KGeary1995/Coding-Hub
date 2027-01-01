import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The chat and Round Table rules the 1.72 audit asked for, read from the stylesheets themselves. */
const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf8').replace(/\r\n/g, '\n');
const chat = read('chat.css'); const ui = read('../ui.css');
/** A rule's declarations, by its exact selector. */
const rule = (sheet: string, selector: string) => { const at = sheet.indexOf(`${selector} {`); if (at < 0) throw new Error(`no rule ${selector}`); return sheet.slice(at, sheet.indexOf('}', at)); };

describe('check boxes and radios', () => {
  it('draws a radio filled only when it is chosen: :indeterminate (no radio of its group chosen yet) is a check box\'s state alone', () => {
    expect(ui).not.toMatch(/\[type="radio"\]\):is\(:checked, :indeterminate\)/);
    expect(ui).toContain(':root input:is([type="checkbox"], [type="radio"]):checked, :root input[type="checkbox"]:indeterminate { border-color: var(--tr-accent-solid); background: var(--tr-accent-solid); }');
    expect(ui).toContain(':not(:checked, [type="checkbox"]:indeterminate)');
  });
});

describe('the chat stylesheet', () => {
  it('hides the words read out and not drawn from the first page on, on the phone too (it reads chat.css only once a chat is opened)', () => {
    expect(rule(read('../tokens.css'), '.tr-sr-only')).toContain('clip-path: inset(50%)'); for (const page of ['../main.tsx', '../../phone/main.ts']) expect(read(page)).toMatch(/^import '.*tokens\.css';$/m);
    for (const file of ['chat.css', 'changes.css', 'settings.css']) expect(read(file)).not.toMatch(/\.tr-(sr|sr-only|visually-hidden) \{/);
    expect(read('../ui.css')).not.toContain('.tr-sr-only {');
  });
  it('shows a call that ended without its result dim, not in the success green', () => {
    expect(rule(chat, '.chat-tool.ended .chat-tool-state')).toContain('color: var(--tr-fg-dim)');
  });
  it('keeps the Round Table bar from shrinking under its content in a short tile', () => {
    expect(rule(chat, '.table-bar')).toContain('flex-shrink: 0');
  });
  it('keeps Seats\' mark beside its word, so it reads as a button', () => {
    expect(rule(chat, '.table-bar .quiet-button.table-seats-button > svg')).toContain('display: block');
  });
  it('does not read the step separators out', () => {
    expect(rule(chat, '.chain-steps li + li::before')).toContain('content: "›" / ""');
  });
  it('makes the bars\' "?" at least 24 px', () => {
    const help = rule(chat, '.table-bar .ui-help'); expect(help).toContain('width: 24px'); expect(help).toContain('height: 24px');
  });
  it('closes up a short chat: 32 px box and buttons, less padding, Latest to the side', () => {
    const short = chat.slice(chat.indexOf('@container (max-height: 300px)'), chat.indexOf('\n}\n', chat.indexOf('@container (max-height: 300px)')));
    for (const part of ['.chat-input-row .chat-icon { width: 32px; height: 32px; }', '.chat-composer .chat-input-row textarea { min-height: 32px;', '.chat-thread { padding-top: 8px;', '.chat-latest { align-self: flex-end; }']) expect(short, part).toContain(part);
  });
  it('gives the message box a row of its own, two lines tall, only in a chat tall enough and with a channel\'s buttons', () => {
    const tall = chat.slice(chat.indexOf('@container (min-height: 420px)'), chat.indexOf('\n}\n', chat.indexOf('@container (min-height: 420px)')));
    expect(tall).toContain('.chat-input-row:has(> .chat-permissions-wrap) .chat-input-box { order: -1; flex: 1 0 100%; }'); expect(tall).toContain('textarea { min-height: 64px; }'); expect(tall).toContain('.chat-input-box + .chat-icon { margin-left: auto; }');
  });
  it('drops the thread\'s padding in a very short chat, so the bar and the message box fit', () => {
    expect(chat).toContain('@container (max-height: 160px) { .chat-thread { padding-top: 0; padding-bottom: 0; }');
  });
  it('uses the type and radius tokens: no 11 px text, no radius typed in', () => {
    expect(chat).not.toMatch(/\b11px/); expect(chat).not.toContain('999px'); expect(chat).not.toMatch(/border-radius: \d+px/);
    expect(chat).not.toContain('font: 400 12px/16px var(--tr-font-ui)'); expect(chat).toContain('var(--tr-t-micro)');
  });
  it('says in Windows high contrast what colour alone said', () => {
    const forced = chat.slice(chat.indexOf('@media (forced-colors: active)'), chat.indexOf('\n}\n', chat.indexOf('@media (forced-colors: active)')));
    for (const part of ['.table-seats i, .seat-hex { forced-color-adjust: none; }', '.chat-permission.open { border-width: 3px;', '.chat-tool.error { border: 2px dashed CanvasText; }', '.chat-working.waiting { font-weight: 600; }']) expect(forced, part).toContain(part);
  });
  it('lays out the setup panel\'s seat foot on one line and folds saving a preset', () => {
    expect(rule(chat, '.table-setup-seat-foot')).toContain('justify-content: space-between');
    expect(rule(chat, '.table-setup-presets-body')).toContain('display: grid');
  });
});
