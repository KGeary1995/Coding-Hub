import { describe, expect, it } from 'vitest';
import { aloneNote, allowedAlone, BUILD_RULES, channelHead, channelMessage, PRINT_RULE, READ_RULES, toolAsked } from './bot-channel';
import { BOT_TEMPLATES } from './bot-templates';

const rules = BOT_TEMPLATES.find((template) => template.id === 'pr-reviewer')!.routine!.allow; const npm = BOT_TEMPLATES.flatMap((template) => template.routine?.allow ?? []).filter((rule) => rule.startsWith('Bash(npm'));
const may = (command: unknown, tool = 'Bash', given = rules) => allowedAlone(given, tool, { command });
describe('what a bot may run on a channel’s message, where nobody is asked', () => {
  it('runs its routines’ own read-only commands, as Claude Code, Codex and an added agent ask for them', () => {
    for (const command of ['gh pr list', 'gh pr view 12 --json title,body', 'gh pr diff 12', 'gh pr view fix/login', "gh pr view 12 --json body -q '.body | length'", 'gh pr list --search "is:open login"']) for (const tool of ['Bash', 'Shell']) expect(may(command, tool), command).toBe(true);
    // Codex names its shell.
    expect(may("/bin/zsh -lc 'gh pr diff 12'", 'Shell')).toBe(true); expect(may('bash -lc "gh pr view 12 -q \'.body\'"', 'Shell')).toBe(true);
    expect(may('npm audit --json', 'Bash', npm)).toBe(true); expect(may('gh run list -w ci.yml', 'Bash', ['Bash(gh run list:*)']), 'there it names a workflow').toBe(true); expect(may('gh pr list --search "the -w flag"')).toBe(true);
    const windows = String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe" -Command 'gh pr view 12'`; expect(may(windows, 'Shell')).toBe(true); expect(may(windows.replace('view 12', 'view 12; git push'), 'Shell')).toBe(false); expect(may(`${windows}; git push`, 'Shell')).toBe(false);
  });
  it('declines everything else: another command, one that does more, and a line a shell would act on', () => {
    for (const command of ['gh pr merge 12', 'gh pr', 'gh pr viewer', 'git push', 'gh pr view 12; git push', 'gh pr view 12 && rm -rf .', 'gh pr view 12 | sh', 'gh pr view 12 > notes.txt', 'gh pr view $(git push)', 'gh pr view `git push`', 'gh pr view 12\ngit push', 'gh pr view "$(git push)"', 'gh pr view "a\\" ; git push "', "gh pr view 'a' ; git push 'b'", 'gh pr view \\; x', 'GH_TOKEN=x gh pr view 12', '', undefined, ['gh', 'pr', 'view']]) for (const tool of ['Bash', 'Shell']) expect(may(command, tool), String(command)).toBe(false);
    for (const command of ["/bin/zsh -lc 'gh pr view 12; git push'", "/bin/zsh -lc 'gh pr view 12' ; git push", '/bin/zsh -lc "gh pr view $(git push)"', "/tmp/sh -lc 'gh pr view 12'"]) expect(may(command, 'Shell'), command).toBe(false);
    expect(allowedAlone(rules, 'Bash', { command: 'gh pr view 12', run_in_background: true }), 'left running, it would outlast the turn').toBe(false);
    // A browser on the person's screen, and a wait for checks that may never end.
    for (const command of ['gh pr view 12 --web', 'gh pr view -w', 'gh pr view -cw', 'gh pr view 12 -wc', 'gh pr view -wR a/b', 'gh pr checks 12 --watch=true', "gh pr view 12 '--web'", 'gh pr checks 12 --watch']) expect(may(command), command).toBe(false);
    // npm's are exact, as in a routine: "audit fix" changes files.
    for (const command of ['npm audit fix', 'npm audit --json --fix']) expect(may(command, 'Bash', npm), command).toBe(false);
    for (const tool of ['Write', 'AskUserQuestion', 'File changes', 'MCP tool', 'Bash(gh pr view:*)']) expect(may('gh pr view 12', tool), tool).toBe(false); expect(may('gh pr view 12', 'Bash', [])).toBe(false);
  });
  it('reads only the project’s own repository on GitHub, whatever the sign-in may read', () => {
    const gh = [...rules, 'Bash(gh run list:*)', 'Bash(gh release list:*)', 'Bash(gh issue list:*)', 'Bash(gh issue view:*)', 'Bash(gh run view:*)']; const other = 'https://github.com/app/private';
    for (const command of ['gh pr diff 5 -R app/private', 'gh pr diff 5 -Rapp/private', 'gh pr diff 5 -R=app/private', 'gh pr diff 5 --repo app/private', 'gh pr diff 5 --repo=app/private', "gh pr diff 5 '--repo' app/private", "gh pr diff 5 --repo='app/private'", 'gh pr list -cR app/private', `gh pr view ${other}/pull/5`, `gh pr view '${other}/pull/5'`, 'gh pr view https:/app/private/pull/5', `gh pr checks ${other}/pull/5`, `gh issue view ${other}/issues/5`, 'gh issue list --search "repo:app/private"', "gh issue list --search='login repo:app/private'", 'gh issue list -Srepo:app/private', 'gh pr list --search "ORG:app"', 'gh pr list --search "is:open user:app"', 'gh run list -R app/private', 'gh run view 5 --repo app/private', 'gh release list -R app/private'])
      for (const given of [gh, [...gh, ...BUILD_RULES]]) for (const asked of [command, ...(command.includes("'") ? [] : [`/bin/zsh -lc '${command}'`])]) expect(may(asked, 'Shell', given), asked).toBe(false);
    // A search that ends gh's own brackets early, or widens past them (checked with gh 2.102.0 on public repositories).
    for (const command of ["gh issue list --search 'zz) OR (kubernetes'", 'gh issue list --search "zz) OR (kubernetes"', "gh pr list -S 'zz) OR (kubernetes'", "gh issue list --search='zz) OR (kubernetes'", 'gh issue list --search "login OR crash"', 'gh issue list --search "login or crash"', "gh issue list --search 'login \"'", "gh issue list --search --jq='zz) OR (kubernetes'", "gh pr list --author 'zz) OR (kubernetes'", "gh issue list --label 'zz) OR (kubernetes'", "gh issue list -q --search='zz) OR (kubernetes'"]) expect(may(command, 'Bash', gh), command).toBe(false);
    for (const command of ["gh issue list --json title -q '[.[] | select(.title | test(\"a or b\"))]'", "gh pr list --json number --jq 'map(.number)'", 'gh issue list --label "good first issue" --search "caf\u00e9 order is:open"']) expect(may(command, 'Bash', gh), command).toBe(true);
    for (const command of ['gh issue list --state all --search "login is:open"', 'gh run view 5 --log-failed', 'gh run list --status failure --limit 1', 'gh release list', 'gh pr list --state open --search "sort:updated-desc" --limit 1', 'gh pr list --author app']) expect(may(command, 'Bash', gh), command).toBe(true);
    expect(aloneNote(rules)).toContain('this project’s own repository'); expect(aloneNote(BUILD_RULES, true)).not.toContain('own repository');
  });
  it('reads a repository it is given too, named in the plain forms only, and still no other', () => {
    const gh = [...rules, 'Bash(gh issue list:*)']; const named = (command: string, repos = ['App/web', 'app/api']) => allowedAlone(gh, 'Bash', { command }, '', repos);
    for (const command of ['gh pr diff 12 -R app/web', 'gh pr diff -R app/web 12', 'gh pr view 12 --repo app/API --json title', 'gh pr view 12 --repo=app/web', "gh pr view 12 -R 'app/web'", 'gh issue list -R app/web --state all --search "login is:open"', 'gh pr view 12']) expect(named(command), command).toBe(true);
    // Its name is no filter and no search, whatever words it holds; the rest of the line still is.
    for (const command of ['gh pr view 12 -R app/env-tools --json title -q .title', 'gh pr list -R app/this-or-that --search login', 'gh pr list --repo=app/this-or-that', 'gh pr view 12 --repo=app/env-tools --json title --jq .title']) expect(named(command, ['app/env-tools', 'app/this-or-that']), command).toBe(true);
    for (const command of ['gh pr view 12 -R app/env-tools --json title -q env', 'gh pr list -R app/this-or-that --search "a or b"', 'gh issue list -R app/env-tools --json title -q app/env-tools']) expect(named(command, ['app/env-tools', 'app/this-or-that']), command).toBe(false);
    for (const command of ['gh pr diff 12 -R app/private', 'gh pr diff 12 -R app/web -R app/private', 'gh pr diff 12 --repo app/private --repo=app/web', 'gh pr diff 12 -Rapp/web', 'gh pr diff 12 -R=app/web', 'gh pr view -cR app/web', 'gh pr diff 12 -R', 'gh pr diff 12 -R app/web/x', 'gh pr diff 12 -R other.example/app/web', 'gh pr view https://github.com/app/web/pull/5', 'gh pr view 12 -R app/web --web', 'gh pr view 12 -R app/web --json number -q env', "gh issue list -R app/web --search 'zz) OR (x'", 'gh issue list --search "repo:app/web"', 'gh issue list -q -R app/web "zz) OR (x"', 'gh pr merge 12 -R app/web', 'gh -R app/web pr diff 12']) expect(named(command), command).toBe(false);
    expect(named('gh pr diff 12 -R app/web', [])).toBe(false); expect(may('gh pr diff 12 -R app/web')).toBe(false);
  });
  it('lets no filter of gh’s read the computer’s environment, which can hold keys', () => {
    for (const command of ['gh pr view 12 --json number -q env', 'gh pr view 12 --json number -q env.HOME', 'gh pr view 12 --json number -qenv', 'gh pr view 12 --json number -cqenv', 'gh pr view 12 --json number --jq env', 'gh pr view 12 --json number --jq=env', "gh pr view 12 --json number -q '$ENV.PATH'", "gh pr view 12 --json number -q '.number, env'", "gh pr list --json number --jq='[.[] | $ENV]'", "gh pr list --json number -q '.[]|env|keys'"]) for (const asked of [command, ...(command.includes("'") ? [] : [`/bin/zsh -lc '${command}'`])]) expect(may(asked, 'Shell'), asked).toBe(false);
    for (const command of ["gh pr view 12 --json body -q '.body | length'", 'gh pr list --search "env variables"', "gh pr list --json number,title -q '.[] | [.number, .title] | @tsv'"]) expect(may(command), command).toBe(true);
  });
  it('keeps both limits for a bot that reviews and builds', () => {
    const both = [...rules, ...BUILD_RULES]; for (const command of ['gh pr view 12', 'npm test', 'git add src/a.ts']) expect(may(command, 'Bash', both), command).toBe(true); for (const command of ['git add ../main/a.ts', 'git commit -m x -n', 'gh pr view 12 --web', 'gh pr merge 12']) expect(may(command, 'Bash', both), command).toBe(false);
  });
  it('runs the memory tools it is given by their whole name only', () => {
    const memory = ['mcp__coding-hub-memory__read_memory']; expect(allowedAlone(memory, memory[0], {})).toBe(true); expect(allowedAlone(memory, 'mcp__other__read_memory', {})).toBe(false); expect(allowedAlone(memory, 'mcp__coding-hub-memory__write_handoff', {})).toBe(false);
  });
  it('runs the checks and commits where the person let it build, and nothing that leaves its copy', () => {
    for (const command of ['npm test', 'npm test -- src/a.test.ts', 'npx vitest run src/a.test.ts', 'npm run typecheck', 'git switch -c fix/login origin/main', 'git add -A', "git commit -m 'Fix the login; it waited & failed'", 'git commit -m "Fix it" -m "More words"', 'git commit -am "See ../README and /tmp"', 'git commit -m "Support the -w flag"', 'git commit --amend --no-edit', 'npm test -w pkg', 'go test ./...', 'git add src/a-b/c.ts']) { expect(may(command, 'Bash', BUILD_RULES), command).toBe(true); expect(may(command), command).toBe(false); }
    expect(may("/bin/zsh -lc 'git commit -m \"Fix it\"'", 'Shell', BUILD_RULES)).toBe(true);
    for (const command of ['git push', 'git push origin main', 'git fetch origin', 'git merge main', 'git reset --hard', 'git -C /elsewhere commit -m x', 'git switch main', 'git config core.hooksPath x', 'git add -A && git push', 'git commit -m "$(git push)"', 'gh pr create', 'gh pr merge 1', 'npm publish', 'npm install x', 'rm -rf .', 'git commit', 'git commit -a', 'npx jest --watchAll',
      "go test -exec 'git push' ./...", "go test -exec='git push' ./...", "go build -toolexec 'git push' ./...", 'go vet -vettool=x ./...', "npm test --script-shell 'git push'", 'npm test -script-shell=./x', 'npm test ---script-shell=./x', 'yarn test --script-shell ./x', "go build -asmflags '-x' ./...", "go build -gccgoflags='-x' ./...", 'npm test --script=./x', 'npm test --scr ./x', 'pnpm test --script-shell=./x', "go build -gcflags '-x' ./...", "go build -ldflags '-extld=prog' ./...", "cargo test --config 'target.x.runner=[\"git\",\"push\"]'", "cargo build --config='build.rustc=\"x\"'", "dotnet build '-p:PreBuildEvent=git push'", "dotnet build --property:PreBuildEvent=x", 'npm run build --prefix ../main', 'npm run build --prefix=/main', "npm test --prefix '../main'", 'npx tsc --noEmit false --outDir ../main/src', 'go build -o ../main/x', 'go build -o/main/x', 'go build -o../main/x', 'cargo build --manifest-path /main/Cargo.toml', 'npm test -- ~/other', 'npm test -- C:/main', 'git add ..', 'npx vitest run src/../../main']) expect(may(command, 'Bash', BUILD_RULES), command).toBe(false);
    for (const tool of ['Write', 'Edit', 'File changes']) expect(may('', tool, BUILD_RULES), tool).toBe(false);
    expect(aloneNote(BUILD_RULES, true)).toContain('only in your own folder'); expect(aloneNote(BUILD_RULES, true)).toContain('Never push'); expect(aloneNote(BUILD_RULES, true)).not.toContain('describe it exactly'); expect(aloneNote(rules)).toContain('describe it exactly'); expect(aloneNote(rules)).not.toContain('change files');
  });
  it('reads each word as the shell would, and nothing it cannot be sure of', () => {
    const build = (command: string, folder?: string) => allowedAlone(BUILD_RULES, 'Shell', { command }, folder); const quote = (word: string) => `git commit -m ${word}`;
    // PowerShell ends a quoted piece at a curly quote, so what follows one would run.
    const windows = (inner: string, exe = String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`) => `"${exe}" -Command '${inner}'`;
    expect(build(windows('git commit -m "Fix it"'))).toBe(true); expect(build(windows('npm test', String.raw`C:\Program Files\PowerShell\7\pwsh.exe`))).toBe(true);
    for (const mark of ['\u2018', '\u2019', '\u201a', '\u201b', '\u201c', '\u201d', '\u201e']) { expect(build(windows(`git commit -m "a${mark}; git push ${mark}"`)), mark).toBe(false); expect(build(quote(`"a${mark}; git push ${mark}"`), 'C:\\work\\app'), mark).toBe(false); }
    expect(build(windows('git commit -m "Caf\u00e9"'))).toBe(false); expect(build(quote('"Caf\u00e9"'))).toBe(true);
    // A word quoted in pieces is not what it looks like.
    for (const command of ["gh pr view 12 --we'b'", "gh pr view 12 '--we'b", 'gh pr view 12 -"w"', "gh pr view ''--web", 'gh pr view 12 #x', "'gh' pr view 12", "'gh pr view' 12", 'gh pr view 12 -wRa/b', 'gh pr view "12']) expect(may(command), command).toBe(false);
    expect(allowedAlone(['Bash(gh run view:*)'], 'Bash', { command: 'gh run view 1 -w' }), 'only `gh run list` names a workflow with it').toBe(false); expect(allowedAlone(['Bash(gh run view:*)'], 'Bash', { command: 'gh run view 1 --web' })).toBe(false);
    for (const command of ["npm test --pre'fix' /main", "npm test -- '--outDir=/main'", 'npm test -- "--outDir" "/main"', 'npx tsc --noEmit @/main/args', "npm test -- '..\\main'", "npm test -- '\\\\server\\main'"]) expect(build(command), command).toBe(false);
    // Words of a test's name or a message are no path; a message may have several lines.
    for (const command of ['npx vitest run -t "GET /users"', 'git commit -m "Fix it\n\nIt read ../main and /tmp."', "git commit --message='See /tmp'", 'git commit -m"See /tmp"', 'npx jest --watchAll=false', "/bin/zsh -lc 'npm test'", '/bin/zsh -lc pytest']) expect(build(command), command).toBe(command !== '/bin/zsh -lc pytest' || BUILD_RULES.includes('Bash(pytest:*)'));
    expect(build('git commit -m "Fix it"\ngit push')).toBe(false); expect(build("/bin/zsh -lc 'git add -A\ngit push'")).toBe(false);
  });
  it('takes the bot’s own folder by its full path, and no other', () => {
    const build = (command: string, folder: string) => allowedAlone(BUILD_RULES, 'Bash', { command }, folder);
    for (const command of ['git add /work/app/src/a.ts', 'npm test --prefix /work/app', 'npm test --prefix=/work/app/web', "npm test -- '/work/app/src'"]) expect(build(command, '/work/app/'), command).toBe(true);
    for (const command of ['git add /work/app-main/a.ts', 'git add /work', 'npm test --prefix=/work/app/../main', 'npm test -- /else/work/app/a']) expect(build(command, '/work/app'), command).toBe(false);
    expect(build("git add 'c:\\work\\app\\a.ts'", 'C:\\Work\\App')).toBe(true); expect(build('git add C:/Work/Main/a.ts', 'C:\\Work\\App')).toBe(false); expect(build('git add /etc/a', '/')).toBe(false); expect(build('git add /etc/a', '')).toBe(false);
  });
  it('prints lines of files in the bot’s own folder with sed, and lets it do nothing else', () => {
    const sed = (command: string, folder = '/work/app', given: readonly string[] = [PRINT_RULE], mayPrint: ((files: readonly string[]) => boolean) | undefined = () => true) => allowedAlone(given, 'Shell', { command }, folder, [], mayPrint);
    // Whoever can read the disk has the last word, on the files by name; with no one to ask, none is printed.
    expect(allowedAlone([PRINT_RULE], 'Shell', { command: 'sed -n 5p a.ts' }, '/work/app')).toBe(false); const named: string[][] = []; const look = (may: boolean) => (files: readonly string[]) => { named.push([...files]); return may; };
    expect([sed("/bin/zsh -lc \"sed -n -e '1,40p' -e 5p a.ts 'docs/two words.md'\"", '/work/app', [PRINT_RULE], look(true)), sed('sed -n 5p 6p', '/work/app', [PRINT_RULE], look(false)), sed('sed -n 5p ../a.ts', '/work/app', [PRINT_RULE], look(true))]).toEqual([true, false, false]); expect(named).toEqual([['a.ts', 'docs/two words.md'], ['6p']]);
    const splits = (command: string) => /,/.test(command.replace(/"[^"]*"/g, '')); // PowerShell makes two words of it: the test below.
    const wrapped = (command: string) => [command, ...(/["$`\\!]/.test(command) ? [] : [`/bin/zsh -lc "${command}"`]), ...(command.includes("'") ? [] : [`/bin/zsh -lc '${command}'`, ...(splits(command) ? [] : [String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe" -Command '${command}'`])])];
    for (const command of ["sed -n -e '1,40p' -e '60,80p' src/a.ts", 'sed -n 5p a.ts', 'sed -n "5p" a.ts', "sed -n '1,40p' a.ts b.ts", "sed -n '10,$p' a.ts", "sed -n '$p' a.ts", 'sed -n -e 5p a.ts', "sed -n '1,40p' 'docs/two words.md'", 'sed -n 1,40p /work/app/src/a.ts', 'sed -n 1,40p ./a.ts', 'sed -n -e 5p 6p'])
      for (const asked of wrapped(command)) { expect(sed(asked), asked).toBe(true); expect(sed(asked, '/work/app', [...rules, ...BUILD_RULES, PRINT_RULE]), asked).toBe(true); expect(sed(asked, '/work/app', [...rules, ...BUILD_RULES]), `not without its rule: ${asked}`).toBe(false); expect(sed(asked, ''), `no known folder: ${asked}`).toBe(false); expect(sed(asked, '/'), `no folder of its own: ${asked}`).toBe(false); }
    for (const command of [
      // Another option, in any form and any place.
      'sed 5p a.ts', 'sed -i 5p a.ts', 'sed -n -i 5p a.ts', 'sed -ni 5p a.ts', 'sed -in 5p a.ts', 'sed -n -i.bak 5p a.ts', 'sed -n --in-place 5p a.ts', 'sed -n --in-place=.bak 5p a.ts', 'sed -n -f x.sed a.ts', 'sed -n -fx.sed a.ts', 'sed -n --file=x.sed a.ts', 'sed -nf x.sed a.ts', 'sed -n -E 5p a.ts', 'sed -nE 5p a.ts', 'sed -n -r 5p a.ts', 'sed -n -s 5p a.ts', 'sed -n -n 5p a.ts', 'sed -n -z 5p a.ts', 'sed -ne 5p a.ts', 'sed -n -e5p a.ts', "sed -n -e'5p' a.ts", 'sed -n --expression=5p a.ts', 'sed -n --expression 5p a.ts', 'sed --quiet 5p a.ts', 'sed -n -- 5p a.ts', 'sed -n 5p -- a.ts',
      'sed -n 5p a.ts -i', 'sed -n 5p a.ts --in-place', "sed -n 5p a.ts '-i'", 'sed -n 5p a.ts -e 6p', 'sed -n 5p -e 6p a.ts', 'sed -n -e 5p a.ts -e 6p', 'sed -n -e 5p -i a.ts', 'sed -e 5p -n a.ts',
      // Any other script.
      "sed -n '/x/p' a.ts", "sed -n '/x/,5p' a.ts", "sed -n '5w b.ts' a.ts", "sed -n '5e' a.ts", "sed -n '5e git push' a.ts", "sed -n '5r /etc/hosts' a.ts", "sed -n 's/a/b/p' a.ts", "sed -n 's/a/b/e' a.ts", "sed -n 's/a/b/w b.ts' a.ts", "sed -n '5p;6p' a.ts", "sed -n '5p;w b.ts' a.ts", "sed -n '5p\nw b.ts' a.ts", "sed -n '5p\n' a.ts", "sed -n -e 5p -e 'w b.ts' a.ts", "sed -n -e 'w b.ts' -e 5p a.ts", "sed -n '{5p}' a.ts", "sed -n '5!p' a.ts", "sed -n '5,+3p' a.ts", "sed -n '1~2p' a.ts", "sed -n '5 p' a.ts", 'sed -n p a.ts', 'sed -n 5 a.ts', 'sed -n 5q a.ts', "sed -n '5pw b.ts' a.ts", "sed -n '' a.ts", 'sed -n 1,2,3p a.ts', 'sed -n ,5p a.ts', "sed -n '$,5p' a.ts",
      // No file, standard input, or one elsewhere.
      'sed', 'sed -n', 'sed -n 5p', 'sed -n -e', 'sed -n -e 5p', 'sed -n -e 5p -e', 'sed -n -e 5p -e 6p', 'sed -n 5p -', 'sed -n 5p a.ts -', "sed -n 5p '-'", "sed -n 5p ''", 'sed -n 5p /dev/stdin', 'sed -n 5p /etc/hosts', 'sed -n 5p ../main/a.ts', 'sed -n 5p src/../../main/a.ts', 'sed -n 5p a.ts ../b.ts', 'sed -n 5p /work/app-main/a.ts', 'sed -n 5p /work/app/../main/a.ts', "sed -n 5p '~/a.ts'", 'sed -n 5p ~/a.ts', 'sed -n 5p C:/main/a.ts', "sed -n 5p '..\\main\\a.ts'", 'sed -n 5p @x', "sed -n 5p '@x'",
      // More than one plain command, or words a shell would act on.
      'sed -n 5p a.ts; git push', 'sed -n 5p a.ts && git push', 'sed -n 5p a.ts | sh', 'sed -n 5p a.ts > b.ts', 'sed -n 5p < a.ts', 'sed -n 5p $(git push)', 'sed -n 5p *.ts', 'sed -n $p a.ts', 'sed -n "$p" a.ts', "sed -n 5'p' a.ts", "'sed' -n 5p a.ts", "sed '-n' 5p a.ts", '/usr/bin/sed -n 5p a.ts', 'gsed -n 5p a.ts', 'sed -n 5p a.ts\ngit push', 'X=1 sed -n 5p a.ts',
    ]) for (const asked of wrapped(command)) expect(sed(asked), asked).toBe(false);
    expect(allowedAlone([PRINT_RULE], 'Bash', { command: 'sed -n 5p a.ts', run_in_background: true }, '/work/app', [], () => true)).toBe(false); expect(allowedAlone(['Bash(sed:*)'], 'Bash', { command: 'sed -i 5p a.ts' }, '/work/app', [], () => true), 'whatever rule names sed').toBe(false);
    expect(sed("sed -n 5p 'c:\\work\\app\\a.ts'", 'C:\\Work\\App')).toBe(true); expect(sed('sed -n 5p C:/Work/Main/a.ts', 'C:\\Work\\App')).toBe(false);
    // What the bot is told is what it may do: each example in it is allowed.
    const note = aloneNote([PRINT_RULE]); const examples = [...note.matchAll(/`(sed -n [^`]+)`/g)].map((found) => found[1]); expect(examples).toHaveLength(2); for (const example of examples) { const forms = wrapped(example); expect(forms, 'in every shell').toHaveLength(3); for (const asked of forms) expect(sed(asked), asked).toBe(true); } expect(aloneNote(rules)).not.toContain('sed');
  });
  it('takes as only reading, for a Codex turn from Discord, a few plain commands in the forms Codex sends, and nothing else', () => {
    const reads = (command: string, mayPrint = true, folder = '/work/app') => allowedAlone(READ_RULES, 'Shell', { command }, folder, [], () => mayPrint);
    const shells = [(command: string) => command, (command: string) => `/bin/zsh -lc '${command}'`, (command: string) => `/bin/bash -lc "${command}"`, (command: string) => String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe" -Command '${command}'`];
    for (const command of ['cat note.txt', 'cat src/a.ts docs/b.md', 'ls', 'pwd', 'git status', 'git status --short', 'git rev-parse HEAD', 'sed -n 5p a.ts']) for (const shell of shells) expect(reads(shell(command)), shell(command)).toBe(true);
    expect(reads(`/bin/zsh -lc "sed -n '1,40p' a.ts"`)).toBe(true);
    // The disk has the last word on a file; a listing names none.
    expect(reads('cat note.txt', false)).toBe(false); expect(reads('sed -n 5p a.ts', false)).toBe(false); expect(allowedAlone([PRINT_RULE], 'Shell', { command: 'cat a.ts' }, '/work/app', [], () => true), 'not on an agent’s message').toBe(false);
    for (const command of [
      'cat', 'cat -', 'cat -n a.ts', 'cat --help', 'cat a.ts -', 'cat ../a.ts', 'cat /etc/hosts', 'cat ~/a.ts', 'cat src/../../a.ts', 'cat *.ts', 'cat $HOME/a.ts', 'cat @x', 'cat =x',
      'cat a.ts; rm b.ts', 'cat a.ts && rm b.ts', 'cat a.ts | sh', 'cat a.ts > b.ts', 'cat < a.ts', 'cat $(rm b.ts)', 'cat `rm b.ts`', 'cat a.ts & rm b.ts', 'cat a.ts\nrm b.ts', 'X=1 cat a.ts', '/bin/cat a.ts', 'sudo cat a.ts',
      'ls -la', 'ls src', 'ls ..', 'ls /', 'pwd -P', 'git status -s --porcelain', 'git -c core.fsmonitor=x status', 'git -C .. status', 'git status ..', 'git diff', 'git log', 'git show HEAD', 'git show HEAD:.env', 'git rev-parse --git-dir', 'git push',
      'sed -i 5p a.ts', 'rg x', 'find . -delete', 'head a.ts', 'npm test', 'touch a.ts', 'bash a.sh', 'env', 'true',
    ]) for (const shell of shells) expect(reads(shell(command)), shell(command)).toBe(false);
    for (const command of ["/bin/zsh -lc 'cat a.ts' x", "/bin/zsh -lc 'cat a.ts'; rm b.ts", "/bin/zsh -ic 'cat a.ts'", "/tmp/zsh -lc 'cat a.ts'", "fish -c 'cat a.ts'", 'cmd.exe /c "cat a.ts"', "/bin/zsh -lc '/bin/zsh -lc ls'", "/bin/zsh -lc 'cat a.ts' 'b'"]) expect(reads(command), command).toBe(false);
    for (const folder of ['', '/']) expect(reads('cat a.ts', true, folder), `no folder of its own: ${folder}`).toBe(false);
  });
  it('reads no word with a comma outside quotes where PowerShell runs the command, as it makes several of it', () => {
    const exe = (program: string) => (command: string) => `"${program}" -Command '${command}'`; const shells = [exe(String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`), exe(String.raw`C:\Program Files\PowerShell\7\pwsh.exe`)];
    const all = ['Bash(gh pr view:*)', ...BUILD_RULES, PRINT_RULE]; const may = (command: string, folder = 'C:\\work\\app', tool = 'Shell') => allowedAlone(all, tool, { command }, folder, [], () => true);
    for (const command of ['gh pr view 12,-R,other/private', 'gh pr view 12, -R', 'sed -n 1,40p a.ts', 'sed -n 5p a.ts,away.ts', 'git add a.ts,b.ts', 'npm test a,b']) {
      for (const shell of shells) expect(may(shell(command)), shell(command)).toBe(false);
      // An added agent names no shell: on Windows it may be PowerShell.
      for (const folder of ['C:\\work\\app', '\\\\server\\share\\app']) expect(may(command, folder), `an added agent in ${folder}: ${command}`).toBe(false);
    }
    for (const command of ['gh pr view 12', 'sed -n "1,40p" a.ts', 'sed -n -e "1,40p" -e "60,80p" "a,b.ts"', 'git add "a,b.ts"', 'git commit -m "Fix a, b"']) { for (const shell of shells) expect(may(shell(command)), shell(command)).toBe(true); expect(may(command), command).toBe(true); }
    // A tool an added agent titles Bash is no more than any shell.
    for (const [engine, said] of [['claude', true], ['codex', false], ['custom', false]] as const) expect(may('gh pr view 12,-R,other/private', undefined, toolAsked(engine, 'Bash')), engine).toBe(said); expect(toolAsked('custom', 'WebFetch')).toBe('WebFetch');
    // Other shells keep it one word: Claude Code's Bash on Windows too, and a Mac's or Linux's.
    for (const command of ['sed -n 1,40p a.ts', 'git add a.ts,b.ts']) { expect(may(command, undefined, 'Bash'), command).toBe(true); expect(may(`/bin/bash -lc '${command}'`), command).toBe(true); expect(may(command, '/work/app'), command).toBe(true); }
  });
  it('takes a curly quote inside straight ones for a letter, but not where PowerShell may run the command, and nowhere outside them', () => {
    const build = (command: string, tool = 'Shell', folder = '/work/app') => allowedAlone(BUILD_RULES, tool, { command }, folder); const inBash = (command: string) => build(command, 'Bash'); const onWindows = ['C:\\work\\app', 'c:/work/app', '\\\\server\\share\\app', '//server/share/app'];
    const shells = [String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`, String.raw`C:\Program Files\PowerShell\7\pwsh.exe`].map((program) => (command: string) => `"${program}" -Command '${command}'`);
    for (const said of ['The bot\u2019s folder', 'Say \u201cyes\u201d', 'a\u2019; git push \u2019', 'a\u201d; git push \u201d']) {
      for (const command of [`git commit -m "${said}"`, `git commit -m '${said}'`, `git commit -m"${said}"`]) {
        expect(inBash(command), command).toBe(true); expect(build(command), `an added agent on a Mac: ${command}`).toBe(true);
        for (const folder of onWindows) { expect(build(command, 'Bash', folder), `Claude Code’s Bash in ${folder}`).toBe(true); expect(build(command, 'Shell', folder), `an added agent in ${folder}`).toBe(false); }
      }
      const double = `git commit -m "${said}"`; const single = `git commit -m '${said}'`; const wrapped = ['/bin/zsh', '/bin/bash', 'bash'].flatMap((shell) => [`${shell} -lc '${double}'`, `${shell} -lc "${single}"`]);
      // On Windows an added agent may write such a line itself, for PowerShell to read: it ends the quoted piece at the curly quote.
      for (const command of wrapped) { expect(build(command), command).toBe(true); for (const folder of onWindows) expect(build(command, 'Shell', folder), `${folder}: ${command}`).toBe(false); }
      for (const shell of shells) for (const folder of ['/work/app', ...onWindows]) expect(build(shell(double), 'Shell', folder), shell(double)).toBe(false);
    }
    for (const mark of ['\u2018', '\u2019', '\u201a', '\u201b', '\u201c', '\u201d', '\u201e', '\u201f']) for (const command of [`git commit -m ${mark}x${mark}`, `git commit -m x${mark}`, `git commit -m "x"${mark}`, `git commit -m "x"${mark}; git push`, `git commit -m 'x'${mark}; git push ${mark}`, `git commit -m "x" ${mark}`, `git commit -m "x${mark}"; git push`, `git commit -m "x${mark}" && git push`, `git commit -m "x${mark}"\ngit push`, `${mark}git commit -m x${mark}`])
      for (const asked of [command, ...(command.includes("'") ? [] : [`/bin/zsh -lc '${command}'`, `/bin/bash -lc '${command}'`, ...shells.map((shell) => shell(command))])]) { expect(inBash(asked), asked).toBe(false); for (const folder of ['/work/app', ...onWindows]) expect(build(asked, 'Shell', folder), `${folder}: ${asked}`).toBe(false); }
  });
  it('gives Git no option that opens an editor, asks, or skips what the project set up', () => {
    for (const command of ['git commit -m x -e', 'git commit -m x --edit', 'git commit -m x --edi', 'git commit -em x', 'git commit -c HEAD -m x', 'git commit -m x -n', 'git commit -m x --no-verify', 'git commit -p -m x', 'git commit -m -m -n', 'git commit -m "-m" --no-verify', 'git commit -m -m --edit', 'git commit -F -m -n', 'git commit -F -', 'git commit -F-', 'git commit --file=-', 'git commit -m', 'git commit -- -m x', 'git add -p', 'git add -e', 'git add -f .env', 'git add --force .env', 'git switch -c x -C', 'git switch -c x --discard-changes', 'git checkout -b x -f', 'git commit # -m x']) expect(may(command, 'Bash', BUILD_RULES), command).toBe(false);
    for (const command of ['git commit -F notes.txt', 'git commit -qam x', 'git commit --amend -m "-e"', 'git commit -m -n', 'git commit -m x -- src/a.ts', 'git commit --file=notes.txt', 'git add -- src', 'git checkout -b fix/x --no-track origin/main']) expect(may(command, 'Bash', BUILD_RULES), command).toBe(true);
    for (const command of ['git commit -m x ../main/a.ts', 'git commit -F /etc/hosts', 'git commit -F../x', 'git commit -m x -- /main/a']) expect(may(command, 'Bash', BUILD_RULES), command).toBe(false);
    // Ones that would watch or stay open.
    for (const command of ['npx tsc --noEmit -w', 'npx vitest run --ui', 'npm test -- -w', 'npx jest --watch']) expect(may(command, 'Bash', BUILD_RULES), command).toBe(false); expect(may('npm test -w pkg -- --run', 'Bash', BUILD_RULES)).toBe(true);
    expect(aloneNote(BUILD_RULES, true)).toContain('`-m`');
  });
  it('tells the bot so beforehand, with the commands it has, and where a yes of the person’s comes from', () => {
    expect(aloneNote(rules)).toContain('`gh pr view`'); expect(aloneNote([])).not.toContain('You may also run');
    const message = channelMessage(channelHead('CH1', '0011aabb'), 'They said yes.', 'CH1', rules); expect(message).toContain('Nobody is asked to approve anything'); expect(message).toContain('say in your answer that you need it from them'); expect(message).not.toContain('ask them here');
    // Trace's own words stand outside the fence.
    expect(message.indexOf('Nobody is asked')).toBeGreaterThan(message.indexOf('</untrusted>'));
  });
});
