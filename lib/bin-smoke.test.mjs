import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/* Catches broken imports and syntax in the bin scripts, which only load in a live run.
   PATH is an empty directory, so no gh or git can run: a script may fail, but never on loading. */
const BIN = fileURLToPath(new URL('../bin/', import.meta.url));
const LOAD_ERROR = /SyntaxError|ReferenceError|does not provide an export named|Cannot find module|ERR_MODULE_NOT_FOUND/;
const NO_VARS = { PATH: mkdtempSync(join(tmpdir(), 'empty-path-')) };

for (const file of readdirSync(BIN).filter((f) => f.endsWith('.mjs'))) {
  test(`bin/${file} loads`, () => {
    const r = spawnSync(process.execPath, [`${BIN}${file}`], { env: NO_VARS, encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.error, undefined);
    assert.doesNotMatch(`${r.stdout}\n${r.stderr}`, LOAD_ERROR);
  });
}

/* evidence-status with a fake gh on PATH: the automated status is looked up only when configured, and last. */
function runEvidenceStatus(evidenceCfg, { failStatuses = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  const log = join(dir, 'calls.log');
  const cfg = Buffer.from(`default: normal\nevidence:\n${evidenceCfg}`).toString('base64');
  const script = `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *"--jq .content"*) echo "${cfg}" ;;
  *"/pulls/7/files"*) echo "src/a.tsx" ;;
  *"pr view"*) cat "${join(dir, 'pr.json')}" ;;
  *"/commits/"*"/statuses"*) ${failStatuses ? 'echo "HTTP 502" >&2; exit 1' : "printf 'preview/screens\\tx\\tgithub-actions[bot]\\tsuccess\\n'"} ;;
esac
`;
  writeFileSync(join(dir, 'pr.json'), JSON.stringify({ body: 'Closes #1\n\n## Screens\n/event/1\n', labels: [{ name: 'no-tests' }] }));
  writeFileSync(join(dir, 'gh'), script, { mode: 0o755 });
  const event = join(dir, 'event.json');
  writeFileSync(event, JSON.stringify({ pull_request: { number: 7, base: { ref: 'main' }, head: { sha: 'a'.repeat(40) } } }));
  const env = { PATH: `${dir}:/usr/bin:/bin`, GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: event, HARNESS_TIER: 'normal' };
  const r = spawnSync(process.execPath, [`${BIN}evidence-status.mjs`], { env, encoding: 'utf8', timeout: 10_000 });
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  return { r, calls };
}

test('evidence-status looks up the automated status last, right before posting, when configured', () => {
  const { r, calls } = runEvidenceStatus('  screenshots_for: ["src/**/*.tsx"]\n  automated_status: preview/screens\n  automated_screens_section: Screens\n');
  const lookup = calls.findIndex((c) => c.includes('/statuses') && !c.includes('-X POST'));
  const post = calls.findIndex((c) => c.includes('-X POST'));
  assert.ok(lookup >= 0, r.stderr);
  assert.equal(lookup, post - 1);
  assert.match(r.stdout, /automated evidence \(preview\/screens\)/);
});

test('evidence-status makes no status lookup when automation is not configured', () => {
  const { r, calls } = runEvidenceStatus('  screenshots_for: ["src/**/*.tsx"]\n');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(calls.some((c) => c.includes('/commits/') && !c.includes('-X POST')), false);
  assert.ok(calls.some((c) => c.includes('-X POST')));
  assert.match(r.stdout, /evidence missing: Evidence/);
});

test('evidence-status treats a failed automated status lookup as no evidence and still posts', () => {
  const cfg = '  screenshots_for: ["src/**/*.tsx"]\n  automated_status: preview/screens\n  automated_screens_section: Screens\n';
  const { r, calls } = runEvidenceStatus(cfg, { failStatuses: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /NOTE: automated status lookup failed: Error/);
  assert.match(r.stdout, /evidence missing: Evidence/);
  assert.ok(calls.some((c) => c.includes('-X POST')));
});

/* depends-on-status in PR mode with a fake gh: the body comes from the API, not the (stale) event payload. */
test('depends-on-status reads the PR body from the API and fails a dependency it cannot check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  const log = join(dir, 'calls.log');
  const pr = JSON.stringify({ number: 7, state: 'open', headSha: 'a'.repeat(40), body: 'Depends on Seatsnags/seatsnags-mvp#221' });
  writeFileSync(join(dir, 'pr.json'), `${pr}\n`);
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *"/pulls/7 "*) cat "${join(dir, 'pr.json')}" ;;
  *"-X POST"*) ;;
  *"/statuses"*) ;;
esac
`, { mode: 0o755 });
  const event = join(dir, 'event.json');
  writeFileSync(event, JSON.stringify({ pull_request: { number: 7, body: 'stale body, no dependency' } }));
  const env = {
    PATH: `${dir}:/usr/bin:/bin`, GITHUB_REPOSITORY: 'Seatsnags/fe', GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_EVENT_PATH: event, HARNESS_UPSTREAM_REPO: 'Seatsnags/seatsnags-mvp', HARNESS_DEPLOYED_BRANCH: 'deployed/production',
  };
  const r = spawnSync(process.execPath, [`${BIN}depends-on-status.mjs`], { env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  const calls = readFileSync(log, 'utf8');
  assert.match(calls, /-X POST repos\/Seatsnags\/fe\/statuses\/a{40} -f state=failure -f context=harness\/depends-on/);
  assert.match(r.stdout, /cannot read Seatsnags\/seatsnags-mvp to check #221/);
});

/* depends-on-status in sweep mode: lists open PRs, re-reads each, posts per PR. */
test('depends-on-status sweep re-reads each listed PR and posts for each', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  const log = join(dir, 'calls.log');
  const row = (n, body) => JSON.stringify({ number: n, state: 'open', headSha: String(n).repeat(40), body });
  writeFileSync(join(dir, 'list'), `${row(1, 'old body')}\n${row(2, 'x')}\n`);
  writeFileSync(join(dir, 'pr1'), `${row(1, 'Depends on seatsnags-mvp#5')}\n`);
  writeFileSync(join(dir, 'pr2'), `${row(2, 'x')}\n`);
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *"pulls?state=open"*) cat "${join(dir, 'list')}" ;;
  *"/pulls/1 "*) cat "${join(dir, 'pr1')}" ;;
  *"/pulls/2 "*) cat "${join(dir, 'pr2')}" ;;
esac
`, { mode: 0o755 });
  const env = {
    PATH: `${dir}:/usr/bin:/bin`, GITHUB_REPOSITORY: 'Seatsnags/fe', GITHUB_EVENT_NAME: 'repository_dispatch',
    HARNESS_UPSTREAM_REPO: 'Seatsnags/seatsnags-mvp', HARNESS_DEPLOYED_BRANCH: 'deployed/production',
  };
  const r = spawnSync(process.execPath, [`${BIN}depends-on-status.mjs`], { env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  const calls = readFileSync(log, 'utf8');
  assert.match(calls, /statuses\/1{40} -f state=failure -f context=harness\/depends-on/);
  assert.match(calls, /statuses\/2{40} -f state=success -f context=harness\/depends-on/);
});

/* record-deployed against a local /health and a fake gh: the refs calls, outputs and the exit code. */
async function runRecord({ ref, wait = '' }) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  const log = join(dir, 'calls.log');
  const out = join(dir, 'output');
  const A = 'a'.repeat(40);
  const report = { service: { commit: A, valid: true }, workers: { ok: true, count: 1, processes: [{ commit: A, valid: true }] } };
  let header;
  const server = createServer((req, res) => { header = req.headers['x-health-token']; res.end(JSON.stringify(report)); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *"/compare/${'c'.repeat(40)}"*) echo behind ;;
  *"/compare/"*) echo identical ;;
  *"git/ref/heads/"*) ${ref ? `echo ${ref}` : 'echo "gh: Not Found (HTTP 404)" >&2; exit 1'} ;;
esac
`, { mode: 0o755 });
  const env = {
    PATH: `${dir}:/usr/bin:/bin`, GITHUB_REPOSITORY: 'o/api', GITHUB_OUTPUT: out,
    HARNESS_HEALTH_URL: `http://127.0.0.1:${server.address().port}/health`, HARNESS_HEALTH_TOKEN: 'tok-fixture',
    HARNESS_WAIT_FOR: wait, HARNESS_WAIT_MINUTES: '0',
  };
  const child = spawn(process.execPath, [`${BIN}record-deployed.mjs`], { env });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const status = await new Promise((ok) => child.on('close', ok));
  server.close();
  let calls = '';
  try { calls = readFileSync(log, 'utf8'); } catch { /* no calls */ }
  let output = '';
  try { output = readFileSync(out, 'utf8'); } catch { /* no output */ }
  return { status, stdout, stderr, calls, output, header, A };
}

test('record-deployed creates the branch when missing and writes outputs', async () => {
  const r = await runRecord({ ref: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.header, 'tok-fixture');
  assert.match(r.calls, new RegExp(`-X POST repos/o/api/git/refs -f ref=refs/heads/deployed/production -f sha=${r.A}`));
  assert.equal(r.output, `moved=true\nsha=${r.A}\n`);
  assert.doesNotMatch(r.stdout + r.stderr, /tok-fixture/);
});

test('record-deployed force-moves an existing branch with a typed boolean', async () => {
  const r = await runRecord({ ref: 'b'.repeat(40) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls, new RegExp(`-X PATCH repos/o/api/git/refs/heads/deployed/production -f sha=${r.A} -F force=true`));
});

test('record-deployed fails after recording when production never reaches wait-for', async () => {
  const r = await runRecord({ ref: 'b'.repeat(40), wait: 'c'.repeat(40) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ERROR: production did not reach ccccccc within 0 min; recorded aaaaaaa/);
  assert.equal(r.output, `moved=true\nsha=${r.A}\n`);
});

/* carry-review-status with a fake gh and a real repo cloned from a bare origin, as actions/checkout leaves it. */
const GIT_ID = {
  GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

/* Builds origin (bare) with dev and parent branches and a work clone on feat. kind 'sync' pushes one more
   commit (changed or empty); kind 'retarget' moves the PR from parent to dev. The fake gh answers statuses
   for the reviewed head and the new head, and the PR timeline's base changes. */
function runCarry({ kind = 'sync', priorRow, change = false, afterRow = '', baseChanges = '', dropFromBase = false }) {
  const root = mkdtempSync(join(tmpdir(), 'carry-'));
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ID } }).trim();
  git(root, 'init', '-q', '--bare', '-b', 'dev', origin);
  git(root, 'clone', '-q', origin, work);
  writeFileSync(join(work, 'app.txt'), 'base\n');
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'base'); git(work, 'push', '-q', 'origin', 'HEAD:dev');
  git(work, 'checkout', '-q', '-b', 'parent');
  writeFileSync(join(work, 'parent.txt'), 'parent\n');
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'parent'); git(work, 'push', '-q', 'origin', 'HEAD:parent');
  git(work, 'checkout', '-q', '-b', 'feat');
  writeFileSync(join(work, 'feature.txt'), 'feature\n');
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'feature');
  const before = git(work, 'rev-parse', 'HEAD');
  let after = before;
  if (kind === 'sync') {
    if (change) writeFileSync(join(work, 'feature.txt'), 'feature changed\n');
    git(work, 'add', '-A'); git(work, 'commit', '-q', '--allow-empty', '-m', 'next');
    after = git(work, 'rev-parse', 'HEAD');
  } else if (!change) {
    git(root, '--git-dir', origin, 'branch', '-f', 'dev', 'parent'); // parent merged into dev: same changes
  }
  if (dropFromBase) {
    git(root, '--git-dir', origin, 'branch', '-D', 'parent');
    git(work, 'branch', '-r', '-D', 'origin/parent');
  }

  const bin = join(root, 'bin');
  execFileSync('mkdir', [bin]);
  const log = join(root, 'calls.log');
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *"-X POST"*) ;;
  *"/issues/7/timeline"*) printf '${baseChanges}' ;;
  *"/commits/${before}/statuses"*) printf '${priorRow}' ;;
  *"/commits/${after}/statuses"*) printf '${afterRow}' ;;
esac
`, { mode: 0o755 });
  const event = join(root, 'event.json');
  const pr = { number: 7, base: { ref: kind === 'sync' ? 'parent' : 'dev' }, head: { sha: after } };
  const payload = kind === 'sync'
    ? { action: 'synchronize', before, after, pull_request: pr }
    : { action: 'edited', changes: { base: { ref: { from: 'parent' } } }, pull_request: pr };
  writeFileSync(event, JSON.stringify(payload));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: event,
    HARNESS_TRUSTED_CREATORS: 'github-actions[bot],ikkidev',
  };
  const r = spawnSync(process.execPath, [`${BIN}carry-review-status.mjs`], { cwd: work, env, encoding: 'utf8', timeout: 20_000 });
  let calls = [];
  try { calls = readFileSync(log, 'utf8').trim().split('\n'); } catch { /* no gh call at all */ }
  return { r, posts: calls.filter((c) => c.includes('-X POST')), after };
}

const APPROVED_ROW = 'harness/review\\tapproved by ikkidev\\tgithub-actions[bot]\\tsuccess\\t2026-11-11T20:00:00Z\\n';

test('carry-review-status carries a trusted approval across an empty commit', () => {
  const { r, posts, after } = runCarry({ priorRow: APPROVED_ROW, change: false });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(posts.length, 1, r.stdout + r.stderr);
  assert.match(posts[0], new RegExp(`statuses/${after} -f state=success -f context=harness/review`));
  assert.match(posts[0], /carried from [0-9a-f]{7}: approved by ikkidev/);
});

test('carry-review-status asks for a re-review after a real change', () => {
  const { r, posts } = runCarry({ priorRow: APPROVED_ROW, change: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(posts.length, 1, r.stdout + r.stderr);
  assert.match(posts[0], /state=failure -f context=harness\/review/);
  assert.match(posts[0], /re-review needed/);
});

test('carry-review-status posts nothing when the old head was never reviewed', () => {
  const { r, posts } = runCarry({ priorRow: '', change: false });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(posts.length, 0);
});

test('carry-review-status does not carry when the base changed after the review (C1)', () => {
  const { r, posts } = runCarry({ priorRow: APPROVED_ROW, baseChanges: '2026-11-11T20:30:00Z\\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(posts.length, 0, r.stdout);
  assert.match(r.stdout, /base changed since the review/);
});

test('carry-review-status leaves a newer verdict on the new head alone (I2)', () => {
  const afterRow = 'harness/review\\tround 1: changes-requested\\tikkidev\\tfailure\\t2026-11-11T21:00:00Z\\n';
  const { r, posts } = runCarry({ priorRow: APPROVED_ROW, afterRow });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(posts.length, 0, r.stdout);
});

test('carry-review-status lets the review stand on a retarget with the same changes', () => {
  const { r, posts } = runCarry({ kind: 'retarget', priorRow: APPROVED_ROW });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(posts.length, 0, r.stdout);
});

test('carry-review-status fails the review on a retarget that changes the diff', () => {
  const { r, posts, after } = runCarry({ kind: 'retarget', priorRow: APPROVED_ROW, change: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(posts.length, 1, r.stdout);
  assert.match(posts[0], new RegExp(`statuses/${after} -f state=failure -f context=harness/review`));
});

test('carry-review-status fails the review when the old base is gone (I1)', () => {
  const { r, posts } = runCarry({ kind: 'retarget', priorRow: APPROVED_ROW, dropFromBase: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(posts.length, 1, r.stdout);
  assert.match(posts[0], /state=failure .*could not be compared/);
});

/* review-on-edit with a fake gh: a body edit after a bot round failure posts pending; an approval is left alone. */
function runReviewOnEdit(statusLine) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  const log = join(dir, 'calls.log');
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *"/statuses"*"--jq"*) printf '${statusLine}\\n' ;;
esac
`, { mode: 0o755 });
  const event = join(dir, 'event.json');
  writeFileSync(event, JSON.stringify({ action: 'edited', changes: { body: { from: 'x' } }, pull_request: { number: 7, head: { sha: 'a'.repeat(40) } } }));
  const r = spawnSync(process.execPath, [`${BIN}review-on-edit.mjs`], {
    env: { PATH: `${dir}:/usr/bin:/bin`, GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: event, HARNESS_TRUSTED_CREATORS: 'github-actions[bot]' },
    encoding: 'utf8', timeout: 10_000,
  });
  let calls = '';
  try { calls = readFileSync(log, 'utf8'); } catch { /* no calls */ }
  return { r, calls };
}

test('bin/review-on-edit.mjs re-opens a bot round failure after a body edit', () => {
  const { r, calls } = runReviewOnEdit('harness/review\\tround 1: changes-requested\\tgithub-actions[bot]\\tfailure\\t2026-12-14T00:00:00Z');
  assert.equal(r.status, 0, r.stderr);
  assert.match(calls, /-X POST repos\/o\/r\/statuses\/a{40}.*state=pending/);
  assert.match(calls, /description=body edited after round 1; re-review needed/);
});

test('bin/review-on-edit.mjs leaves an approval alone', () => {
  const { r, calls } = runReviewOnEdit('harness/review\\tapproved by modweck\\tgithub-actions[bot]\\tsuccess\\t2026-12-14T00:00:00Z');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(calls, /-X POST/);
});
