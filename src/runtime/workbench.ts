import type { WorkbenchRequest, WorkbenchResponse } from '../../shared/workbench';
export async function workbench<T extends WorkbenchResponse>(request: WorkbenchRequest): Promise<T> { if (!window.codingHub) throw new Error('This feature requires the desktop app.'); const result = await window.codingHub.workbench(request); if (!result.ok) throw new Error(result.error.message); return result.value as T; }
/** The same, with what the host refused given back (its code and its words) rather than thrown: a dialog says a field's problem at the field. */
export async function workbenchAsk<T extends WorkbenchResponse>(request: WorkbenchRequest): Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }> {
  if (!window.codingHub) return { ok: false, error: { code: 'NO_HOST', message: 'This feature requires the desktop app.' } };
  try { const result = await window.codingHub.workbench(request); return result.ok ? { ok: true, value: result.value as T } : { ok: false, error: { code: result.error.code, message: result.error.message } }; }
  catch (error) { return { ok: false, error: { code: 'HOST_ERROR', message: (error as Error).message } }; }
}
