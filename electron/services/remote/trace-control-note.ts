import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { load, save } from '../workbench/local-store';
import { REMOTE_PORT } from '../../../shared/remote';
import { traceAnswers } from './mac-start-agent';

/**
 * What another computer did to Trace here (Restart, Update, or Start through the start service), told in this window once
 * Trace is back: written just before Trace quits or is started, read and removed by the Trace that starts (main.ts), and
 * shown when its window is next shown (Toasts.tsx). Nothing is asked beforehand (the owner's decision, 2026-12-07).
 */
export const CONTROL_NOTE_FILE = 'trace-control-note.json';
export type ControlKind = 'restart' | 'update' | 'start';
/** A note older than this is from a quit or start that did not happen as said: not shown. */
export const CONTROL_NOTE_MS = 10 * 60 * 1000;
const noteSchema = z.object({ kind: z.enum(['restart', 'update', 'start']), from: z.string().max(200), version: z.string().max(40).nullable(), at: z.number() }).strict();
/** A computer's name as it was linked, shown as text: control characters gone, at most 80 characters. */
const named = (from: string) => from.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) || 'another computer';

/** `version`: for an update, the version being installed. A failure to write only costs the notice. */
export function saveControlNote(root: string, kind: ControlKind, from: string, version: string | null = null, now = Date.now()) {
  try { save(root, CONTROL_NOTE_FILE, { kind, from: named(from), version, at: now }); } catch { /* Trace still quits or starts; no notice. */ }
}
/**
 * The start service starting Trace for a linked computer (`from`: its name), Windows' and a Mac's: not when Trace already
 * answers (it was only out of that computer's reach), and noted first for the Trace that starts. `start` runs it.
 */
export function startTraceFor(root: string, from: string, start: () => void, answers: () => Promise<boolean> = () => traceAnswers(REMOTE_PORT)) {
  return answers().then((running) => { if (running) return; saveControlNote(root, 'start', from); start(); });
}
/** A quit called off (Keep Trace open) or an install that failed to start: nothing to tell. */
export function dropControlNote(root: string) { try { fs.rmSync(path.join(root, CONTROL_NOTE_FILE), { force: true }); } catch { /* Too old to show by the next start anyway. */ } }
/**
 * A "start" note while Trace runs: the start service found Trace running but not answering (phone access off, say),
 * so what it started only met the running Trace, and the note would be shown at some later start. Called on a second
 * start, on a Mac's reopen, and as Trace quits (a Restart's own note, written then, is kept).
 */
export function dropStartNote(root: string) {
  try { if (load(root, CONTROL_NOTE_FILE, noteSchema.nullable(), null)?.kind === 'start') dropControlNote(root); } catch { dropControlNote(root); }
}
/** The notice for the Trace that starts (`version`: its own), or null; the note is removed either way. */
export function takeControlNote(root: string, version: string, now = Date.now()): string | null {
  let note: z.infer<typeof noteSchema> | null = null;
  try { note = load(root, CONTROL_NOTE_FILE, noteSchema.nullable(), null); } catch { /* Unreadable: no notice. */ }
  dropControlNote(root);
  if (!note || now < note.at || now - note.at >= CONTROL_NOTE_MS) return null;
  if (note.kind === 'start') return `Started from ${note.from}.`;
  if (note.kind === 'restart') return `Restarted from ${note.from}.`;
  // Started again on the old version: the installer did not finish, or the version installed was not the one noted.
  return !note.version || note.version === version ? `Updated to ${version} from ${note.from}.` : `Restarted from ${note.from}, but the update to ${note.version} did not install. Trace is still ${version}.`;
}
