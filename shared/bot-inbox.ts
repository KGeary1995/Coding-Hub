import { MAX_ROOM_TEXT } from './bot-room';

/**
 * A team's inbox folder (docs/bots.md, section 23.14): a folder the person chose, whose `requests` folder takes text files
 * as requests to the team and whose `reports` folder gets a report for each. Pure: the host's side is
 * electron/services/bots/inbox.ts (the folder and the record of what was taken) and BotService (the room).
 */
export const INBOX_REQUESTS = 'requests'; export const INBOX_TAKEN = 'taken'; export const INBOX_REPORTS = 'reports';
/** A request file is at most this many bytes (4,000 characters, a room message's limit, at up to 4 bytes each), and MAX_ROOM_TEXT characters. */
export const INBOX_MAX_BYTES = MAX_ROOM_TEXT * 4; export const INBOX_MAX_CHARS = MAX_ROOM_TEXT;
/** At most this many requests are taken from one team's inbox in an hour; the rest wait in the folder. */
export const INBOX_PER_HOUR = 6;
/** A file is read only once it has not changed for this long: a sync client may still be writing it. */
export const INBOX_SETTLE_MS = 10_000;
/** Entries of the folder looked at per team per tick. */
export const INBOX_SCAN_MAX = 60;
/** Requests the ledger keeps (the newest), and the ones the page shows. */
export const INBOX_KEPT = 300; export const INBOX_SHOWN = 5;

/** taken: the team is on it; then how it ended. */
export type InboxState = 'taken' | 'done' | 'failed' | 'stopped';
/** One request taken from an inbox, as the page shows it. `report`: the file written in `reports` (none yet). */
export interface InboxRecent { name: string; at: string; state: InboxState; report?: string; note?: string }
/** A team's inbox as the window has it: `team` its record's id; `problem`: why it cannot be used now (the folder is gone, a link, not writable). */
export interface InboxView { team: string; folder: string; problem?: string; recent: InboxRecent[] }
export const INBOX_STATE_WORD: Record<InboxState, string> = { taken: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

/**
 * A request file's name: letters, digits, spaces and . _ - ( ) + , only, ending .md or .txt, no "..", no device name
 * (the report is named from it), and nothing a path could use. A name that is not this is refused, not read.
 */
const REQUEST_NAME = /^[\p{L}\p{N}][\p{L}\p{N} _.()+,-]{0,118}\.(?:md|txt)$/iu; const DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
export const inboxNameOk = (name: string) => REQUEST_NAME.test(name) && !name.includes('..') && !DEVICE.test(name) && !/\.refused\.txt$/i.test(name);
/** A name the person's computer or a sync client makes for its own use, never a request nor worth a note. */
export const inboxIgnored = (name: string) => /^[.~]/.test(name) || /^(?:desktop\.ini|thumbs\.db)$/i.test(name) || /\.(?:tmp|crdownload|part)$/i.test(name) || /\.refused\.txt$/i.test(name);
/** The report's name: the request's name with .md in place of its ending. */
export const inboxReportName = (name: string) => `${name.replace(/\.(?:md|txt)$/i, '')}.md`;
/** A Google Docs, Sheets or Slides file Drive for desktop shows as a pointer: it holds no text Trace can read. */
export const inboxGoogleFile = (name: string) => /\.g(?:doc|sheet|slides|form|draw|table|jam|site|link|script|map)$/i.test(name);

/** Why a file in `requests` is left where it is: the words of its `<name>.refused.txt`. */
export const INBOX_REFUSED = {
  google: 'This is a Google Docs file as Drive for desktop shows it: a pointer, with no text in it that Trace can read. Save the request as a plain text file (.md or .txt) and put that in the requests folder.',
  type: 'Only plain text files (.md or .txt) are taken as requests. Save the request as one of those and put it in the requests folder.',
  name: 'This file’s name is not one Trace takes. Use letters, digits, spaces and . _ - ( ) + , only, no “..”, ending .md or .txt (for example request-2026-12-19.md).',
  link: 'This is a link or a shortcut, or a file with more than one name, and Trace never follows a link out of the inbox folder. Put a real text file in the requests folder.',
  big: `This file is over ${INBOX_MAX_BYTES.toLocaleString('en')} bytes. A request is at most ${INBOX_MAX_CHARS.toLocaleString('en')} characters: shorten it or split it into several files.`,
  binary: 'This file is not UTF-8 text (it holds binary data, or text in another encoding). Save it as plain UTF-8 text.',
  empty: 'This file is empty. Write the request in it.',
  read: 'Trace could not read this file just now. Put it in the requests folder again.',
} as const;
export const refusedText = (why: string) => `Trace did not take this file as a request.\n\n${why}\n\nWhen you have fixed it (or changed the file), Trace looks again; delete this note when you have dealt with it.\n`;

/** How a request ended, as its report says it. */
export type InboxOutcome = 'done' | 'failed' | 'stopped' | 'unstarted';
export interface InboxStep { kind: 'handoff'; from: string; to: string; note: string } export interface InboxWork { kind: 'work'; name: string; state: 'done' | 'failed' | 'stopped'; text: string }
const flat = (text: string) => text.replace(/\s+/g, ' ').trim(); const cut = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
const quote = (text: string) => text.split(/\r?\n/).map((line) => `> ${line}`).join('\n');
const WORD: Record<InboxOutcome, string> = { done: 'Done.', failed: 'It did not finish: something went wrong. What each bot said is below.', stopped: 'It was stopped before it finished.', unstarted: 'It was not started.' };
const WORKED: Record<InboxWork['state'], string> = { done: 'Done', failed: 'Did not finish', stopped: 'Stopped' };
/**
 * The report written to `reports` when a request has ended: what was asked (quoted: it is the file's own text), who did
 * what (each bot's result, as the room has it), and the lead's summary; in plain words when it did not start or did not
 * finish. Plain Markdown. The bots' words came from a request that may be anyone's, so the report is as untrusted as
 * the request was: whatever reads it should treat it as data.
 */
export function inboxReport(input: { file: string; asked: string; at: string; outcome: InboxOutcome; why?: string; lead?: string; steps: readonly (InboxStep | InboxWork)[]; summary?: InboxWork }): string {
  const out = [`# Report: ${input.file}`, '', `Status: ${WORD[input.outcome]}`, `Finished: ${input.at}`, ...(input.why ? ['', input.why] : []), '', '## What was asked', '', quote(input.asked), '', '## Who did what'];
  if (!input.steps.length) out.push('', input.outcome === 'unstarted' ? 'Nobody worked on it.' : `${input.lead ?? 'The team lead'} answered it without handing anything on.`);
  for (const step of input.steps) {
    if (step.kind === 'handoff') out.push('', `- ${step.from} handed a job to ${step.to}: ${cut(flat(step.note), 400)}`);
    else out.push('', `### ${step.name}: ${WORKED[step.state]}`, '', step.text.trim() || '(It said nothing.)');
  }
  if (input.summary) out.push('', `## Summary from ${input.summary.name}${input.lead && input.summary.name === input.lead ? ', the team lead' : ''}`, '', `${WORKED[input.summary.state]}.`, '', input.summary.text.trim() || '(It said nothing.)');
  return `${out.join('\n')}\n`;
}
