# The Trace connector's relay

A small Cloudflare Worker that lets Claude or ChatGPT reach Trace on one computer. Trace dials out to it, so nothing on
the computer is opened to the internet. The design and its limits: [docs/plans/trace-connector.md](../docs/plans/trace-connector.md).

**Not released.** It is the owner's alone until its security reviews are done. It can only list channels.

| File | What it does |
|---|---|
| `src/index.ts` | The sign-in server and the sign-in page's rules: which assistants, which return addresses |
| `src/relay.ts` | The one Durable Object: Trace's connection, its key check, and the sign-in records |
| `src/mcp.ts` | The MCP server and its tools. `src/page.ts`: the sign-in page. `src/store.ts`: the library's storage |
| `../shared/connector.ts` | What the relay and Trace say to each other |

## Setting it up

1. Make an empty file named `connector-preview` in Trace's storage folder (`~/.coding-hub`), then open **Settings →
   Phone and computers → Assistants** and choose **Set up the connector**. It shows this computer's **public key**.
2. Here, with Node 22.19 or newer: `npm ci`, `npx wrangler login` (once), then

   ```sh
   npm run deploy -- --var TRACE_PUBLIC_KEY:<the public key>
   ```

   The public key is not a secret. The private one never leaves the computer.
3. Enter the address it prints in Trace, and turn on **Connect Trace to the relay**.
4. Choose **Connect an assistant**, add `https://<address>/mcp` as a custom connector in Claude or ChatGPT within five
   minutes, and type the code Trace shows on the page that opens. Then choose its projects in Trace.

To take it down: **Remove the connector** in Trace, then `npm run remove` here.

## Checks

| Command | What it does |
|---|---|
| `npm run typecheck` | Types |
| `npm test` | The built relay in Cloudflare's own runtime on this computer, with stand-ins for Trace and both assistants |
| `npm run test:trace` | The same relay with Trace's real service (`npm run build:host` in the folder above first) |
