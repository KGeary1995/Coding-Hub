const fs = require('node:fs');

/**
 * What auto-release.yml does before it starts Release with publish on a commit: `done` when the version is on the
 * downloads page, `wait` for Release runs still going on the commit (one may publish it), else `start`. Only the
 * published version says a release happened: GitHub's run list does not show a manual run's publish box, and a
 * build-only, failed or cancelled run publishes nothing, so a finished run on the commit is no reason to skip.
 * `runs`: `gh run list --json databaseId,headSha,status` for release.yml.
 */
function releaseStep({ sha, published, runs }) {
  if (published) return { action: 'done', runs: [] };
  if (!Array.isArray(runs)) throw new Error('Not a run list.');
  const going = runs.filter((run) => run.headSha === sha && run.status !== 'completed').map((run) => run.databaseId);
  return going.length ? { action: 'wait', runs: going } : { action: 'start', runs: [] };
}

module.exports = { releaseStep };
// node scripts/release-guard.cjs <sha> <published: 1 or 0> < runs.json: prints "done", "start" or "wait <run ids>".
if (require.main === module) { const { action, runs } = releaseStep({ sha: process.argv[2], published: process.argv[3] === '1', runs: JSON.parse(fs.readFileSync(0, 'utf8')) }); process.stdout.write(`${[action, ...runs].join(' ')}\n`); }
