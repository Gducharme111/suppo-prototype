// Diagnostic helper (test branches only): prints raw snippets of pages so new site readers can be written.
// Usage: node probe.mjs "URL|regex" ...   → up to 3 windows around regex matches inside <body>
const UA = 'SuppoCatalogBot/0.1 (store finder; reads public product listings once a day)';
for (const arg of process.argv.slice(2)) {
  const i = arg.indexOf('|'), u = i < 0 ? arg : arg.slice(0, i), pat = i < 0 ? 'R\\s?\\d' : arg.slice(i + 1);
  try {
    const r = await fetch(u, { headers: { 'user-agent': UA } });
    const t = await r.text();
    const body = t.slice(Math.max(0, t.search(/<body/i)));
    console.log(`\n=== ${u} → ${r.status} ${t.length} bytes, body ${body.length}`);
    const re = new RegExp(pat, 'gi'); let m, n = 0, last = -1e9;
    while ((m = re.exec(body)) && n < 3) {
      if (m.index - last < 2500) continue;
      last = m.index; n++;
      console.log(`--- match ${n} @${m.index} ---\n` + body.slice(Math.max(0, m.index - 600), m.index + 1400).replace(/\s+/g, ' '));
    }
    const total = (body.match(new RegExp(pat, 'gi')) || []).length;
    console.log(`(total matches: ${total})`);
  } catch (e) { console.log(`\n=== ${u} → ERROR ${e.cause?.code || e.message}`); }
}
