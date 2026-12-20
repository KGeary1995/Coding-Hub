import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LinkedTraceStatus } from '../../../shared/remote';
import { TraceButtons, TraceLine, traceControls, updateProgress } from './LinkedTraceControls';

const status = (fields: Partial<LinkedTraceStatus> = {}, update: Partial<LinkedTraceStatus['update']> = {}): LinkedTraceStatus => ({ version: '1.61.0', platform: 'win32', running: 0, kept: 0,
  update: { phase: 'idle', availableVersion: null, progress: null, message: '', canUpdate: true, note: null, ...update }, ...fields });
const buttons = (controls: ReturnType<typeof traceControls>, fields: Partial<Parameters<typeof TraceButtons>[0]> = {}) => renderToStaticMarkup(<TraceButtons name="MacBook" connected controls={controls} busy={null} restarting={false} onRestart={() => {}} onUpdate={() => {}} {...fields} />);
const line = (controls: ReturnType<typeof traceControls>, fields: Partial<Parameters<typeof TraceLine>[0]> = {}) => renderToStaticMarkup(<TraceLine name="MacBook" controls={controls} confirm={null} note={null} onConfirm={() => {}} onCancel={() => {}} {...fields} />);

describe('Restart and Update on another computer\'s tab', () => {
  it('offers Restart and Update, with the version waiting there', () => {
    const html = buttons(traceControls('MacBook', status({}, { phase: 'available', availableVersion: '1.62.0' }), 0));
    expect(html).toContain('>Restart</span>'); expect(html).toContain('>Update to 1.62.0</span>');
    expect(buttons(traceControls('MacBook', status({}, { phase: 'current', availableVersion: '1.61.0' }), 0))).toContain('>Update</span>');
  });
  it('has no Restart for a Trace there too old to restart, and still offers its Update', () => {
    const html = buttons(traceControls('MacBook', null, 0)); expect(html).not.toContain('Restart'); expect(html).toContain('>Update</span>');
  });
  it('greys out Update for a copy updated by hand, and both while disconnected or restarting', () => {
    expect(buttons(traceControls('PC', status({}, { canUpdate: false }), 0))).toMatch(/<button[^>]*disabled=""[^>]*title="Trace on PC is a source or portable copy, updated by hand there"/);
    for (const html of [buttons(traceControls('MacBook', status(), 0), { connected: false }), buttons(traceControls('MacBook', status(), 0), { restarting: true })]) expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(buttons(traceControls('MacBook', status(), 0), { restarting: true })).toContain('>Restarting</span>');
  });
  it('asks first only when channels run there, saying the kept ones keep running and the rest start again', () => {
    expect(traceControls('PC', status(), 0)).toMatchObject({ restartConfirm: null, updateConfirm: null });
    const controls = traceControls('PC', status({ running: 3, kept: 2 }), 3);
    expect(controls.restartConfirm).toBe('Restart Trace on PC? 2 channels keep running; 1 channel stops and starts again on its conversation.');
    expect(controls.updateConfirm).toBe('Install the latest Trace on PC? It restarts there. 2 channels keep running; 1 channel stops and starts again on its conversation.');
    const html = line(controls, { confirm: 'restart', name: 'PC' });
    expect(html).toContain('ui-banner info'); expect(html).toContain('aria-label="Restart Trace on PC?"'); expect(html).toContain('>Restart</span>'); expect(html).toContain('>Cancel</span>');
  });
  it('updates a Mac that keeps its channels through an update as Windows: no warning', () => {
    const controls = traceControls('MacBook', status({ platform: 'darwin', running: 3, kept: 2, keptStop: false }), 3);
    expect(controls.stopsKept).toBe(false); expect(controls.updateConfirm).toBe('Install the latest Trace on MacBook? It restarts there. 2 channels keep running; 1 channel stops and starts again on its conversation.');
    expect(line(controls, { confirm: 'update' })).toContain('>Update</span>');
  });
  it('warns when an update there stops kept channels (App Translocation), and asks to confirm that', () => {
    const controls = traceControls('MacBook', status({ platform: 'darwin', running: 1, kept: 1, keptStop: true }), 1);
    expect(controls.stopsKept).toBe(true); expect(controls.updateConfirm).toMatch(/^Updating Trace on MacBook stops its 1 channel kept running in the background: Trace there runs from a copy macOS opened in App Translocation\./);
    expect(line(controls, { confirm: 'update' })).toContain('>Update and stop them</span>');
  });
  it('warns plainly that a Mac on an earlier Trace (no keptStop) stops its kept channels with an update, and asks to confirm that', () => {
    const controls = traceControls('MacBook', status({ platform: 'darwin', running: 2, kept: 2 }), 2);
    expect(controls.stopsKept).toBe(true); expect(controls.updateConfirm).toMatch(/^Updating Trace on MacBook stops its 2 channels kept running in the background: on a Mac they run from the app the update replaces\./);
    const html = line(controls, { confirm: 'update' });
    expect(html).toContain('ui-banner warning'); expect(html).toContain('lucide-triangle-alert'); expect(html).toContain('>Update and stop them</span>');
    // A Mac's restart leaves them running, as Windows' update does.
    expect(traceControls('MacBook', status({ platform: 'darwin', running: 2, kept: 2 }), 2).restartConfirm).toBe('Restart Trace on MacBook? 2 channels keep running.');
    expect(traceControls('PC', status({ running: 2, kept: 2 }), 2).stopsKept).toBe(false);
  });
  it('shows what the last request did, a refusal as an error', () => {
    expect(line(traceControls('PC', status(), 0), { note: { text: 'Restarting Trace there.', error: false } })).toBe('<p class="linked-trace-note muted" role="status">Restarting Trace there.</p>');
    expect(line(traceControls('PC', status(), 0), { note: { text: 'Something is running there.', error: true } })).toContain('class="linked-trace-note error-message"');
    expect(line(traceControls('PC', status(), 0))).toBe('');
    // Refused because kept channels would stop, with its status not read again: its own words, warned, and the button says so.
    const refused = line(traceControls('MacBook', undefined, 0), { confirm: 'update', kept: '1 channel there is kept running by the background runner.' });
    expect(refused).toContain('ui-banner warning'); expect(refused).toContain('1 channel there is kept running by the background runner.'); expect(refused).toContain('>Update and stop them</span>');
  });
  it('follows a download there, and says why it was not installed', () => {
    expect(updateProgress('PC', status({}, { phase: 'downloading', availableVersion: '1.62.0', progress: 41.6 }))).toEqual({ text: 'Downloading 1.62.0 on PC: 42%…', error: false });
    expect(updateProgress('PC', status({}, { phase: 'installing', availableVersion: '1.62.0' }))).toEqual({ text: 'Installing 1.62.0 on PC; Trace there restarts.', error: false });
    expect(updateProgress('PC', status({}, { phase: 'ready', note: 'Trace 1.62.0 is downloaded there but not installed: busy.' }))).toEqual({ text: 'Trace 1.62.0 is downloaded there but not installed: busy.', error: true });
    // Downloaded with no note: it installs once Trace there has saved, so the tab goes on following it.
    expect(updateProgress('PC', status({}, { phase: 'ready', availableVersion: '1.62.0' }))).toEqual({ text: '1.62.0 is downloaded on PC; Trace there restarts to install it.', error: false });
    // A check that found nothing newer says so, rather than leaving "Checking…" up.
    expect(updateProgress('PC', status({}, { phase: 'current' }))).toEqual({ text: 'Trace 1.61.0 on PC is the latest version.', error: false });
    expect(updateProgress('PC', status())).toBeNull();
  });
});
