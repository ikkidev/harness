import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyEdit, decideReset } from './review-on-edit.mjs';
import { parseTrusted } from './carry-review.mjs';

const trusted = parseTrusted('github-actions[bot],ikkidev');
const pr = { number: 646, head: { sha: 'a'.repeat(40) } };

test('bodyEdit: an edit that changed the body, or a PR marked ready', () => {
  assert.deepEqual(bodyEdit({ action: 'edited', changes: { body: { from: 'x' } }, pull_request: pr }), { number: 646, sha: 'a'.repeat(40), why: 'body edited', at: null });
  assert.equal(bodyEdit({ action: 'edited', changes: { title: { from: 'x' } }, pull_request: pr }), null);
  assert.equal(bodyEdit({ action: 'edited', changes: { base: { ref: { from: 'dev' } } }, pull_request: pr }), null);
  assert.equal(bodyEdit({ action: 'synchronize', pull_request: pr }), null);
  assert.deepEqual(bodyEdit({ action: 'ready_for_review', pull_request: pr }), { number: 646, sha: 'a'.repeat(40), why: 'marked ready', at: null });
});

test('decideReset: a bot round failure becomes pending, naming the round', () => {
  const latest = { state: 'failure', description: 'round 1: changes-requested', creator: 'github-actions[bot]' };
  assert.deepEqual(decideReset({ latest, trusted }), { state: 'pending', description: 'body edited after round 1; re-review needed' });
  assert.equal(decideReset({ latest, trusted, why: 'marked ready' }).description, 'marked ready after round 1; re-review needed');
});

test('decideReset: a third failed round stays with the human (needs-human)', () => {
  const latest = { state: 'failure', description: 'round 3: changes-requested', creator: 'github-actions[bot]' };
  assert.equal(decideReset({ latest, trusted }), null);
});

test('decideReset: leaves approvals, carried reviews, high-tier placeholders and untrusted posters alone', () => {
  for (const latest of [
    null,
    { state: 'success', description: 'round 2: approved', creator: 'github-actions[bot]' },
    { state: 'failure', description: 'changes since abc1234 (round 1: approved); re-review needed', creator: 'github-actions[bot]' },
    { state: 'pending', description: 'high tier: awaiting approver', creator: 'github-actions[bot]' },
    { state: 'pending', description: 'body edited after round 1; re-review needed', creator: 'github-actions[bot]' },
    { state: 'failure', description: 'round 1: changes-requested', creator: 'someone-else' },
  ]) {
    assert.equal(decideReset({ latest, trusted }), null, JSON.stringify(latest));
  }
});

test('decideReset: a re-run of an old edit leaves a review posted after that edit alone', () => {
  const latest = { state: 'failure', description: 'round 2: changes-requested', creator: 'github-actions[bot]', createdAt: '2026-12-14T12:00:00Z' };
  assert.equal(decideReset({ latest, trusted, at: '2026-12-14T11:00:00Z' }), null);
  assert.equal(decideReset({ latest, trusted, at: '2026-12-14T13:00:00Z' }).state, 'pending');
});
