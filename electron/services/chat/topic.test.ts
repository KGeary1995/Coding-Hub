import { describe, expect, it } from 'vitest';
import { saysNothing } from '../../../shared/channel-name';
import { cleanTopic, goodTopic, topicContext, topicPrompt } from './topic';

describe('what a chat is about', () => {
  it('knows a message that only answers from one that says something', () => {
    for (const text of ['Proceed', 'yes', 'Yes, go ahead.', 'updated.', '1. Yes. 2. Yes', 'all as recommended', 'ok thanks!']) expect(saysNothing(text), text).toBe(true);
    for (const text of ['Fix tests', 'yes, merge #12 and upload the 21 pictures', 'Update the footer', 'Go through the logs', '']) expect(saysNothing(text), text).toBe(false);
  });
  it('gives the name a channel has only when it is a real one, so it is kept while it fits', () => {
    expect(goodTopic('claude', 'Picture upload retries')).toBe('Picture upload retries');
    for (const name of ['Claude Code', 'Proceed', 'updated. Chat messages that are midwork get interr…', '', null, undefined]) expect(goodTopic('claude', name)).toBeNull();
  });
  it('is made from the latest messages and the reply, each cut', () => {
    const context = topicContext('Old name', ['one', 'two', 'x'.repeat(900), ''], 'y'.repeat(5000));
    expect(context).toMatch(/^Current title: Old name\nKeep it unless/); expect(context).not.toContain('one'); expect(context).toContain('two'); expect(context).toContain('(an image)'); expect(context.length).toBeLessThan(2200);
    expect(topicContext(null, ['Fix it'], 'Done.')).toBe('The person wrote:\nFix it\n\nThe agent replied:\nDone.'); expect(topicPrompt('abc')).toContain('\n\nabc\n');
  });
  it('takes a title as one clean line, and nothing that is not a title', () => {
    expect(cleanTopic('"Calendar week time zone."\nmore')).toBe('Calendar week time zone'.concat('')); expect(cleanTopic('x'.repeat(200))).toBeNull(); expect(cleanTopic(' ')).toBeNull(); expect(cleanTopic(3)).toBeNull();
  });
});
