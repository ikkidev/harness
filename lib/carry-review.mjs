/* Whether a harness/review success still holds after the PR's head or base changed: the same changes keep
   it, different changes need a re-review. Pure: the bin script fetches statuses and fingerprints. */

export function carryEvent(payload) {
  const pr = payload?.pull_request;
  if (!pr) return null;
  if (payload.action === 'synchronize') {
    return { kind: 'sync', number: pr.number, before: payload.before, after: payload.after, base: pr.base.ref };
  }
  const fromBase = payload.action === 'edited' ? payload.changes?.base?.ref?.from : undefined;
  if (fromBase) return { kind: 'retarget', number: pr.number, head: pr.head.sha, fromBase, toBase: pr.base.ref };
  return null;
}

export const parseTrusted = (csv) => new Set(String(csv ?? '').split(',').map((s) => s.trim()).filter(Boolean));

const trustedSuccess = (prior, trusted) => Boolean(prior && prior.state === 'success' && trusted.has(prior.creator));
const short = (sha) => String(sha).slice(0, 7);
const reReview = (sha, prior) => `changes since ${short(sha)} (${prior.description}); re-review needed`;

/* The tier action's placeholder on a high-tier head is not a verdict; anything else on the new head is. */
const isPlaceholder = (status) => status.state === 'pending' && /^high tier/.test(status.description);
const isVerdict = (current) => Boolean(current) && !isPlaceholder(current);

/* A teammate's approval ("approved by <login>", posted by approve-review), read through any "carried from"
   prefixes. A bot round approval is not one: the bot reviews each new head itself. */
export function humanApproval(description) {
  const m = /^(?:carried from [0-9a-f]{7}(?: \(new changes\))?: )*(approved by [\w-]+(?:\[bot\])?)$/.exec(description ?? '');
  return m ? m[1] : null;
}

/* With keepApprovals a teammate's approval holds whatever the new head changes (Ikki, 2026-12-14): nobody,
   bot included, reviews the later commits. Not when they raise the PR to high tier: approving a copy fix
   is not approving money or auth code. */
const kept = (prior, trusted, keepApprovals) => keepApprovals && trustedSuccess(prior, trusted) && humanApproval(prior.description);

/* The tier rose to high between the approved head and the new one (descriptions "tier=<tier>"): true,
   false, or null when the new head has no tier (its tier run was cancelled or skipped on a draft), which
   carries nothing and leaves the head blocked. An unknown prior tier under a high new one counts as raised. */
export function tierRaised(priorTier, newTier) {
  if (!newTier) return null;
  return newTier === 'tier=high' && priorTier !== 'tier=high';
}

/* New head, same base. `current` is the new head's own harness/review: a verdict posted there while this
   job waited is newer than anything carried from the old head, so it is left alone. */
export function decideCarry({ prior, priorSha, beforeFp, afterFp, trusted, current = null, keepApprovals = false, raised = false }) {
  if (isVerdict(current) || !trustedSuccess(prior, trusted)) return { action: 'none' };
  const same = Boolean(beforeFp && afterFp && beforeFp === afterFp);
  // A teammate's approval is carried as itself, not as a growing chain that GitHub cuts at 140 characters.
  if (same) return { action: 'success', description: `carried from ${short(priorSha)}: ${humanApproval(prior.description) ?? prior.description}` };
  const approval = kept(prior, trusted, keepApprovals && raised !== true);
  if (approval && raised === null) return { action: 'none' };
  if (approval) return { action: 'success', description: `carried from ${short(priorSha)} (new changes): ${approval}` };
  if (!beforeFp || !afterFp) return { action: 'none' };
  return { action: 'failure', description: reReview(priorSha, prior) };
}

/* Same head, new base. The review already sits on this head, so doing nothing keeps it green: every
   doubt (a fingerprint git could not compute) must post failure instead. */
/* The review to carry from: the newest status on the PR's heads up to `before`, so a head skipped in a
   burst of pushes (its run cancelled) does not lose it. `shas` is the PR's commits, oldest first; null when
   `before` is not among them (a force push), so the caller reads `before` alone. */
export function priorVerdict(shas, before, statusOf) {
  const i = shas.indexOf(before);
  if (i < 0) return null;
  for (let j = i; j >= 0; j -= 1) {
    const status = statusOf(shas[j]);
    // Any status but the high-tier placeholder is the newest word on the review, a reset pending included.
    if (isVerdict(status)) return { sha: shas[j], status };
  }
  return null;
}

export function decideRetarget({ prior, priorSha, fromFp, toFp, trusted, keepApprovals = false }) {
  if (kept(prior, trusted, keepApprovals)) return { action: 'stands' };
  if (!trustedSuccess(prior, trusted)) return { action: 'none' };
  if (!fromFp || !toFp) return { action: 'failure', description: 'base changed and could not be compared; re-review needed' };
  if (fromFp === toFp) return { action: 'stands' };
  return { action: 'failure', description: reReview(priorSha, prior) };
}

/* Whether the PR's base changed after the review was posted (ISO times). The sync path compares both heads
   against today's base, which is the wrong question once the base moved since the review. */
export function baseChangedSince(baseChangeTimes, reviewedAt) {
  const at = Date.parse(reviewedAt ?? '');
  if (Number.isNaN(at)) return true;
  return baseChangeTimes.some((t) => Date.parse(t) > at);
}
