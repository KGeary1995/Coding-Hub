# Contributing to Trace

Bug reports, ideas and pull requests are welcome.

## Report a bug or suggest something

Open an [issue](https://github.com/KGeary1995/Coding-Hub/issues). For a bug, say:

- what you did, what you expected and what happened instead
- your Trace version (**Settings → Updates and support**), Windows or macOS, and which agent it was: Claude Code, Codex or Gemini CLI

**Issues are public.** Leave out keys, tokens, account names, private file paths and anything about clients or patients, and check screenshots and logs for them too.

Issues labeled **help wanted** are free to take. Say so in a comment before you start, so two people don't do the same work.

## Report a security problem

Issues are public, so do not describe the problem in one. Open an issue that says only that you found a security problem, and wait to be asked for the details in private.

## Change the code

1. Read [AGENTS.md](AGENTS.md): the map of the code and the rules that keep it working. [docs/development.md](docs/development.md) covers setup and the smoke tests.
2. Work on a branch or a fork, one subject per pull request.
3. A change for one agent is made for Claude Code, Codex and Gemini CLI, or the pull request says why one differs.
4. Add tests with new behavior, and update the guide that describes it. The **Documentation** check asks for one or the other: changed docs, or a line beginning with `Documentation:` that says why none was needed.
5. Before you open the pull request, run:

   ```sh
   npm run typecheck
   npm test
   ```

   Also run the smoke test nearest your change, or `npm run check` for everything, and say in the pull request what you ran and what you did not. GitHub runs the checks on your pull request too; a maintainer may have to start them for your first one.

Leave the version in `package.json` as it is: merging a change to it publishes a release.

Working with an AI agent is fine. You are responsible for what it wrote, so read and run it first.
