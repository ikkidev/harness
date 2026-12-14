#!/usr/bin/env node
/* Removes an agent attribution footer from the PR body when the author is listed, so a review never
   fails on it and nobody edits it out by hand. Reads the live body (the event's copy may be stale).
   Never fails the job: any error is a NOTE and the body stays as it is. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { authorListed, parseAuthors, stripAttribution } from '../lib/attribution.mjs';

function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const pr = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request;
  if (!repo || !pr) return console.log('ignored: not a pull_request event');
  if (!authorListed(pr.user, parseAuthors(process.env.HARNESS_STRIP_AUTHORS))) {
    return console.log(`ignored: author ${pr.user?.login} is not listed`);
  }
  const read = () => execFileSync('gh', ['api', `repos/${repo}/pulls/${pr.number}`, '--jq', '.body // ""'], { encoding: 'utf8' }).replace(/\n$/, '');
  const live = read();
  const { body, changed } = stripAttribution(live);
  if (!changed) return console.log('no attribution footer');
  // Narrows the window for losing an edit made while this ran; that edit's own run strips it instead.
  if (read() !== live) return console.log('body changed while reading; left for the next run');
  execFileSync('gh', ['api', '-X', 'PATCH', `repos/${repo}/pulls/${pr.number}`, '--input', '-'],
    { input: JSON.stringify({ body }), stdio: ['pipe', 'ignore', 'pipe'] });
  console.log(`removed the attribution footer from #${pr.number}`);
}

try {
  main();
} catch (err) {
  console.log(`NOTE: attribution footer not removed: ${String(err.message).split('\n')[0]}`);
}
