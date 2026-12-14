#!/usr/bin/env node
/* On a PR body edit, re-opens a bot review that asked for changes on this head (see lib/review-on-edit.mjs).
   Never fails the job: any error is a NOTE and the status stays as it is. */
import { readFileSync } from 'node:fs';
import { parseTrusted } from '../lib/carry-review.mjs';
import { latestStatus, postStatus } from '../lib/gh.mjs';
import { bodyEdit, decideReset } from '../lib/review-on-edit.mjs';

const CONTEXT = 'harness/review';

function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const ev = bodyEdit(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')));
  if (!repo || !ev) return console.log('ignored: not a body edit');
  const trusted = parseTrusted(process.env.HARNESS_TRUSTED_CREATORS);
  const latest = latestStatus(repo, ev.sha, CONTEXT);
  const d = decideReset({ latest, trusted, why: ev.why, at: ev.at });
  if (!d) return console.log('no bot review asking for changes on this head');
  // A newer verdict posted meanwhile (the next round) wins: read again just before writing.
  const now = latestStatus(repo, ev.sha, CONTEXT);
  if (now?.description !== latest.description || now?.state !== latest.state) return console.log('the review changed meanwhile; left alone');
  postStatus(repo, ev.sha, CONTEXT, d.state, d.description);
  console.log(`${CONTEXT} ${d.state} on ${ev.sha}: ${d.description}`);
}

try {
  main();
} catch (err) {
  console.log(`NOTE: review not re-opened: ${String(err.message).split('\n')[0]}`);
}
