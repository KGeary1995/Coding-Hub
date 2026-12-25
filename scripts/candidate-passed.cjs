const fs = require('node:fs');

/**
 * The Windows release candidate run that already passed on these exact contents, or null. A squash merge is a new commit
 * even when it holds just what its branch held, so the contents are compared (Git's tree id: every file, the workflow
 * and its checks too), not the commit; anything else merged in between makes another tree. Only runs by hand or nightly
 * count: a pull request's run is made on its merge with main, which its head commit does not name.
 * `runs`: GitHub's `workflow_runs` for windows-release.yml, newest first.
 */
function candidatePassed({ tree, runs }) {
  if (!/^[0-9a-f]{40}$/.test(tree ?? '')) throw new Error('Not a tree id.');
  if (!Array.isArray(runs)) throw new Error('Not a run list.');
  return runs.find((run) => run.conclusion === 'success' && ['workflow_dispatch', 'schedule'].includes(run.event) && run.head_commit?.tree_id === tree)?.id ?? null;
}

module.exports = { candidatePassed };
// node scripts/candidate-passed.cjs <tree> < runs.json: prints the run's id, or nothing.
if (require.main === module) { const id = candidatePassed({ tree: process.argv[2], runs: JSON.parse(fs.readFileSync(0, 'utf8')).workflow_runs }); if (id) process.stdout.write(`${id}\n`); }
