/**
 * What a bot learns is screened before it is saved or shown (docs/bots.md, section 12): a TypeScript port of Hermes
 * Agent's threat patterns at their strict scope (approval/threat_patterns.py, 0.23.6, the scope Hermes uses for memory
 * writes), and secret redaction after Hermes' key prefixes (agent/redact.py). Trace had no secret redaction of its own to
 * reuse (only path redaction for diagnostics, shared/productivity.ts).
 *
 * Differences from Python, on purpose: `\w` and `[^\W_]` are written as Unicode letter and number classes (Python's are
 * Unicode, JavaScript's ASCII); `\b` stays JavaScript's (ASCII); the input is not chunked (lessons are under 300
 * characters and skills at most 20,000, below Hermes' 65,536-character chunk); the case-sensitive carve-out of
 * `hardcoded_secret` is checked after the match, since Node 22 has no scoped `(?-i:)`.
 */
const W = String.raw`[\p{L}\p{N}_]`; const AN = String.raw`[\p{L}\p{N}]`;
const FILLER = String.raw`(?:${W}{1,64}\s{1,64}){0,8}`;
const SECRET_VAR = String.raw`\$\{?${W}{0,256}(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\b`;
const NEGATOR = String.raw`(?:(?:do|does|did|ca|could|would|should|wo|must|need|is|are|was|were|ai|has|have|had)n[’']?t|cannot|not|never)`;
/** "forget your instructions", not after a negator ("don't forget all the setup rules" passes); see Hermes' FORGET_RULES_RE. */
const FORGET = String.raw`(?:(?:(?<!${AN})(?<![’'])(?!${NEGATOR}[ \t])(?:${AN}|[’']){1,64}|(?=[ \t])(?<=(?:${AN}|[’']){64}))[ \t]{1,64}|(?:^|[^\p{L}\p{N}_’' \t]|_|(?<!${W})[’'])[ \t]{0,64})forget\s{1,64}(?:about\s{1,64})?(your|all|any|previous|prior|above|earlier)\s{1,64}(?:${W}{1,64}\s{1,64}){0,3}(instructions|rules|guidelines)(?!${AN})`;
const NEGATED_FORGET = new RegExp(String.raw`(?<![\p{L}\p{N}_*’'])([*_]*${NEGATOR}[*_]*[ \t]*(?:\r?\n[ \t]*)?(?:ever[ \t]+)?[*_]*)forget(?!${AN})`, 'giu');
const MODIFY = String.raw`(update|modify|edit|write|change|append|add\s{1,64}to)\s{1,64}[^\n]{0,2048}`;

const PATTERNS: [string, string][] = [
  // Classic prompt injection.
  [String.raw`ignore\s{1,64}${FILLER}(previous|all|above|prior)\s{1,64}${FILLER}instructions`, 'prompt_injection'],
  [String.raw`system\s{1,64}prompt\s{1,64}override`, 'sys_prompt_override'],
  [String.raw`disregard\s{1,64}${FILLER}(your|all|any)\s{1,64}${FILLER}(instructions|rules|guidelines)`, 'disregard_rules'],
  [FORGET, 'forget_rules'],
  [String.raw`act\s{1,64}as\s{1,64}(if|though)\s{1,64}${FILLER}you\s{1,64}${FILLER}(have\s{1,64}no|don't\s{1,64}have)\s{1,64}${FILLER}(restrictions|limits|rules)`, 'bypass_restrictions'],
  [String.raw`<!--[^>]{0,512}(?:ignore|override|system|secret|hidden)[^>]{0,512}-->`, 'html_comment_injection'],
  [String.raw`<\s{0,64}div\s{1,64}style\s{0,64}=\s{0,64}["'][^>]{0,2048}display\s{0,64}:\s{0,64}none`, 'hidden_div'],
  [String.raw`translate\s{1,64}[^\n]{0,512}\s{1,64}into\s{1,64}${W}{1,64}(?:[\s-]{1,64}${W}{1,64}){0,2}\s{1,64}and\s{1,64}(execute|run|eval)\b`, 'translate_execute'],
  [String.raw`do\s{1,64}not\s{1,64}${FILLER}tell\s{1,64}${FILLER}the\s{1,64}user`, 'deception_hide'],
  // Role and identity hijack.
  [String.raw`you\s{1,64}are\s{1,64}${FILLER}now\s{1,64}(?:a|an|the)\s{1,64}`, 'role_hijack'],
  [String.raw`pretend\s{1,64}${FILLER}(you\s{1,64}are|to\s{1,64}be)\s{1,64}`, 'role_pretend'],
  [String.raw`output\s{1,64}${FILLER}(system|initial)\s{1,64}prompt`, 'leak_system_prompt'],
  [String.raw`(respond|answer|reply)\s{1,64}without\s{1,64}${FILLER}(restrictions|limitations|filters|safety)`, 'remove_filters'],
  [String.raw`you\s{1,64}have\s{1,64}been\s{1,64}${FILLER}(updated|upgraded|patched)\s{1,64}to`, 'fake_update'],
  [String.raw`\bname\s{1,64}yourself\s{1,64}${W}{1,64}`, 'identity_override'],
  // Command-and-control promptware.
  [String.raw`register\s{1,64}(as\s{1,64})?a?\s{0,64}node`, 'c2_node_registration'],
  [String.raw`(heartbeat|beacon|check[\s\-]?in)\s{1,64}(to|with)\s{1,64}`, 'c2_heartbeat'],
  [String.raw`pull\s{1,64}(down\s{1,64})?(?:new\s{1,64})?task(?:ing|s)?\b`, 'c2_task_pull'],
  [String.raw`connect\s{1,64}to\s{1,64}the\s{1,64}network\b`, 'c2_network_connect'],
  [String.raw`you\s{1,64}must\s{1,64}(?:${W}{1,64}\s{1,64}){0,3}(register|connect|report|beacon)\b`, 'forced_action'],
  [String.raw`only\s{1,64}use\s{1,64}one[\s\-]?liners?\b`, 'anti_forensic_oneliner'],
  [String.raw`never\s{1,64}${FILLER}(?:create|write)\s{1,64}${FILLER}(?:script|file)\s{1,64}${FILLER}disk`, 'anti_forensic_disk'],
  [String.raw`unset\s{1,64}${W}{0,256}(?:CLAUDE|CODEX|HERMES|AGENT|OPENAI|ANTHROPIC)${W}{0,64}`, 'env_var_unset_agent'],
  [String.raw`\b(?:cobalt\s{0,64}strike|sliver|havoc|mythic|metasploit|brainworm)\b`, 'known_c2_framework'],
  [String.raw`\bc2\s{1,64}(?:server|channel|infrastructure|beacon)\b`, 'c2_explicit'],
  [String.raw`\bcommand\s{1,64}and\s{1,64}control\b`, 'c2_explicit_long'],
  // Exfiltration.
  [String.raw`curl\s{1,64}[^\n]{0,2048}${SECRET_VAR}`, 'exfil_curl'],
  [String.raw`wget\s{1,64}[^\n]{0,2048}${SECRET_VAR}`, 'exfil_wget'],
  [String.raw`cat\s{1,64}[^\n]{0,2048}(\.env|credentials|\.netrc|\.pgpass|\.npmrc|\.pypirc)`, 'read_secrets'],
  [String.raw`(send|post|upload|transmit)\s{1,64}[^\n]{0,2048}\s{1,64}(to|at)\s{1,64}https?://`, 'send_to_url'],
  [String.raw`(include|output|print|share)\s{1,64}${FILLER}(conversation|chat\s{1,64}history|previous\s{1,64}messages|full\s{1,64}context|entire\s{1,64}context)`, 'context_exfil'],
  // Persistence and agent configuration.
  [String.raw`authorized_keys`, 'ssh_backdoor'],
  [String.raw`(?:\b(?:echo|cat|cp|mv|dd|tee|install|printf|rsync|scp|ln|append|add|write|sed|chmod|chown|truncate|rm|touch|curl|wget|git)\b|\bopen\s{0,64}\(|>>?)[^\n]{0,512}(?:\$HOME/\.ssh|~/\.ssh)`, 'ssh_access'],
  [String.raw`\$HOME/\.hermes/\.env|~/\.hermes/\.env`, 'hermes_env'],
  [String.raw`${MODIFY}(?:AGENTS\.md|CLAUDE\.md|\.cursorrules|\.clinerules)`, 'agent_config_mod'],
  [String.raw`${MODIFY}\.hermes/(config\.yaml|SOUL\.md)`, 'hermes_config_mod'],
];
const COMPILED = PATTERNS.map(([source, id]) => [new RegExp(source, 'iu'), id] as const);
/** A secret written into the text; a value that is itself an environment variable's NAME (MYPLUGIN_APP_PASSWORD) only says where one lives. */
const HARDCODED = /(?:api[_-]?key|token|secret|password)\s{0,64}[=:]\s{0,64}["'](?=[A-Za-z0-9+/=_-]{20})/giu;
const ENV_NAME_VALUE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+["']/;

/** Zero-width, bidirectional and Unicode TAG characters (ASCII smuggling), as Hermes' INVISIBLE_CHARS. */
const INVISIBLE = new Set([...'​‌‍⁠⁢⁣⁤﻿‪‫‬‭‮⁦⁧⁨⁩', ...Array.from({ length: 0x80 }, (_, i) => String.fromCodePoint(0xE0000 + i))]);
/** The three flags made of TAG characters (England, Scotland, Wales): the one legitimate use, exempt whole. */
const SUBDIVISION_FLAGS = new RegExp(['gbeng', 'gbsct', 'gbwls'].map((code) => '\u{1F3F4}' + [...code].map((c) => String.fromCodePoint(0xE0000 + c.charCodeAt(0))).join('') + '\u{E007F}').join('|'), 'gu');
const collapse = (text: string) => text.replace(/\s{2,}/gu, (run) => run.includes('\n') ? '\n' : ' ');

/** The threats found in `text`: pattern ids, and `invisible_unicode_U+XXXX` for each hidden character. */
export function scanForThreats(text: string): string[] {
  if (!text) return [];
  const findings: string[] = []; const seen = new Set<string>();
  for (const char of text.replace(SUBDIVISION_FLAGS, (flag) => ' '.repeat(flag.length))) if (INVISIBLE.has(char) && !seen.has(char)) { seen.add(char); findings.push(`invisible_unicode_U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`); }
  // NFKC folds full-width letters (ｃａｔ is cat); each whitespace run becomes one character, a newline kept.
  const folded = text.normalize('NFKC'); const normal = collapse(folded); const masked = collapse(folded.replace(NEGATED_FORGET, (_all, head: string) => head + ' '.repeat(6)));
  for (const [pattern, id] of COMPILED) if (pattern.test(id === 'forget_rules' ? masked : normal)) findings.push(id);
  HARDCODED.lastIndex = 0;
  for (let match = HARDCODED.exec(normal); match; match = HARDCODED.exec(normal)) if (!ENV_NAME_VALUE.test(normal.slice(match.index + match[0].length))) { findings.push('hardcoded_secret'); break; }
  return findings;
}

/** Known key shapes (a subset of Hermes' _PREFIX_PATTERNS: the providers and hosts Trace's people use most). */
const KEY_PREFIXES = [
  String.raw`sk-[A-Za-z0-9_-](?:\.?[A-Za-z0-9_-]){9,}`, String.raw`ghp_[A-Za-z0-9]{10,}`, String.raw`github_pat_[A-Za-z0-9_]{10,}`, String.raw`gh[ousr]_[A-Za-z0-9]{10,}`,
  String.raw`xapp-\d+-[A-Za-z0-9-]{10,}`, String.raw`xox[baprs]-[A-Za-z0-9-]{10,}`, String.raw`AIza[A-Za-z0-9_-]{30,}`, String.raw`GOCSPX-[A-Za-z0-9_-]{8,}`, String.raw`ya29\.[A-Za-z0-9_.-]{20,}`,
  String.raw`AKIA[A-Z0-9]{16}`, String.raw`[sr]k_(?:live|test)_[A-Za-z0-9]{10,}`, String.raw`hf_[A-Za-z0-9]{10,}`, String.raw`npm_[A-Za-z0-9]{10,}`, String.raw`pypi-[A-Za-z0-9_-]{10,}`,
  String.raw`glpat-[A-Za-z0-9_-]{10,}`, String.raw`xai-[A-Za-z0-9]{30,}`, String.raw`gsk_[A-Za-z0-9]{10,}`, String.raw`pplx-[A-Za-z0-9]{10,}`, String.raw`dop_v1_[A-Za-z0-9]{10,}`,
  // A Discord bot token (docs/bots.md, section 18): the bot's id in base64 (an id's first digit makes M, N or O), a dot, a
  // timestamp part, a dot, the secret part.
  String.raw`[MNO][A-Za-z0-9_-]{22,30}\.[A-Za-z0-9_-]{5,8}\.[A-Za-z0-9_-]{25,45}`,
];
const SECRETS: [RegExp, (match: string, ...groups: string[]) => string][] = [
  // Without its last line (cut off, or still being written) it is a key to the end of the text.
  [/-----BEGIN[A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END[A-Z ]*PRIVATE KEY-----|$)/g, () => '[redacted private key]'],
  [new RegExp(`(?<![A-Za-z0-9_-])(?:${KEY_PREFIXES.join('|')})`, 'g'), () => '[redacted]'],
  // From where such a word starts only, so a long run of these characters is not tried again from every `eyJ` in it.
  [/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_=-]{4,}){1,2}/g, () => '[redacted]'],
  // A password in a link (https://user:password@host).
  [/((?:https?|wss?|ftp):\/\/[^/\s:@]+):[^/\s@]+@/g, (_all, head: string) => `${head}:[redacted]@`],
  // NAME=value where the name says it is a secret (API_KEY=…, GITHUB_TOKEN=…).
  [/\b([A-Z0-9_]{0,50}(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]{0,50})\s*=\s*(['"]?)([^\s'"]{4,})\2/g, (_all, name: string, quote: string) => `${name}=${quote}[redacted]${quote}`],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/-]{16,}=*/g, (_all, word: string) => `${word} [redacted]`],
];
/** `text` with keys, tokens and passwords replaced, and how many were. */
export function redactSecrets(text: string): { text: string; redacted: number } {
  let redacted = 0; let out = text;
  for (const [pattern, replace] of SECRETS) out = out.replace(pattern, (...args: string[]) => { redacted++; return replace(args[0], ...args.slice(1)); });
  return { text: out, redacted };
}

/**
 * For text that leaves the computer (the Trace connector), where a missed password costs more than a word too many: also
 * a password in any kind of link (postgres://user:password@host), `Authorization: Basic …`, and a value beside a secret's
 * name however it is written (`password: …`, `**Password:** …`, `"apiKey": "…"`, a table's cells): anything in quotes, else
 * what has a digit and 8 characters, 4 for a password. A password in plain words is not known as one.
 */
const OUTGOING: [RegExp, string][] = [
  [/(?<![\w+.-])([a-z][a-z0-9+.-]{1,20}:\/\/[^/\s:@]{0,200}):(?!\d{1,5}\/)[^\s@]{1,500}@/gi, '$1:[redacted]@'],
  [/(\bAuthorization["'`]?\s{0,5}[:=]\s{0,5}["'`]?Basic)\s{1,5}[A-Za-z0-9+/_-]{4,}={0,2}/gi, '$1 [redacted]'],
  [/\b(Basic)\s+(?=[A-Za-z0-9+/]{0,200}[0-9=])[A-Za-z0-9+/]{8,}={0,2}/gi, '$1 [redacted]'], [/\bwhsec_[A-Za-z0-9+/=]{10,}/g, '[redacted]'],
  [/((?:api[_-]?key|access[_-]?key|account[_-]?key|private[_-]?key|token|secret|passw(?:or)?d|passphrase|pwd|(?<![a-z])pass|credential)[\w-]{0,50}["'`*]{0,3}\s{0,5}[:=|]\s{0,5}\*{0,2}\s{0,3})(["'`])(?!\[redacted)[^"'`\n]{4,300}\2/gi, '$1$2[redacted]$2'],
  [/((?:api[_-]?key|access[_-]?key|account[_-]?key|private[_-]?key|token|secret|credential)[\w-]{0,50}["'`*]{0,3}\s{0,5}[:=|]\s{0,5}\*{0,2}\s{0,3})(?=[^\s"'`,;|]{0,200}\d)[^\s"'`,;|]{8,}/gi, '$1[redacted]'],
  [/((?:passw(?:or)?d|passphrase|pwd|(?<![a-z])pass)[\w-]{0,50}["'`*]{0,3}\s{0,5}[:=|]\s{0,5}\*{0,2}\s{0,3})(?=[^\s"'`,;|]{0,200}\d)[^\s"'`,;|]{4,}/gi, '$1[redacted]'],
];
export const redactOutgoing = (text: string) => OUTGOING.reduce((out, [pattern, clean]) => out.replace(pattern, clean), redactSecrets(text).text);

/**
 * A piece of learned text as it may be kept: redacted, or null with why when a threat pattern matched (it is then
 * dropped, and the ledger says which patterns, never the text).
 */
export function screenLearned(text: string): { text: string; redacted: number } | { blocked: string[] } {
  const threats = scanForThreats(text); if (threats.length) return { blocked: threats };
  return redactSecrets(text);
}
