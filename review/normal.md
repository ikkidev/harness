# Review checklist: normal tier

The low checks listed below that still apply, plus the code checks. Answer each check pass or fail with a `file:line` citation.

## Output contract

- First line is exactly `verdict: approved` or `verdict: changes-requested`.
- Then numbered findings, one per failed check: `N. path:line — failure — fix`.
- An approval ends with a table mapping each acceptance criterion from the linked issue to what covers it (`path:line` of the test, or an artifact URL):

  | Acceptance criterion | Covered by |
  |---|---|
  | <criterion> | <test path:line, or artifact URL> |

## Low checks that still apply (the docs-only checks do not)

1. No visible PR-template placeholder is left in the PR body (for example an unfilled `Look at:` prompt), and no template comment is left in a changed file. Template HTML comments in the PR body render as nothing and are not a finding; neither is an empty `Closes #` line when harness/evidence does not report a missing Issue.
2. Every relative path and anchor added or edited resolves (Read/Glob); external URLs are checked for format only.
3. No secrets, tokens, credentials, or private hostnames appear in the diff.
4. No attribution trailers or footers (`Co-Authored-By`, "Generated with") appear in the diff or in commit messages. Applies only when the PR author is `ikkidev`, `app/seatsnags-harness` or `app/ikkidev-harness`; other authors' attribution lines are not a finding. A footer at the end of the PR body ("Generated with/by Claude Code", a claude.ai session link, `Claude-Session:`, `Co-Authored-By: Claude <noreply@anthropic.com>`) is not a finding in a repo whose harness gate runs strip-attribution (the Seatsnags repos), because the gate removes it; any other attribution in the body still is.

## Normal checks

5. Every acceptance criterion in the linked issue maps to a named test or artifact. An unmapped criterion is a finding.
6. Each mapped test exercises behavior: it asserts on outputs or effects, and would fail if the feature were removed.
7. Tests do not assert only on mocks or on calls the test itself arranged.
8. No swallowed errors: no empty `catch`/`rescue`, no `catch` that only logs and continues, no `|| true` or ignored exit code on a command whose failure matters.
9. Every new `rescue`/`catch` handles the error (recover, translate, or re-raise) and has a test for that path.
10. Every new external call that is not idempotent (write, charge, send, enqueue) carries an idempotency key, or the PR states why a retry is safe. Read-only calls pass with no statement needed.
11. The PR body sections are complete and accurate: Issue, Tests, and Evidence where required. A `Tier:` line is informational (CI sets the tier from the changed files); a missing or different one is not a finding.
12. The diff contains no unrelated changes, debug output, or commented-out code.
13. Docs match the change: for each name the diff changes or removes (class, env var and its default, route, response field, error code, job, cron schedule), search the repo's docs, `README.md` and `AGENTS.md`. A sentence the change makes false that the PR leaves as it is is a finding; cite the doc line. A doc that only covers the same area is not. The PR body's `Docs:` line is informational: a missing one is not a finding by itself.
