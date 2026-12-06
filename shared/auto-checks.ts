/** An automatic check's state in a project folder (electron/services/workbench/auto-checks.ts), shown on its channels. */
export interface AutoCheckStatus {
  folder: string;
  /** The channel it shows on: the one a failure is sent to (where channels share a folder, the one whose turn changed the files), else the one whose turn ended last. */
  sessionId: string;
  state: 'running' | 'passed' | 'failed';
  /** The command running or failed; none once all passed. */
  command: string | null;
  summary: string;
  /** The end of a failed check's output. */
  output?: string;
  at: string;
}
