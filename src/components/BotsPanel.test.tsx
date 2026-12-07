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
    expect(renderToStaticMarkup(<BotAvatar bot={{ name: 'Ops', avatar: { kind: 'image', data: 'data:image/png;base64,iVBORw0KGgo=' } }} />)).toMatch(/<img[^>]*src="data:image\/png;base64,iVBORw0KGgo="/);
  });

  it('shows the schedule in words with its next times, and keeps a custom agent’s routines in its chat', () => {
    const html = renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), timezone: 'UTC' }} custom setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(html).toContain('Weekdays at 08:00, UTC. Next:'); expect(html).toMatch(/<select[^>]*aria-label="Routine target"[^>]*disabled=""/);
    expect(renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), pick: null, cron: '0 8 * *' }} custom={false} setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).toContain('Use a five-field cron');
  });

  it('never offers routines more permission than the bot', () => {
    const html = renderToStaticMarkup(<BotEditor form={{ ...NEW_BOT(), permissions: 'edits' }} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} />);
    const routines = html.match(/aria-label="Routine permission"[\s\S]*?<\/select>/)![0];
    expect(routines).toContain('Allow edits'); expect(routines).not.toContain('Full access');
  });
});
