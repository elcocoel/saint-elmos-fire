# Contributing

Thank you for helping with Fire. Read [AGENTS.md](AGENTS.md) first: it holds the repository map, the checks and the rules a change keeps.

## A change, start to finish

1. Set up once: `./setup.sh`, then the engine's test packages, as [AGENTS.md](AGENTS.md) shows.
2. Make one change. Keep it to what it needs.
3. Run the gate: `tools/check.sh`. It must end with `check: all green`. If the change touches the engine's routes or the page's behaviour, also run the end-to-end suites it needs: `.venv/bin/python apps/fire/tests/e2e/suites_for.py --base main --commands`. A warning counts as a failure, except deprecation warnings from dependencies.
4. If the change touches the UI, look at it: run the page headless and open the screenshots yourself. `tools/ui-gate/` compares pixels before and after.
5. Commit with a message that says what the change does, in plain words, and sign it off (`git commit -s`, [below](#licence-and-sign-off)).
6. Open a pull request against `main`. Say what changed, how you checked it, and on which platforms.

Bugs and ideas are welcome as issues. Say what you did, what you expected and what happened, with the platform and Fire's version (Settings › Updates & help).

## Rules a change keeps

They are in [AGENTS.md](AGENTS.md#rules).

## Releases

The maintainers build releases from one commit for every platform, with the tools in `tools/release/`, and publish them on the [releases page](https://github.com/elcocoel/fire-releases/releases). Merging to `main` releases nothing.

## Licence and sign-off

Fire is licensed under the GNU Affero General Public License v3.0 only ([LICENSE](LICENSE)), and so is what you send. The connection kit in `engine/saint_elmo_kit/` and the example bridges in `packages/saint-elmo-contract/connect/examples/` are MIT, and so is what you send for them.

Every commit carries a sign-off: your name and an email address that reaches you.

```sh
git commit -s        # adds "Signed-off-by: Your Name <you@example.com>"
```

With it you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/): you wrote the change, or you have the right to send it under Fire's licence. There is nothing else to sign, and you keep the copyright in your work. If you forgot, `git rebase --signoff main` adds it to every commit of your branch.
