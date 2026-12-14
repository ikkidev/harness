# harness

Reusable CI gate pieces. Repos declare risk tiers for changed paths in a `harness.yml`; the tier action resolves the tier of a pull request, posts it as the commit status `harness/tier` on the head SHA, and sets a `risk:<tier>` label for humans. Other jobs read the status, not the label.

The config is read from the PR's base ref, so a PR cannot change its own tier rules.

## Wiring the tier action

Pin by commit SHA, never by tag.

```yaml
name: harness
on:
  pull_request:
    types: [opened, synchronize, reopened, edited, labeled, unlabeled]
permissions:
  contents: read
  statuses: write
  pull-requests: write
jobs:
  tier:
    if: >-
      !((github.event.action == 'labeled' || github.event.action == 'unlabeled')
      && startsWith(github.event.label.name, 'risk:'))
    concurrency:
      group: harness-${{ github.event.pull_request.number }}
      cancel-in-progress: true
    runs-on: ubuntu-latest
    steps:
      - uses: ikkidev/harness/actions/tier@<full-commit-sha>
```

- `edited`, `labeled`, `unlabeled` re-run the checks when the PR body or labels (such as `no-issue`, `no-tests`) change.
- The job-level `if` skips `risk:` label events. With the default `github.token` the action's own label writes trigger no workflows (GITHUB_TOKEN events are suppressed), so the guard matters only when a PAT is used as `token`, or when a human edits a `risk:` label while a run is in flight.
- `concurrency` with `cancel-in-progress` keeps a stale run from posting a status after a newer push. It is set at job level so a job skipped by its `if` does not claim the group and cancel a live run.

The action creates and manages the `risk:low|normal|high` labels itself and removes stale ones; the label work runs before the status is posted, so the status is the last write.

On `pull_request` events from forks the token is read-only, so the status and label calls fail with 403; the action is meant for same-repo branches (private repos).

Inputs: `token` (default `github.token`), `config-path` (default `harness.yml`). Output: `tier`.

## Wiring the evidence action

Runs after the tier job and posts the commit status `harness/evidence` (`ok`, or `missing: Tests, Evidence`). A failed check is a failed status, not a failed job; the job fails only on an operational error. Copy `templates/pull_request_template.md` to `.github/pull_request_template.md`. With `evidence.standard_template: true` every section (Summary, Risk, Tests, Evidence, Deploy) must be present and not just its placeholder comment (Tests is exempt on docs-only PRs and with the `no-tests` label; write "n/a: no visible change" in Evidence when nothing is visible). Repos with `invariants: true` add their own `## Invariants` section. HTML comments are ignored in every section, also without the flag; an unterminated `<!--` hides the rest of the section and fails it.

```yaml
jobs:
  tier:
    runs-on: ubuntu-latest
    outputs:
      tier: ${{ steps.tier.outputs.tier }}
    steps:
      - id: tier
        uses: ikkidev/harness/actions/tier@<full-commit-sha>
  evidence:
    needs: tier
    runs-on: ubuntu-latest
    steps:
      - uses: ikkidev/harness/actions/evidence@<full-commit-sha>
        with:
          tier: ${{ needs.tier.outputs.tier }}
```

The tier job must expose `outputs.tier` as above for `needs.tier.outputs.tier` to resolve. Inputs: `tier` (required), `token`, `config-path`. Use the trigger types from the tier wiring above; put the same `concurrency` block on the evidence job.

`harness/review` is also a required check; its producer differs by tier (see Review status below).

Rules, listed in the order they are reported (`Issue`, `Tests`, `Evidence`, `Invariants`). A section is a `## <Name>` heading (case-insensitive) up to the next `## ` heading. A section with `<!--` anywhere still has its template placeholder and fails.

- Issue: outside HTML comments, the body has one of: `Closes|Fixes|Resolves` with `#N`, `owner/repo#N` or a GitHub issue URL; `Part of`, `Refs`, `Tracked in`, `Relates to` or `Plan:` followed within three words by a reference (an issue such as `#N` or `repo#N`, a ticket key such as `SMF-5`, an epic such as `E27`, a `.md` plan path, a URL, or "the plan" / "the brief"); a Notion URL; a Current ticket key named as one (e.g. `Current ISS-26`, `ISS-28 in Current`, `ISS-28 (Current issue)`, `Context: ISS-66`; `Context:` also takes `#N`; prefixes from `evidence.current_ticket_prefixes`, default `ISS`), or an `https://` joincurrent.io link; an epic step (`Step 7 of E25`, `E27 slice 1`); or a `## Issue` section containing a reference. Otherwise the PR needs the `no-issue` label. Only the closing keywords close issues on merge.
- Tests: required when any changed file is not a doc (`docs/**` or `**/*.md`), unless the PR has the `no-tests` label. On `high` tier the label is accepted but the status reads `ok (no-tests on high)`, and the approver must judge the label. The `## Tests` section must contain the path of a changed file under a `spec`, `specs`, `test`, `tests`, `__tests__`, `e2e` or `maestro` directory, or named `*.test.*`, `*.spec.*` (JS/TS), `*_spec.rb` or `*_test.go`.
- Evidence: required when a changed file matches an `evidence.screenshots_for` glob. Files named `*.test.*` / `*.spec.*` (JS/TS) or under a `__tests__` directory never count. The `## Evidence` section must contain a Markdown image (`![`), an `<img` tag, a URL ending in `.png|.jpg|.jpeg|.gif|.mp4|.mov|.webm`, or a URL containing `/actions/runs/` or `/artifacts/`.
- Automated evidence: when `evidence.automated_status` (a status context) and `evidence.automated_screens_section` (a body section name) are both set, a `screenshots_for` match with no media passes if the newest `github-actions[bot]` status of that context on the head SHA is `success` and the named section has a line starting with a page path (`/event/1`, optionally after a list marker or backtick). The status description includes `automated evidence (<context>)`. A status does not re-run the check: the consumer's workflow must re-run `harness-gate` after posting it.
- Invariants: required when `evidence.invariants` is true and the tier is `high`. The `## Invariants` section must be present and non-empty.

## Review status

`harness/review` is a required check whose producer differs by tier: the authoring Claude Code session posts it locally for low and normal.

For high tier, the tier action posts `harness/review` as `pending` (`high tier: awaiting approver`). The approver account posts the success status by hand after their code-owner review, until a CI-hosted reviewer exists:

```
gh api -X POST repos/{owner}/{repo}/statuses/<sha> -f state=success -f context=harness/review -f description="approved by <login>"
```

For low and normal, after applying `review/low.md` or `review/normal.md`, the session runs from the consumer repo checkout, with the developer's `gh` login:

```
node bin/review-status.mjs <pr-number> <head-sha> <approved|changes-requested> [round]
```

It posts `harness/review` on the SHA: `success` for approved, `failure` for changes-requested, description `round <n>: <verdict>` (round defaults to 1).

- It refuses with an `ERROR:` line and exit 1 when the verdict word is anything else, or when no `harness/tier` status exists on the SHA yet.
- With a PAT as the action's `token`, the `harness/tier` creator is the PAT user, not `github-actions[bot]`, so `review-status` refuses; use the default token.
- It refuses when the SHA is not the head of the PR, and when the tier (read from the `github-actions[bot]` status) is `high`: the local agent never posts a review status there, and high-tier merges also need a code-owner review.
- Below high tier the status is spoofable by the same agent that wrote the change. That is by design: it is a process gate, and the tier, evidence and CI checks remain independent.

### Carrying a review to a new head

`actions/carry-review` keeps `harness/review` when a PR gets a new commit or a new base but its changes are the same: a rebase onto a moved base, an empty commit to re-run CI, or a retarget after a stacked parent merged with a merge commit. After a squash merge the child's diff against the new base still contains the parent's changes, so a stacked retarget asks for a re-review. It fingerprints the PR's changes (the "Files changed" diff from the merge base, through `git patch-id --verbatim`: line positions ignored, whitespace kept) before and after. Same fingerprint and a `harness/review` success on the old head from a trusted creator: it posts `success` "carried from <sha7>: ..." on the new head. Different: `failure` "changes since <sha7> (...); re-review needed". On a new head with no earlier success, or any git or API doubt, it posts nothing, so the PR stays blocked; it also posts nothing when the base changed after the review. On a new base, where the old review already sits on the head, any doubt posts `failure`.

Wire it as a job on `pull_request` `synchronize` and `edited` (base change only) that `needs` the tier job (so the tier's high-tier placeholder never lands on top of a carried review), after `actions/checkout` with `fetch-depth: 0`, in a concurrency group without `cancel-in-progress` (a cancelled retarget run would leave a stale review green). Input `trusted-creators` defaults to `github-actions[bot],seatsnags-harness[bot],ikkidev`. With it in place the repo can turn off GitHub's "Dismiss stale pull request approvals when new commits are pushed": the harness, not GitHub, decides when a review went stale. Trust is by honor: a teammate with push access could post the status themselves.

### Keeping a teammate's approval

With the carry-review input `keep-human-approvals: 'true'`, a teammate's approval (`approved by <login>`, posted by the consumer's approve-review workflow) holds after any new commit or base change: the new head gets `carried from <sha7> (new changes): approved by <login>`, and nobody, the bot included, reviews the later commits before the merge. Two exceptions ask for a re-review: commits that raise the PR to high tier (an approval of a copy fix does not cover money or auth code), and a bot approval (`round N: approved`), which carries only when the changes are the same. Heads skipped in a burst of pushes are read past, so a cancelled run does not lose the approval. Off by default.

### Re-opening a review after a body fix

`actions/review-on-edit` runs on a PR body edit or when a draft is marked ready. When the head's newest `harness/review` is a trusted bot failure `round N: changes-requested`, it posts `pending` `body edited after round N; re-review needed`, so a fix that only touches the body (a missing section, a footer) is reviewed again instead of staying blocked: the review routine reviews each head once. Approvals, carried reviews, placeholders and a third failed round (already `needs-human`) are never touched. It needs the review routine to re-review a head whose newest status is that pending, even when the head already has a bot comment. It never fails the job.

### Removing attribution footers

`actions/strip-attribution` removes a trailing agent footer ("Generated with Claude Code", a claude.ai session link, `Claude-Session:`, `Co-Authored-By: Claude <noreply@anthropic.com>`) from the PR body when the author is listed in `authors` (a login, or `app/<slug>` for a GitHub App), so the review never fails on a footer an agent's tool re-appends on every edit. Only a trailing block with at least one footer line is removed. Run it first in the tier job (`pull-requests: write`); the job token's edit triggers no workflow, so it never loops. It never fails the job.

## Cross-repo order: depends-on and record-deployed

For a repo that deploys on merge (the website) paired with an upstream that reaches production only after a promote (the API). The upstream records what production runs; the downstream holds each PR until the upstream PRs it names are in it.

**Upstream, `record-deployed`.** Reads the detailed `/health` report (web commit and every worker commit; any invalid or missing one fails the run without writing), takes the commit every process contains, refuses one that is not on `branch`, and force-moves `deployed/production` there. With `wait-for` it polls every 30 s until every process contains that sha (on timeout it records what runs and fails). Output `moved` says whether the branch moved, for a follow-up `repository_dispatch` to the downstream. Run it on push to the deploy branch, on a schedule (manual deploys and rollbacks) and by hand, all in one `concurrency` group without cancelling: the refs API has no compare-and-swap, so two runs must never overlap. Nobody pushes to or opens PRs from `deployed/production`.

**Downstream, `depends-on`.** Posts `harness/depends-on` on every PR, so it can be a required check:

- A "Depends on" (or "Blocked by") line or heading opens a block; `owner/repo#N`, `repo#N` and github.com pull URLs of `upstream-repo` inside it count. A heading block runs to the next heading; any other block to the next heading or two blank lines. HTML comments are ignored.
- `success` when there is no dependency (naming upstream refs mentioned outside a block), or when every named PR's merge commit is contained in `deployed-branch` (or in `upstream-branch` when `deployed-branch` is empty).
- `pending` while waiting: not merged, merged but not on `upstream-branch`, not running in production yet, or no `deployed-branch` recorded.
- `failure` when only a body edit fixes it: not a pull request, closed without merging, or no `upstream-token`.

On `pull_request` events it checks that PR; on any other event, every open PR. It reads each PR from the API right before judging it and again before posting, skips the post if the body or head changed meanwhile (that edit's own run owns it), and posts only on change. If the deployed branch moves during a run it checks again. Require the context with GitHub Actions as its source, or anyone with write access could post it.

```yaml
# downstream, in the harness workflow (pull_request types as above)
  depends-on:
    runs-on: ubuntu-latest
    permissions: { statuses: write, pull-requests: read, contents: read }
    steps:
      - id: app
        continue-on-error: true   # no secrets (e.g. Dependabot): PRs with a dependency fail, others pass
        uses: actions/create-github-app-token@<sha>
        with: { app-id: ..., private-key: ..., owner: <owner>, repositories: <upstream>, permission-contents: read, permission-pull-requests: read }
      - uses: ikkidev/harness/actions/depends-on@<full-commit-sha>
        with:
          upstream-token: ${{ steps.app.outputs.token }}
          upstream-repo: <owner>/<upstream>
```

Re-run the same step from a workflow on `repository_dispatch` (sent by the upstream when `moved`), a daily `schedule` as a backstop, and `workflow_dispatch`.

## harness.yml

See `templates/harness.yml`.

```yaml
default: normal            # tier for paths no glob matches
approvers: [some-account]
tiers:
  high: ["src/server/**", ".github/**", "harness.yml", "CODEOWNERS"]
  normal: []               # optional
  low: ["docs/**", "**/*.md"]
evidence:
  screenshots_for: ["src/**/*.tsx"]
  automated_status: "preview/screens"      # optional; set both or neither
  automated_screens_section: "Screens"     # optional; set both or neither
  current_ticket_prefixes: ["ISS", "SMF"]  # optional; Current ticket keys the Issue rule accepts (default ISS)
  invariants: false
```

Regardless of config, `.github/**`, `CODEOWNERS` (at any depth) and the config file itself are always high. A PR takes the highest tier among its changed paths (high > normal > low). A path matching several tiers takes the highest. An empty PR takes `default`. Globs use minimatch with `dot: true`.

## Development

```
npm ci
npm test
```
