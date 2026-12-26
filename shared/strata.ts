/**
 * Strata (local models, https://github.com/Niko1221/Strata) in Trace (docs/strata.md). It runs as the ready-made custom
 * agent `strata` (shared/agent-catalog.ts), a chat only: Strata's own coding agent, the DeepSeek Harness inside its app,
 * started by Trace over ACP and pointed at the model Strata has loaded on this computer
 * (electron/services/agents/strata.ts). The id is the catalog's: a definition saved under another id is an ordinary custom agent.
 */
export const STRATA_ID = 'strata';
/** Where Strata serves its loaded model, and the variable of the definition that names another port. */
export const STRATA_URL = 'http://127.0.0.1:8080'; export const STRATA_URL_VARIABLE = 'STRATA_URL';
