import type { ConnectorClient } from '../../shared/connector';

/** The assistant's name comes from its document: always escaped. */
const escape = (value: string) => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
const STYLE = 'body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:12vh auto;padding:0 1.25rem;color:#1a1c22;background:#fff}h1{font-size:1.35rem;line-height:1.3}label{display:block;margin:1.25rem 0 .4rem;font-weight:600}input{font:1.5rem ui-monospace,monospace;letter-spacing:.2em;width:100%;box-sizing:border-box;padding:.5rem .7rem;border:1px solid #6b7080;border-radius:.4rem;background:transparent;color:inherit}button{font:inherit;font-weight:600;padding:.6rem 1.1rem;margin:1.25rem .5rem 0 0;border:1px solid #6b7080;border-radius:.4rem;background:transparent;color:inherit;cursor:pointer}button.main{background:#2b4bd8;border-color:#2b4bd8;color:#fff}.problem{border-left:3px solid #c0392b;padding-left:.8rem}@media(prefers-color-scheme:dark){body{color:#e8eaf0;background:#14161c}}';
/** A form's redirect counts for `form-action` too, so the two places it may end are named. */
const POLICY = `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai https://chatgpt.com; frame-ancestors 'none'; base-uri 'none'`;

function page(title: string, body: string, status: number, headers = new Headers()) {
  headers.set('content-type', 'text/html; charset=utf-8'); headers.set('content-security-policy', POLICY); headers.set('x-frame-options', 'DENY');
  headers.set('cache-control', 'no-store'); headers.set('referrer-policy', 'no-referrer'); headers.set('x-content-type-options', 'nosniff');
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main><h1>${escape(title)}</h1>${body}</main></body></html>`, { status, headers });
}
export const problemPage = (title: string, text: string, status = 400) => page(title, `<p>${escape(text)}</p>`, status);
/** Asks for the code Trace shows. `headers` bind the form to this browser (the library's beginConsent). */
export const codePage = (client: ConnectorClient, handle: string, headers: Headers, problem?: string) => page(`Connect ${client.name} to Trace`, `<p>${escape(client.name)} (<strong>${escape(client.domain)}</strong>) asks to connect. It can reach only the projects you choose in Trace, and do there what you allow.</p>${problem ? `<p class="problem" role="alert">${escape(problem)}</p>` : ''}<form method="post"><input type="hidden" name="handle" value="${escape(handle)}"><label for="code">Code shown in Trace</label><input id="code" name="code" inputmode="numeric" autocomplete="off" maxlength="9" autofocus><p>Type it only if you opened this page yourself, from ${escape(client.name)}.</p><button class="main" name="decision" value="connect">Connect</button><button name="decision" value="cancel">Cancel</button></form>`, 200, headers);
