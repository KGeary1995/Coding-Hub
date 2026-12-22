const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');

/** The PR body is untrusted text. Read it from the event, never interpolate it in a shell or log it. */
function covered(files, body) {
  if (files.some(file => /^(?:README\.md|AGENTS\.md|CLAUDE\.md|CONTRIBUTING\.md|docs\/.+\.(?:md|mdx|rst|txt))$/i.test(file))) return true;
  const visible = (body ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/^\s*```[\s\S]*?```/gm, '');
  return visible.split(/\r?\n/).some(line => {
    const reason = /^Documentation:[ \t]+(.+)$/i.exec(line.trim())?.[1].trim();
    return reason && !/^(?:n\/?a|todo|tbd)\b|^(?:none|no docs|not needed|no changes?|unchanged|up[- ]to[- ]date|already up[- ]to[- ]date|no docs needed|no documentation changes?)[.! ]*$/i.test(reason) && /\p{L}/u.test(reason);
  });
}

if (require.main === module) {
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const files = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM', 'HEAD^1', 'HEAD', '--'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\0');
  if (!covered(files, pr.body)) {
    console.error('::error::Update the relevant documentation or add a line to the PR description beginning with "Documentation:" and explain why the current docs still apply.');
    process.exitCode = 1;
  } else console.log('Documentation change or coverage explanation found.');
}
module.exports = { covered };
