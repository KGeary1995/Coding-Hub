import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BotAvatar, BotEditor, NEW_BOT, NEW_ROUTINE, RoutineEditor, triggerWords } from './BotsPanel';

describe('the Bots page', () => {
  it('says each trigger in words', () => {
    expect(triggerWords({ trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'Europe/London' } })).toBe('Weekdays at 08:00 (Europe/London)');
    expect(triggerWords({ trigger: { kind: 'github', repos: ['o/r'], events: ['checks-failed'] } })).toBe('GitHub o/r: checks fail on a pull request');
    expect(triggerWords({ trigger: { kind: 'webhook' } })).toBe('Signed webhook');
  });

  it('draws an initial on its colour, or the picture, never markup from the name', () => {
    expect(renderToStaticMarkup(<BotAvatar bot={{ name: '<b>ops', avatar: { kind: 'initial', color: '#4f8cff' } }} />)).toContain('&lt;');
    // Its colour is a token's class, not a colour written in the markup (docs/design/midnight/README.md, section 8).
    const violet = renderToStaticMarkup(<BotAvatar bot={{ name: 'Ops', avatar: { kind: 'initial', color: '#7c5cff' } }} />);
    expect(violet).toContain('class="bot-avatar bot-tone-1"'); expect(violet).not.toContain('background');
    expect(renderToStaticMarkup(<BotAvatar bot={{ name: 'Ops', avatar: { kind: 'image', data: 'data:image/png;base64,iVBORw0KGgo=' } }} />)).toMatch(/<img[^>]*src="data:image\/png;base64,iVBORw0KGgo="/);
  });

  it('shows the schedule in words with its next times, and offers each agent only the places its routines can run', () => {
    const targets = (html: string) => html.match(/aria-label="Routine target"[\s\S]*?<\/select>/)![0];
    const custom = renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), timezone: 'UTC' }} engine="custom" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(custom).toContain('Weekdays at 08:00, UTC. Next:'); expect(targets(custom)).toContain('As a task'); expect(targets(custom)).not.toContain('On its own');
    // Gemini CLI has no chat in Trace: its routines can only be tasks, so there is nothing to choose.
    const gemini = renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), target: 'task' }} engine="gemini" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(gemini).toMatch(/<select[^>]*aria-label="Routine target"[^>]*disabled=""/); expect(gemini).toContain('on the Tasks board');
    expect(targets(renderToStaticMarkup(<RoutineEditor form={NEW_ROUTINE()} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).match(/<option/g)).toHaveLength(3);
    expect(renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), pick: null, cron: '0 8 * *' }} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).toContain('Use a five-field cron');
  });

  it('shows a webhook routine’s address on this computer, and why it is not taken there', () => {
    const form = { ...NEW_ROUTINE(), id: '44444444-4444-4444-8444-444444444444', kind: 'webhook' as const };
    expect(renderToStaticMarkup(<RoutineEditor form={form} engine="claude" hook={{ url: 'http://127.0.0.1:47824', error: null }} setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).toContain('<code>http://127.0.0.1:47824/api/bot-hook/44444444-4444-4444-8444-444444444444</code>');
    expect(renderToStaticMarkup(<RoutineEditor form={form} engine="claude" hook={{ url: null, error: 'Port 47824 on this computer is in use by another program.' }} setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).toContain('in use by another program');
  });

  it('never offers routines more permission than the bot', () => {
    const html = renderToStaticMarkup(<BotEditor form={{ ...NEW_BOT(), permissions: 'edits' }} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} />);
    const routines = html.match(/aria-label="Routine permission"[\s\S]*?<\/select>/)![0];
    expect(routines).toContain('Allow edits'); expect(routines).not.toContain('Full access');
  });
});
