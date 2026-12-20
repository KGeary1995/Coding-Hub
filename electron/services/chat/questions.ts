import { MAX_ANSWER_TEXT, MAX_QUESTION_TEXT, MAX_QUESTIONS, type ChatEvent, type ChatQuestion } from '../../../shared/chat';

type Field = ChatQuestion & { key: string; values?: (string | boolean)[] };
type Wire = { id: number | string; result: unknown };
const object = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
const string = (v: unknown) => typeof v === 'string' ? v.trim() : '';

/** A Codex choice is single-select. A question without choices is a text field. */
export function codexQuestions(raw: unknown): Field[] {
  if (!Array.isArray(raw) || raw.length > MAX_QUESTIONS) return [];
  return raw.map((value) => {
    const q = object(value);
    const options = Array.isArray(q.options) ? q.options.map((item) => ({ label: string(object(item).label), description: string(object(item).description) })) : [];
    return { key: q.isSecret || (q.options != null && !Array.isArray(q.options)) ? '' : string(q.id), header: string(q.header), question: string(q.question), options, multiSelect: false, ...(options.length && q.isOther === false ? { other: false } : {}) };
  });
}

/** Newer Codex versions send an agentMessage that can be answered after the turn ends. */
export function asyncQuestions(raw: unknown): Field[] {
  if (!Array.isArray(raw) || raw.length > MAX_QUESTIONS) return [];
  return raw.map((item, index) => {
    const q = object(item);
    const options = Array.isArray(q.options) ? q.options.map((label) => ({ label: string(label), description: '' })) : [];
    return { key: String(index), question: string(q.title), header: '', options, multiSelect: false };
  });
}

/** ACP form elicitation only. Never open a URL or collect secrets, and don't misrepresent unsupported constraints. */
export function formQuestions(params: Record<string, unknown>): Field[] {
  if (params.mode != null && params.mode !== 'form') return [];
  const schema = object(params.requestedSchema);
  const fields = Object.entries(object(schema.properties));
  if (fields.length > MAX_QUESTIONS || (schema.type && schema.type !== 'object')) return [];
  const result: Field[] = [];
  for (const [key, data] of fields) {
    const f = object(data);
    if (f.format || f.secret || f.isSecret || f.writeOnly || f.pattern || f.minLength || f.maxLength || /password|passphrase|secret|api[_-]?key|token/i.test(key)) return [];
    const question = string(f.title) || string(f.description) || key;
    const header = string(params.message);
    const base = { key, question, header, multiSelect: false };
    if (f.type === 'boolean') result.push({ ...base, options: ['Yes', 'No'].map((label) => ({ label, description: '' })), values: [true, false], other: false });
    else if (f.type !== 'string') return [];
    else if (Array.isArray(f.enum) || Array.isArray(f.oneOf)) {
      const items = (Array.isArray(f.enum) ? f.enum : f.oneOf) as unknown[];
      const values = items.map((entry) => typeof entry === 'string' ? entry : string(object(entry).const));
      if (!values.length || values.some((value) => !value)) return [];
      const options = items.map((entry, i) => ({ label: string(object(entry).title) || string(Array.isArray(f.enumNames) && f.enumNames[i]) || values[i], description: string(object(entry).description) }));
      result.push({ ...base, options, values, other: false });
    } else result.push({ ...base, options: [] });
  }
  return result;
}

/** Kept apart from command approvals. Even Full access cannot choose an answer for the person. */
export class QuestionRequests {
  private pending = new Map<string, { id: number | string; fields: Field[] }>();
  constructor(private kind: 'codex' | 'acp', private write: (reply: Wire) => void, private emit: (event: ChatEvent) => void, private followUp?: (answers: string[]) => void) {}
  get open() { return [...this.pending.keys()]; }
  get waiting() { return this.pending.size > 0; }
  ask(requestId: string, id: number | string, fields: Field[]) {
    const valid = fields.length && new Set(fields.map((f) => f.key)).size === fields.length &&
      fields.every((f) => f.key && f.question && f.question.length <= MAX_QUESTION_TEXT && f.header.length <= MAX_QUESTION_TEXT &&
        f.options.length <= 100 && new Set(f.options.map((o) => o.label)).size === f.options.length &&
        f.options.every((o) => o.label && o.label.length <= MAX_ANSWER_TEXT && o.description.length <= MAX_ANSWER_TEXT));
    if (!valid) {
      if (!this.followUp) this.write({ id, result: this.kind === 'codex' ? { answers: {} } : { action: 'decline' } });
      this.emit({ type: 'notice', text: 'The agent asked for a private or unsupported form. Trace skipped it without sharing any information.' });
      return;
    }
    // The shared answer contract uses the question text. Disambiguate repeated prompts without changing wire IDs.
    if (new Set(fields.map((f) => f.question)).size !== fields.length) fields = fields.map((f, i) => ({ ...f, question: (i + 1 + '. ' + f.question).slice(0, MAX_QUESTION_TEXT) }));
    this.pending.set(requestId, { id, fields });
    const questions = fields.map(({ key: _key, values: _values, ...q }) => q);
    this.emit({ type: 'permission', requestId, toolName: 'AskUserQuestion', description: questions[0].question, input: { questions }, canAllowEdits: false });
  }
  answer(requestId: string, allow: boolean, answers?: Record<string, string>) {
    const pending = this.pending.get(requestId);
    if (!pending) return false;
    const result = new Map<string, unknown>(); const chosen = new Map<string, string>();
    if (allow) for (const field of pending.fields) {
      const value = answers && Object.hasOwn(answers, field.question) ? answers[field.question] : undefined;
      if (!value?.trim() || value.length > MAX_ANSWER_TEXT) return false;
      const index = field.options.findIndex((o) => o.label === value);
      if (field.other === false && index < 0) return false;
      chosen.set(field.question, value);
      result.set(field.key, this.kind === 'codex' ? { answers: [value] } : field.values?.[index] ?? value);
    }
    this.pending.delete(requestId);
    if (this.followUp) { if (allow) this.followUp([...chosen.values()]); }
    else this.write({ id: pending.id, result: this.kind === 'codex' ? { answers: Object.fromEntries(result) }
      : allow ? { action: 'accept', content: Object.fromEntries(result) } : { action: 'decline' } });
    this.emit({ type: 'permission-done', requestId, ...(allow ? { answers: Object.fromEntries(chosen) } : { skipped: true }) });
    return true;
  }
  close(id?: unknown) {
    for (const [requestId, entry] of this.pending) if (id === undefined || entry.id === id) {
      this.pending.delete(requestId); this.emit({ type: 'permission-done', requestId });
    }
  }
}
