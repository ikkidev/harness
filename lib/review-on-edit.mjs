import { needsHuman } from './review-comment.mjs';

/* A body-only fix after a review asked for changes: the head is the same, so the review routine (which
   reviews each head once) would never look again. Turning the bot's round failure into pending asks it to. */

/* A body edit, or a PR marked ready: a consumer that skips drafts never saw the edits made meanwhile. */
export function bodyEdit(payload) {
  const pr = payload?.pull_request;
  const edited = payload?.action === 'edited' && Boolean(payload.changes?.body);
  if (!pr || !(edited || payload.action === 'ready_for_review')) return null;
  return { number: pr.number, sha: pr.head.sha, why: edited ? 'body edited' : 'marked ready', at: pr.updated_at ?? null };
}

const ROUND_FAILURE = /^round ([1-9]\d*): changes-requested$/;

/* Only a trusted bot round failure; approvals, carried reviews and placeholders are never touched, and
   neither is a round that already went to a human (needs-human). */
export function decideReset({ latest, trusted, why = 'body edited', at = null }) {
  if (!latest || latest.state !== 'failure' || !trusted.has(latest.creator)) return null;
  // A re-run replays the old event: a review posted after that edit is newer than it, so it stands.
  if (at && latest.createdAt && Date.parse(latest.createdAt) > Date.parse(at)) return null;
  const m = ROUND_FAILURE.exec(latest.description);
  if (!m || needsHuman({ verdict: 'changes-requested', round: Number(m[1]) })) return null;
  return { state: 'pending', description: `${why} after round ${m[1]}; re-review needed` };
}
