// Where the channel-tools MCP server (channel-server.ts) finds the loopback address Trace gave its run. The address is the
// only secret that server's requests carry, so it never goes on a command line, which other accounts on the computer can
// read (ps). Claude gets it in a private settings file and Gemini in its environment; Codex takes its MCP servers as
// --config arguments, so those name a private file (0600, in Trace's 0700 channel-tools folder) that holds it. A custom
// agent that takes its servers the same way (codex-toml) gets the same file (main.ts customLaunch).
import fs from 'node:fs';

/** The address for this server: from the environment, else from the private file the environment names. '' without either. */
export function channelToolsAddress(env: NodeJS.ProcessEnv, read: (file: string) => string = (file) => fs.readFileSync(file, 'utf8')): string {
  if (env.CODING_HUB_CHANNEL_TOOLS_URL) return env.CODING_HUB_CHANNEL_TOOLS_URL;
  const file = env.CODING_HUB_CHANNEL_TOOLS_FILE; if (!file) return '';
  // Unreadable (its run ended and Trace removed it): not an address, so the server says so and exits.
  try { return read(file).trim() || 'unreadable'; } catch { return 'unreadable'; }
}
/** How long each CLI lets one of these tools take, in seconds: past the longest wait (30 minutes), whatever its own limit is. */
export const CHANNEL_TOOL_SECONDS = 1900;
/** Codex's --config arguments for the server: its time limit, its program, and the file that holds the address (TOML strings, as JSON writes them). */
export function codexChannelToolsArgs(command: string, args: readonly string[], addressFile: string): string[] {
  return ['--config', `mcp_servers.trace-channels.tool_timeout_sec=${CHANNEL_TOOL_SECONDS}`, '--config', `mcp_servers.trace-channels.command=${JSON.stringify(command)}`, '--config', `mcp_servers.trace-channels.args=${JSON.stringify(args)}`, '--config', `mcp_servers.trace-channels.env={ELECTRON_RUN_AS_NODE="1",CODING_HUB_CHANNEL_TOOLS_FILE=${JSON.stringify(addressFile)}}`];
}
