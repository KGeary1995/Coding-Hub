const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { artifactNames, createStage, promote, lastBuild, verifyMetadata, releaseVersion } = require('./release-paths.cjs');
const roots = [];
afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })));
function fixture() {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-release-')); roots.push(output); const stage = createStage(output); const version = '1.2.1'; const names = artifactNames(version);
  names.slice(0, 3).forEach((name) => fs.writeFileSync(path.join(stage, name), 'test-bytes'));
  const bytes = fs.readFileSync(path.join(stage, names[0]));
  fs.writeFileSync(path.join(stage, 'latest.yml'), JSON.stringify({ version, files: [{ url: names[0], size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') }] }));
  return { output, stage, version, names };
}
test('new builds use unique staging directories and preserve prior output', () => {
  const { output, stage } = fixture(); fs.mkdirSync(path.join(output, 'win-unpacked')); fs.writeFileSync(path.join(output, 'win-unpacked', 'running-app'), 'preserve');
  assert.notEqual(createStage(output), stage); assert.equal(fs.readFileSync(path.join(output, 'win-unpacked', 'running-app'), 'utf8'), 'preserve');
});
test('promotes all verified artifacts and records the exact staging directory', () => {
  const { output, stage, version, names } = fixture(); promote(stage, output, version); assert.equal(lastBuild(output, version), stage);
  names.forEach((name) => assert.deepEqual(fs.readFileSync(path.join(output, name)), fs.readFileSync(path.join(stage, name))));
});
test('rejects changed installer bytes without replacing existing release output', () => {
  const { output, stage, version, names } = fixture(); fs.writeFileSync(path.join(output, 'latest.yml'), 'previous'); fs.writeFileSync(path.join(stage, names[0]), 'changed');
  assert.throws(() => promote(stage, output, version), /integrity/); assert.equal(fs.readFileSync(path.join(output, 'latest.yml'), 'utf8'), 'previous');
});
test('rejects stale versions, missing artifacts, and metadata path traversal', () => {
  const { output, stage, version, names } = fixture(); assert.throws(() => verifyMetadata(stage, '9.0.0'), /version/);
  fs.unlinkSync(path.join(stage, names[1])); assert.throws(() => promote(stage, output, version)); assert.equal(fs.existsSync(path.join(output, 'latest.yml')), false);
  fs.writeFileSync(path.join(stage, 'latest.yml'), JSON.stringify({ version, files: [{ url: '../outside.exe' }] })); assert.throws(() => verifyMetadata(stage, version), /current-version/);
});
test('does not follow a malicious last-build manifest or mismatched version', () => {
  const { output, stage, version } = fixture(); fs.writeFileSync(path.join(output, 'last-build.json'), JSON.stringify({ version, stage: '../outside' })); assert.throws(() => lastBuild(output, version), /invalid/);
  fs.writeFileSync(path.join(output, 'last-build.json'), JSON.stringify({ version: '9.0.0', stage: path.basename(stage) })); assert.throws(() => lastBuild(output, version), /version/);
  assert.throws(() => releaseVersion('1.0.0 --publish always')); assert.equal(lastBuild(stage, version), stage);
});

test('signed upgrade build and installation check use the same validated baseline', () => {
  const { installBaselineVersion } = require('./release-paths.cjs');
  const { load } = require('js-yaml');
  const workflow = load(fs.readFileSync(path.resolve(__dirname, '../.github/workflows/signed-release.yml'), 'utf8'));
  const job = workflow.jobs['signed-windows'];
  assert.equal(installBaselineVersion({}), '1.2.0');
  assert.equal(installBaselineVersion(job.env), '1.6.1');
  const baselineStep = job.steps.find((step) => step.name === 'Build signed upgrade baseline');
  assert.ok(baselineStep.run.includes('${{ env.CODING_HUB_BASELINE_VERSION }}'));
  // windows-install-smoke looks for the baseline under the legacy name.
  assert.equal(baselineStep.env?.TRACE_LEGACY_PRODUCT_NAME, '1');
  assert.throws(() => installBaselineVersion({ CODING_HUB_BASELINE_VERSION: '../escape' }));
});
test('every Mac build makes the update zips; only a Developer ID build marks the app as able to update itself', async () => {
  const load = (identity) => {
    const saved = process.env.MAC_SIGNING_IDENTITY; const file = require.resolve('../electron-builder.cjs');
    if (identity) process.env.MAC_SIGNING_IDENTITY = identity; else delete process.env.MAC_SIGNING_IDENTITY;
    try { delete require.cache[file]; return require(file); } finally { if (saved === undefined) delete process.env.MAC_SIGNING_IDENTITY; else process.env.MAC_SIGNING_IDENTITY = saved; delete require.cache[file]; }
  };
  const signed = load('Test Developer (TEAMID1234)'); const adhoc = load('');
  assert.deepEqual(signed.mac.target.map((item) => item.target), ['dmg', 'zip']);
  assert.deepEqual(signed.extraMetadata, { traceMacUpdates: true });
  assert.equal(signed.mac.notarize, Boolean(process.env.APPLE_KEYCHAIN_PROFILE || process.env.APPLE_API_KEY || process.env.APPLE_ID));
  assert.match(signed.mac.artifactName, /-\$\{version\}-macOS-\$\{arch\}\.\$\{ext\}$/);
  // Ad-hoc builds make the zips too, listed in latest-mac.yml, for Trace 1.21.0's update from another computer (the
  // only way on for a Mac on 1.21.0), but macOS's own updater cannot install them over a signed app: no update flag.
  assert.deepEqual(adhoc.mac.target.map((item) => item.target), ['dmg', 'zip']);
  assert.equal(adhoc.extraMetadata, undefined); assert.equal(adhoc.mac.identity, '-');
  // electron-builder's own schema check, which the build runs first: an unknown key fails every build, Windows too.
  const { validateConfiguration } = require('app-builder-lib/out/util/config/config'); const { DebugLogger } = require('builder-util');
  for (const config of [signed, adhoc]) await validateConfiguration(config, new DebugLogger(false));
});
test('packages imported directly are declared, and the electron-builder ones match its version', () => {
  const { dependencies, devDependencies } = require('../package.json');
  // src/main.tsx imports react-resizable's stylesheet and this file requires the two builder packages: undeclared, they
  // resolve only while npm hoists them. A different version would be a second copy, checking against another schema.
  assert.ok(dependencies['react-resizable'], 'react-resizable is declared');
  for (const name of ['app-builder-lib', 'builder-util']) assert.equal(devDependencies[name], devDependencies['electron-builder'], name + ' is pinned to electron-builder\'s version');
});
test('the host build leaves out tests and the fixtures only tests use', () => {
  const ts = require('typescript'); const root = path.resolve(__dirname, '..');
  const { config } = ts.readConfigFile(path.join(root, 'tsconfig.electron.json'), ts.sys.readFile);
  const files = ts.parseJsonConfigFileContent(config, ts.sys, root).fileNames.map((file) => path.relative(root, file).replace(/\\/g, '/'));
  assert.ok(files.includes('electron/main.ts'));
  // electron-builder packs all of dist-electron, so what is compiled here ships in every installer.
  assert.deepEqual(files.filter((file) => /\.test\.|\.fixture\.|\/fixtures\//.test(file)), []);
});
test('a Windows release candidate counts for a commit only when it passed on exactly the same files', () => {
  const { candidatePassed } = require('./candidate-passed.cjs'); const { execFileSync, spawnSync } = require('node:child_process');
  const tree = 'a'.repeat(40); const other = 'b'.repeat(40);
  const run = (id, conclusion, event = 'workflow_dispatch', tree_id = tree) => ({ id, conclusion, event, head_commit: { tree_id } });
  assert.equal(candidatePassed({ tree, runs: [run(3, 'success'), run(2, 'success')] }), 3); assert.equal(candidatePassed({ tree, runs: [run(1, 'success', 'schedule')] }), 1);
  // Other files (something else was merged in between), a run that did not pass or has not ended, a pull request's run
  // (made on its merge with main), and one GitHub gives no commit for.
  const none = [run(1, 'success', 'workflow_dispatch', other), run(2, 'failure'), run(3, 'cancelled'), run(4, null), run(5, 'skipped'), run(6, 'success', 'pull_request'), { ...run(7, 'success'), head_commit: null }];
  assert.equal(candidatePassed({ tree, runs: none }), null); assert.equal(candidatePassed({ tree, runs: [] }), null);
  assert.throws(() => candidatePassed({ tree: '', runs: [run(1, 'success')] })); assert.throws(() => candidatePassed({ tree, runs: undefined }));
  const file = path.join(__dirname, 'candidate-passed.cjs'); const cli = (runs) => execFileSync(process.execPath, [file, tree], { input: JSON.stringify({ workflow_runs: runs }), encoding: 'utf8' });
  assert.equal(cli([...none, run(9, 'success')]), '9\n'); assert.equal(cli(none), '');
  // GitHub's error in place of a list says nothing passed.
  const failed = spawnSync(process.execPath, [file, tree], { input: '{"message":"Not Found"}', encoding: 'utf8' }); assert.notEqual(failed.status, 0); assert.equal(failed.stdout, '');
});
const flow = (name) => require('js-yaml').load(fs.readFileSync(path.resolve(__dirname, '../.github/workflows', name), 'utf8'));
const asksCandidate = /gh api "repos\/\$GITHUB_REPOSITORY\/actions\/workflows\/windows-release\.yml\/runs\?per_page=100" \| node scripts\/candidate-passed\.cjs/;
test('publish refuses files the Windows release candidate has not passed on', () => {
  const publish = flow('release.yml').jobs.publish;
  assert.equal(publish.permissions?.actions, 'read'); assert.equal(publish.permissions?.contents, 'read');
  const checkout = publish.steps.findIndex((step) => /actions\/checkout@/.test(step.uses ?? '')); const gate = publish.steps.findIndex((step) => asksCandidate.test(step.run ?? ''));
  const release = publish.steps.findIndex((step) => /gh release create/.test(step.run ?? ''));
  assert.ok(checkout >= 0 && checkout < gate && gate < release, 'the candidate check runs on the checked-out commit, before anything is published');
  assert.equal(publish.steps[gate].env.GH_TOKEN, '${{ github.token }}');
  // The step itself, run as the workflow runs it, with a stand-in gh that answers as GitHub does.
  const { execFileSync, spawnSync } = require('node:child_process'); const root = path.resolve(__dirname, '..'); const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-gh-')); roots.push(bin);
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root, encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nprintf %s "$ANSWER"\nexit "$CODE"\n', { mode: 0o755 });
  const step = (answer, code = '0') => spawnSync('bash', ['-e', '-c', publish.steps[gate].run], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'c'.repeat(40), ANSWER: answer, CODE: code } });
  const runs = (tree_id, conclusion = 'success') => JSON.stringify({ workflow_runs: [{ id: 7, event: 'workflow_dispatch', conclusion, head_commit: { tree_id } }] });
  if (process.platform !== 'win32') { // A script named gh is not found on Windows; the step runs on Linux.
    assert.equal(step(runs(tree)).status, 0); assert.equal(step(runs('b'.repeat(40))).status, 1); assert.equal(step(runs(tree, 'failure')).status, 1); assert.equal(step('{"message":"Server Error"}', '1').status, 1); assert.equal(step('').status, 1);
  }
});
test('every job that asks which candidate passed sets up its own Node first', () => {
  // The Node of GitHub's own machine crashed on that read, which looked like "nothing passed" (1.100.0 was not published).
  let jobs = 0;
  for (const name of ['auto-release.yml', 'release.yml', 'windows-release.yml']) for (const job of Object.values(flow(name).jobs)) {
    const steps = job.steps ?? []; const ask = steps.findIndex((step) => asksCandidate.test(step.run ?? '')); if (ask < 0) continue;
    const node = steps.findIndex((step) => /actions\/setup-node@/.test(step.uses ?? '')); jobs++;
    assert.ok(node >= 0 && node < ask && steps[node].with['node-version'] === '22.21.0', `${name}: Node is set up before the candidate check`);
  }
  assert.equal(jobs, 3);
});
test('auto-release and the nightly run repeat no Windows check that already passed on the same files', () => {
  const script = flow('auto-release.yml').jobs.release.steps.map((step) => step.run ?? '').join('\n');
  const asked = script.indexOf('already=$(passed)'); const start = script.indexOf('gh workflow run windows-release.yml --ref main'); const checked = script.lastIndexOf('if [ -z "$(passed)" ]; then echo "::error::');
  assert.match(script, asksCandidate); assert.ok(script.includes('tree=$(git rev-parse "$SHA^{tree}")'));
  assert.ok(asked >= 0 && asked < start && start < checked && checked < script.indexOf('gh workflow run release.yml'), 'asked before the candidate is started, and again before Release is');
  const { changed } = flow('windows-release.yml').jobs; assert.ok(changed.steps.some((step) => asksCandidate.test(step.run ?? ''))); assert.equal(changed.permissions.contents, 'read');
});
test('a push to main starts the release steps by itself, and the owner’s pull requests are not checked twice', () => {
  const release = flow('auto-release.yml'); assert.deepEqual(release.on, { push: { branches: ['main'] } }); assert.equal(release.jobs.release.if, undefined);
  assert.equal(release.jobs.release.steps.find((step) => step.env?.SHA).env.SHA, '${{ github.sha }}');
  const ci = flow('ci.yml'); assert.deepEqual(Object.keys(ci.on), ['pull_request', 'workflow_dispatch']); assert.match(ci.jobs.linux.if, /user\.login != github\.repository_owner/);
});
test('npm run check covers what CI checks on Linux', () => {
  const { smokes, stages } = require('./check.cjs'); const ci = flow('ci.yml').jobs.linux.steps.map((step) => step.run ?? '').join('\n');
  assert.deepEqual(smokes, /for test in (.+); do/.exec(ci)[1].split(' ')); const ran = stages.flatMap((stage) => stage.steps.map(([, , args]) => args.join(' '))).join('\n');
  for (const [, file] of ci.matchAll(/^\s*node (scripts\/\S+\.cjs)$/gm)) assert.ok(ran.includes(file), `${file} is missing from npm run check`);
  for (const [, name] of ci.matchAll(/npm (?:run )?(test:release|build|typecheck|test:trace)$/gm)) assert.ok(ran.includes(name), `${name} is missing from npm run check`);
});
test('the Windows release candidate runs every check, each on one of its machines', () => {
  const { windows } = flow('windows-release.yml').jobs; const parts = windows.strategy.matrix.part; assert.equal(windows.strategy['fail-fast'], false);
  const ran = new Map();
  for (const step of windows.steps) {
    // A part misspelled in a condition would leave its check out without a word.
    const named = [...(step.if ?? '').matchAll(/matrix\.part == '([^']*)'/g)].map((match) => match[1]); for (const part of named) assert.ok(parts.includes(part), `no machine is called ${part}`);
    if (step.run) { assert.ok(!step.if || step.if === `matrix.part == '${named[0]}'`, `${step.run}: ${step.if}`); ran.set(step.run, [...(ran.get(step.run) ?? []), named[0] ?? 'all']); }
  }
  const smokes = ['desktop', 'design', 'profiles', 'workbench', 'enterprise', 'productivity', 'models-stability', 'table-seats', 'paste', 'remote', 'linked-bots', 'connector', 'cloud', 'screen', 'screen-service', 'phone-screen', 'phone-mac-screen', 'message-bots', 'runner', 'runner-desktop', 'close-window'];
  const once = [...smokes.map((name) => name === 'desktop' ? 'node scripts/watched-smoke.cjs desktop' : `node scripts/${name}-smoke.cjs`), 'npm run test:release', 'python skills/watch-and-listen/tests/test_watch.py', 'npm run dist:win', 'npx vitest run electron/services/remote/trace-input.test.ts', 'node scripts/build-windows.cjs --output release/baseline --version 1.2.0', 'npm run test:install'];
  // The unit tests in as many parts as are run: every part of them has a machine.
  const shards = [...ran.keys()].filter((run) => run.includes('--shard=')).sort(); assert.deepEqual(shards, shards.map((_, index) => `npx vitest run --shard=${index + 1}/${shards.length}`)); assert.ok(shards.length);
  for (const run of [...once, ...shards]) assert.equal(ran.get(run)?.length === 1 && ran.get(run)[0] !== 'all', true, `${run} runs on ${ran.get(run) ?? 'no machine'}`);
  assert.deepEqual([...ran.keys()].filter((run) => !once.includes(run) && !shards.includes(run) && !run.includes('choco install ffmpeg')), ['npm ci', 'node scripts/build-jobs-helper.cjs', 'npm run build']);
  // The unit tests stop programs as an installed Trace does, with its own process list, here and in Release; never without a word when it could not be built.
  for (const [{ steps }, tests] of [[windows, '--shard='], [flow('release.yml').jobs.windows, 'npm test']]) { const helper = steps.findIndex((step) => step.run === 'node scripts/build-jobs-helper.cjs'); assert.ok(helper > 0 && helper < steps.findIndex((step) => step.run?.includes(tests))); assert.equal(steps[helper].env?.TRACE_REQUIRE_JOBS_HELPER, '1'); assert.equal(steps[helper].if, undefined); }
  // The installer's checks are in their order on one machine: the install test needs both packages.
  const order = [...ran.keys()]; const at = once.slice(-4).map((run) => order.indexOf(run)); assert.deepEqual(at, [...at].sort((a, b) => a - b)); assert.deepEqual(new Set(once.slice(-4).map((run) => ran.get(run)[0])).size, 1);
});
test('a watched smoke says its last whole action and the memory left, in the words GitHub takes', () => {
  const { lastLine, progress, LIMIT } = require('./watched-smoke.cjs'); const fs = require('node:fs'); const folder = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'watched-')); const file = require('node:path').join(folder, 'a.log');
  try {
    assert.equal(lastLine(file), ''); fs.writeFileSync(file, 'one\n\ntwo\nhalf a li'); assert.equal(lastLine(file), 'two'); fs.writeFileSync(file, 'x'.repeat(9000) + '\nlast\n'); assert.equal(lastLine(file), 'last');
    assert.equal(progress({ seconds: 40, freeMb: 512, action: '2026-12-27T21:00:00.000Z pw:api => page.click started' }), '40 s, 512 MB free: => page.click started'); assert.equal(progress({ seconds: 0, freeMb: 1, action: '' }), '0 s, 1 MB free: starting');
    assert.equal(progress({ seconds: 1, freeMb: 1, action: 'y'.repeat(500) }).length, LIMIT);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
test('auto-release skips publishing only for a published version, and waits for a Release run still going on the commit', () => {
  const { releaseStep } = require('./release-guard.cjs'); const { execFileSync } = require('node:child_process');
  const sha = 'a'.repeat(40); const other = 'b'.repeat(40);
  const run = (databaseId, status, conclusion, event = 'workflow_dispatch', headSha = sha) => ({ databaseId, headSha, event, status, conclusion });
  // Finished runs on the commit that published nothing: a build-only (publish off) run that passed, a failed one, a cancelled one.
  const finished = [run(1, 'completed', 'success'), run(2, 'completed', 'failure'), run(3, 'completed', 'cancelled'), run(4, 'completed', 'failure', 'push')];
  assert.deepEqual(releaseStep({ sha, published: false, runs: [] }), { action: 'start', runs: [] });
  for (const each of finished) assert.deepEqual(releaseStep({ sha, published: false, runs: [each] }), { action: 'start', runs: [] }, JSON.stringify(each));
  assert.deepEqual(releaseStep({ sha, published: false, runs: finished }), { action: 'start', runs: [] });
  // Runs still going on the commit, manual or a tag's, queued or running, may publish: waited for. Another commit's are not.
  assert.deepEqual(releaseStep({ sha, published: false, runs: [...finished, run(5, 'in_progress', ''), run(6, 'queued', '', 'push'), run(7, 'in_progress', '', 'workflow_dispatch', other)] }), { action: 'wait', runs: [5, 6] });
  // The version on the downloads page is the only reason to do nothing.
  assert.deepEqual(releaseStep({ sha, published: true, runs: [run(5, 'in_progress', '')] }), { action: 'done', runs: [] });
  assert.throws(() => releaseStep({ sha, published: false, runs: null }));
  const cli = (published, runs) => execFileSync(process.execPath, [path.join(__dirname, 'release-guard.cjs'), sha, published], { input: JSON.stringify(runs), encoding: 'utf8' });
  assert.equal(cli('0', finished), 'start\n'); assert.equal(cli('0', [run(5, 'in_progress', ''), run(6, 'waiting', '')]), 'wait 5 6\n'); assert.equal(cli('1', finished), 'done\n');
  // The workflow asks the guard (with each run's status) right before it starts Release, and no longer counts any run on the commit.
  const { load } = require('js-yaml');
  const script = load(fs.readFileSync(path.resolve(__dirname, '../.github/workflows/auto-release.yml'), 'utf8')).jobs.release.steps.map((step) => step.run ?? '').join('\n');
  const guard = script.indexOf('node scripts/release-guard.cjs "$SHA" "$published"'); const start = script.indexOf('gh workflow run release.yml --ref main -f publish=true');
  assert.ok(guard >= 0 && guard < start, 'the guard runs before Release is started'); assert.match(script, /--json databaseId,headSha,event,status,conclusion/);
  assert.doesNotMatch(script, /runs release\.yml '' ' \| length'/);
  // The wait is bounded and says to finish by hand, and the job's limit leaves room for it: the candidate twice (its
  // jobs' limits, 5 + 30 each) with an hour's wait for Windows machines, then 120 minutes for a Release run (its jobs' limits: 90 + 15), under GitHub's 360.
  assert.match(script, /deadline=\$\(\( \$\(date \+%s\) \+ 120 \* 60 \)\)/); assert.match(script, /timeout "\$left" gh run watch "\$run"/);
  assert.match(script, /::error::Release run \$run on \$SHA did not finish within 120 minutes[^\n]*finish by hand \(AGENTS\.md, Releasing; docs\/windows-releases\.md\)[^\n]*exit 1/);
  // main can move on while that wait lasts: it is asked again after the wait, and Release gets the commit, which its
  // first job checks before anything is built (a run started on main builds main's newest commit).
  const asked = script.lastIndexOf('head=$(newest)'); assert.ok(asked > guard && asked < start, 'main is asked again between the wait and the start');
  assert.match(script.slice(asked, start), /if \[ "\$head" != "\$SHA" \]; then echo "[^"\n]*nothing is published for \$SHA\."; exit 0; fi/);
  assert.ok(script.includes('gh workflow run release.yml --ref main -f publish=true -f commit="$SHA"'));
  const releaseFlow = load(fs.readFileSync(path.resolve(__dirname, '../.github/workflows/release.yml'), 'utf8'));
  assert.equal(releaseFlow.on.workflow_dispatch.inputs.commit.default, '');
  const check = releaseFlow.jobs.commit.steps[0]; assert.equal(check.env.COMMIT, '${{ inputs.commit }}');
  assert.match(check.run, /if \[ -n "\$COMMIT" \] && \[ "\$COMMIT" != "\$GITHUB_SHA" \]; then echo "::error::[^\n]*exit 1; fi/);
  assert.equal(releaseFlow.jobs.windows.needs, 'commit'); assert.equal(releaseFlow.jobs.mac.needs, 'commit'); assert.deepEqual(releaseFlow.jobs.publish.needs, ['windows', 'mac']);
  // The check itself, run as the workflow runs it: another commit stops the run; the same one, or none given (a tag, a run by hand), does not.
  const bash = (COMMIT, GITHUB_SHA) => { try { execFileSync('bash', ['-c', check.run], { env: { ...process.env, COMMIT, GITHUB_SHA }, stdio: 'pipe' }); return 0; } catch (error) { return error.status; } };
  assert.equal(bash(other, sha), 1); assert.equal(bash(sha, sha), 0); assert.equal(bash('', sha), 0);
  const limit = load(fs.readFileSync(path.resolve(__dirname, '../.github/workflows/auto-release.yml'), 'utf8')).jobs.release['timeout-minutes'];
  assert.ok(limit >= 2 * (5 + 30) + 60 + 120 + 10 && limit <= 360, `auto-release's timeout-minutes is ${limit}`);
});
test('every workflow job has a time limit and every action is pinned to a commit', () => {
  const { load } = require('js-yaml'); const folder = path.resolve(__dirname, '../.github/workflows');
  for (const name of fs.readdirSync(folder).filter((file) => file.endsWith('.yml'))) {
    for (const [id, job] of Object.entries(load(fs.readFileSync(path.join(folder, name), 'utf8')).jobs)) {
      assert.ok(Number.isInteger(job['timeout-minutes']), `${name} ${id} has no timeout-minutes`);
      for (const step of job.steps ?? []) if (step.uses) assert.match(step.uses, /@[0-9a-f]{40}$/, `${name} ${id}: ${step.uses} is not pinned to a commit`);
    }
  }
});
test('dist:mac empties only a folder under release/, a new or empty one, or an earlier build', () => {
  const { macOutput } = require('./build-mac.cjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-mac-output-')); roots.push(base); fs.writeFileSync(path.join(base, 'package.json'), '{}');
  assert.equal(macOutput(undefined, base), path.join(base, 'release', 'mac'));
  assert.equal(macOutput('release/mac-test', base), path.join(base, 'release', 'mac-test'));
  // The working tree, its parent, and release/ itself (which holds the Windows builds) are never emptied.
  for (const value of ['.', '..', base, path.dirname(base), 'release']) { fs.mkdirSync(path.join(base, 'release', 'win'), { recursive: true }); assert.throws(() => macOutput(value, base), /outside release\//); }
  const other = path.join(base, 'elsewhere'); assert.equal(macOutput(other, base), other);
  fs.mkdirSync(other); assert.equal(macOutput(other, base), other);
  fs.writeFileSync(path.join(other, 'notes.txt'), 'keep'); assert.throws(() => macOutput(other, base), /not an earlier Mac build/);
  fs.writeFileSync(path.join(other, 'builder-effective-config.yaml'), 'directories: {}'); assert.equal(macOutput(other, base), other);
});
test('a Mac build is refused unless latest-mac.yml lists both update zips and both disk images with their checksums', () => {
  const { checkMacFeed } = require('./build-mac.cjs');
  const sum = (letter) => letter.repeat(86) + '==';
  const entry = (name, letter) => `  - url: ${name}\n    sha512: ${sum(letter)}\n    size: 1\n`;
  const full = 'version: 1.21.1\nfiles:\n' + entry('Trace-1.21.1-macOS-x64.zip', 'A') + entry('Trace-1.21.1-macOS-arm64.zip', 'B') + entry('Trace-1.21.1-macOS-x64.dmg', 'C') + entry('Trace-1.21.1-macOS-arm64.dmg', 'D') + `path: Trace-1.21.1-macOS-x64.zip\nsha512: ${sum('A')}\n`;
  assert.doesNotThrow(() => checkMacFeed(full, '1.21.1', 'Trace'));
  // As 1.21.0 published it: disk images only, which a Mac on 1.21.0 cannot update from.
  const dmgOnly = 'version: 1.21.0\nfiles:\n' + entry('Trace-1.21.0-macOS-x64.dmg', 'C') + entry('Trace-1.21.0-macOS-arm64.dmg', 'D');
  assert.throws(() => checkMacFeed(dmgOnly, '1.21.0', 'Trace'), /Trace-1\.21\.0-macOS-arm64\.zip/);
  assert.throws(() => checkMacFeed(full, '1.21.2', 'Trace'), /another version/);
  // A zip listed without its checksum is refused too.
  assert.throws(() => checkMacFeed(full.replace(`sha512: ${sum('B')}`, 'size: 2'), '1.21.1', 'Trace'), /arm64\.zip with its sha512/);
});
test('the release description fits GitHub\'s 125,000 characters: newest notes first, then a pointer and Install', () => {
  const { releaseDescription, LIMIT } = require('./release-notes.cjs');
  const version = (n) => `1.${n}.0 does thing ${n}:\n\n- ${'detail '.repeat(800)}\n`;
  const text = `## What's new\n\n${Array.from({ length: 40 }, (_, i) => version(40 - i)).join('\n')}\n## Install\n\n- **Windows:** run the installer.\n`;
  const out = releaseDescription(text, 30_000);
  assert.ok(out.length <= 30_000); assert.ok(out.startsWith('## What\'s new\n\n1.40.0 does thing 40:')); assert.match(out, /Notes for earlier versions[^\n]*\n\n## Install\n\n- \*\*Windows:\*\* run the installer\.\n$/);
  assert.equal(out.includes('1.1.0 does'), false); assert.equal(releaseDescription('## What\'s new\n\n1.2.0 small.\n'), '## What\'s new\n\n1.2.0 small.\n');
  assert.ok(releaseDescription(fs.readFileSync(path.resolve(__dirname, '../docs/RELEASE_NOTES.md'), 'utf8')).length <= LIMIT);
});

test('the app calls itself Trace at run time (the Mac menu bar), not package.json\'s ai-coding-hub', () => {
  const { CURRENT } = require('./product.cjs');
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.ts'), 'utf8');
  assert.ok(main.split(/\r?\n/).includes(`app.setName('${CURRENT.name}');`), 'electron/main.ts names the app for the Mac menu bar');
});
