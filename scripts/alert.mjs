// Opens (or adds to) a GitHub issue so problems with the bots reach a human.
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo node scripts/alert.mjs "<title>" <file-with-message | ->
import { readFile } from 'node:fs/promises';
const [title, file] = process.argv.slice(2);
const msg = (file && file !== '-' ? await readFile(file, 'utf8').catch(() => '') : process.argv[4] || '').trim();
if (!msg) { console.log('Nothing to report.'); process.exit(0); }
const api = (p, o = {}) => fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${p}`, {
  ...o, headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
}).then(r => r.json());
const run = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
const body = `${msg}\n\nRun: ${run}`;
const open = await api(`/issues?state=open&labels=bot-alert&per_page=50`);
const same = Array.isArray(open) && open.find(i => i.title === title);
if (same) { await api(`/issues/${same.number}/comments`, { method: 'POST', body: JSON.stringify({ body }) }); console.log('Commented on #' + same.number); }
else { const r = await api('/issues', { method: 'POST', body: JSON.stringify({ title, body, labels: ['bot-alert'] }) }); console.log('Opened #' + r.number); }
