import { plainOutput } from '../../../shared/start-order';

/** The end of a failed check's output, as the agent is shown it: without colours, the last lines that fit. */
export function failureText(output: string, limit = 3500) { const text = plainOutput(output).replace(/\n{3,}/g, '\n\n').trim(); return text.length > limit ? `…${text.slice(-limit)}` : text; }
