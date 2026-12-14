/* Attribution footers that coding agents append to a PR body ("Generated with Claude Code", a session
   link). Only a trailing block is removed, and only when it holds at least one footer line, so a body's
   real content is never touched. */
const FOOTER = [
  /^[\W_]*Generated (?:with|by) \[?Claude(?: Code)?\]?(?:\([^)]*\))?[\W_]*$/i,
  /^<?https?:\/\/claude\.(?:ai|com)\/code\/session_\w+>?$/,
  /^Claude-Session:\s*\S+$/,
  /^Co-Authored-By:\s*Claude\b[^<]*<noreply@anthropic\.com>$/i,
];
const FILLER = /^(?:-{3,}|\*{3,}|_{3,})?$/;

export function stripAttribution(body) {
  const text = String(body ?? '');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let end = lines.length;
  let found = false;
  while (end > 0) {
    const line = lines[end - 1].trim();
    if (FOOTER.some((re) => re.test(line))) found = true;
    else if (!FILLER.test(line)) break;
    end -= 1;
  }
  if (!found) return { body: text, changed: false };
  while (end > 0 && lines[end - 1].trim() === '') end -= 1;
  return { body: lines.slice(0, end).join(eol), changed: true };
}

export const parseAuthors = (csv) => new Set(String(csv ?? '').split(',').map((s) => s.trim()).filter(Boolean));

/* A GitHub user from an event payload against "login" or "app/<slug>" entries (gh's spelling for an App). */
export function authorListed(user, authors) {
  const login = String(user?.login ?? '');
  const app = login.endsWith('[bot]') ? `app/${login.slice(0, -'[bot]'.length)}` : null;
  return authors.has(login) || (app !== null && authors.has(app));
}
