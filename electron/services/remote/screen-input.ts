import { spawn } from 'node:child_process';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import { keyAction } from './keysyms';
import type { ScreenInput } from './rfb-server';
import { WHOLE_DESKTOP, type PictureRegion } from './screen-layout';

/**
 * Presses keys and moves the mouse on Windows for a linked computer's viewer, with SendInput, through Windows
 * PowerShell (part of every Windows install): its Add-Type compiles this small C# loop, so Trace needs no native module.
 * Lines on stdin: `m <x> <y> <flags> <data>` (x, y 0–65535 across the virtual desktop: every display), `k <vk> <down> <extended>`, and
 * `c <code point> <down>` (a character: its key on this layout, else typed as Unicode).
 */
const HELPER = String.raw`
using System; using System.Runtime.InteropServices;
public static class TraceInput {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern short VkKeyScanW(char ch);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint code, uint type);
  static void Send(INPUT input) { SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT))); }
  static void Key(ushort vk, bool down, bool extended) { var input = new INPUT { type = 1 }; input.u.ki = new KEYBDINPUT { wVk = vk, wScan = (ushort)MapVirtualKeyW(vk, 0), dwFlags = (down ? 0u : 2u) | (extended ? 1u : 0u) }; Send(input); }
  static void Unicode(ushort unit, bool down) { var input = new INPUT { type = 1 }; input.u.ki = new KEYBDINPUT { wScan = unit, dwFlags = 4u | (down ? 0u : 2u) }; Send(input); }
  public static void Run() {
    Console.Out.WriteLine("ready"); Console.Out.Flush(); string line;
    while ((line = Console.In.ReadLine()) != null) {
      var p = line.Split(' ');
      try {
        if (p[0] == "m") { var input = new INPUT { type = 0 }; input.u.mi = new MOUSEINPUT { dx = int.Parse(p[1]), dy = int.Parse(p[2]), dwFlags = uint.Parse(p[3]), mouseData = unchecked((uint)int.Parse(p[4])) }; Send(input); }
        else if (p[0] == "k") Key(ushort.Parse(p[1]), p[2] == "1", p[3] == "1");
        else if (p[0] == "c") {
          var text = char.ConvertFromUtf32(int.Parse(p[1])); bool down = p[2] == "1";
          short scan = text.Length == 1 ? VkKeyScanW(text[0]) : (short)-1;
          if (scan != -1 && (scan & 0xff) != 0xff) Key((ushort)(scan & 0xff), down, false);
          else foreach (char unit in text) Unicode(unit, down);
        }
      } catch (Exception) { }
    }
  }
}`;
const SCRIPT = `$ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition @'\n${HELPER}\n'@; [TraceInput]::Run()`;
/** How the helper is started (exported so a Windows test can check that it compiles). */
export const helperArguments = () => ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')];
/** What WindowsInput needs of its helper: the PowerShell process, or a stand-in for it (relayHelper, tests). */
export interface InputHelper {
  stdin: { write(line: string): unknown; end(): unknown; on(event: 'error', listener: () => void): unknown };
  stdout: { resume(): unknown }; stderr: { resume(): unknown };
  on(event: 'error' | 'exit', listener: () => void): unknown;
}
/** The helper as a process of this one: it presses with this process's rights. */
/**
 * Windows PowerShell by its full path. A bare name is looked up in the current folder and on PATH first, and the
 * administrator side (input-relay.ts) and Windows' permission prompt (screen-share.ts) would run whatever is found there.
 */
export const POWERSHELL = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
export const localHelper = (): InputHelper => spawn(POWERSHELL, helperArguments(), { windowsHide: true });
/**
 * The helper on the administrator side (input-relay.ts), so the input also reaches apps running as administrator: the
 * same lines, sent to it on this computer with Trace's own key. Lines written while it connects wait, in order. When
 * it is not there (its task has not started yet, or was ended) or refuses, `local` presses instead, so everything but
 * those apps is still controlled. When the connection ends it reports an exit, and the next input connects again.
 */
export function relayHelper(port: number, token: string, local: () => InputHelper = localHelper): InputHelper {
  return connectedHelper((use, fail, closed) => {
    const request = http.request({ host: '127.0.0.1', port, path: '/input', timeout: 3000, headers: { Connection: 'Upgrade', Upgrade: 'trace-input', Authorization: `Bearer ${token}` } });
    request.on('upgrade', (_response, socket) => {
      // The connect timeout must not end a quiet session.
      socket.setTimeout(0); socket.on('error', () => {}); socket.on('close', closed); socket.resume();
      if (!use({ write: (line) => socket.write(line), end: () => socket.end() })) socket.destroy();
    });
    request.on('response', (response) => { response.resume(); fail(); }); request.on('error', fail); request.on('timeout', () => request.destroy(new Error('timeout')));
    request.end();
  }, local);
}
/**
 * The protected helper's pipe (native/trace-input.c, from 1.46), which the administrator task runs from Program Files:
 * the same lines. When it is not there, `fallback` (the older relay, then this process's own rights) presses instead.
 */
export function pipeHelper(pipe: string, fallback: () => InputHelper = localHelper): InputHelper {
  return connectedHelper((use, fail, closed) => {
    const socket = net.connect(pipe); let connected = false;
    socket.on('connect', () => { connected = true; socket.on('close', closed); if (!use({ write: (line) => socket.write(line), end: () => socket.end() })) socket.destroy(); });
    socket.on('error', () => { if (!connected) fail(); });
  }, fallback);
}
/**
 * An input helper reached by connecting (`open`): lines written while it connects wait, in order; when it cannot be
 * reached `local` presses instead; when the connection ends it reports an exit, and the next input connects again.
 */
function connectedHelper(open: (use: (target: { write(line: string): unknown; end(): unknown }) => boolean, fail: () => void, closed: () => void) => void, local: () => InputHelper): InputHelper {
  const events = new EventEmitter(); let waiting: string[] | null = []; let ended = false;
  let target: { write(line: string): unknown; end(): unknown } | null = null;
  const use = (next: NonNullable<typeof target>) => { if (target) return false; target = next; for (const line of waiting ?? []) next.write(line); waiting = null; if (ended) next.end(); return true; };
  const fallback = () => {
    if (target) return; const helper = local();
    helper.on('error', () => events.emit('exit')); helper.on('exit', () => events.emit('exit')); helper.stdout.resume(); helper.stderr.resume(); helper.stdin.on('error', () => {});
    use(helper.stdin);
  };
  open(use, fallback, () => events.emit('exit'));
  return {
    stdin: { write: (line) => (target ? target.write(line) : waiting?.push(line)), end: () => { ended = true; target?.end(); }, on: () => {} },
    stdout: { resume: () => {} }, stderr: { resume: () => {} }, on: (event, listener) => events.on(event, listener),
  };
}
/** ABSOLUTE with VIRTUALDESK: 0–65535 spans every display, matching the shared picture (screen-layout.ts). */
const MOVE = 0x0001; const ABSOLUTE = 0x8000 | 0x4000; const WHEEL = 0x0800; const HWHEEL = 0x1000;
/** VNC button bit → [down flag, up flag]: left, middle, right. */
const BUTTONS: [number, number, number][] = [[1, 0x0002, 0x0004], [2, 0x0020, 0x0040], [4, 0x0008, 0x0010]];

/** The commands for one VNC pointer event, given the buttons held before it (pure, for tests). */
export function pointerCommands(x: number, y: number, buttons: number, before: number, width: number, height: number, region: PictureRegion = WHOLE_DESKTOP): string[] {
  // A point in the picture, placed in the part of the desktop the picture shows (all of it, or one display).
  const ax = Math.round(65535 * (region.left + x / Math.max(1, width - 1) * region.width)); const ay = Math.round(65535 * (region.top + y / Math.max(1, height - 1) * region.height));
  const commands = [`m ${ax} ${ay} ${MOVE | ABSOLUTE} 0`];
  for (const [bit, down, up] of BUTTONS) if ((buttons & bit) !== (before & bit)) commands.push(`m ${ax} ${ay} ${ABSOLUTE | (buttons & bit ? down : up)} 0`);
  // Wheel "buttons" are pressed and released for each notch; act on the press.
  if (buttons & 8 && !(before & 8)) commands.push(`m 0 0 ${WHEEL} 120`);
  if (buttons & 16 && !(before & 16)) commands.push(`m 0 0 ${WHEEL} -120`);
  if (buttons & 32 && !(before & 32)) commands.push(`m 0 0 ${HWHEEL} -120`);
  if (buttons & 64 && !(before & 64)) commands.push(`m 0 0 ${HWHEEL} 120`);
  return commands;
}
export function keyCommand(keysym: number, down: boolean): string | null {
  const action = keyAction(keysym); if (!action) return null;
  return 'vk' in action ? `k ${action.vk} ${down ? 1 : 0} ${action.extended ? 1 : 0}` : `c ${action.char} ${down ? 1 : 0}`;
}

/**
 * Input for one viewer. Keys still held when the viewer leaves are released, so nothing stays pressed here.
 * Windows refuses input to windows running as administrator (and the sign-in screen) from a normal app; relayHelper
 * sends it through the administrator side instead.
 */
export class WindowsInput implements ScreenInput {
  private helper: InputHelper | null = null; private buttons = 0; private held = new Set<number>();
  constructor(private width: number, private height: number, private setClipboard: (text: string) => void | Promise<void>, private spawnHelper: () => InputHelper = localHelper, private region: PictureRegion = WHOLE_DESKTOP) { this.start(); }

  pointer(x: number, y: number, buttons: number) { for (const command of pointerCommands(x, y, buttons, this.buttons, this.width, this.height, this.region)) this.send(command); this.buttons = buttons; }
  key(keysym: number, down: boolean) {
    const command = keyCommand(keysym, down); if (!command) return;
    if (down) this.held.add(keysym); else this.held.delete(keysym);
    this.send(command);
  }
  clipboard(text: string) { return this.setClipboard(text); }
  close() {
    for (const keysym of this.held) { const command = keyCommand(keysym, false); if (command) this.send(command); } this.held.clear();
    if (this.buttons) this.pointer(0, 0, 0);
    this.helper?.stdin.end(); this.helper = null;
  }
  /** Started with the viewer, not on its first input: compiling the helper takes a while, and the first clicks waited for it. */
  private start() {
    const helper = this.spawnHelper(); this.helper = helper;
    helper.on('error', () => { if (this.helper === helper) this.helper = null; }); helper.on('exit', () => { if (this.helper === helper) this.helper = null; });
    helper.stdout.resume(); helper.stderr.resume(); helper.stdin.on('error', () => {});
    return helper;
  }
  /** A helper that exited is started again on the next input. Lines written before Add-Type finishes wait in the pipe, in order. */
  private send(command: string) { (this.helper ?? this.start()).stdin.write(command + '\n'); }
}
