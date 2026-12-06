// Diagnostic helper (test branches only): prints raw snippets of pages so new site readers can be written.
const UA = 'SuppoCatalogBot/0.1 (store finder; reads public product listings once a day)';
for (const u of process.argv.slice(2)) {
  try {
    const r = await fetch(u, { headers: { 'user-agent': UA } });
    const t = await r.text();
    console.log(`\n=== ${u} → ${r.status} ${r.headers.get('content-type')} ${t.length} bytes (final ${r.url})`);
    const i = Math.max(0, t.search(/R\s?\d{2,5}[.,]\d{2}|"price"|price/i) - 1500);
    console.log(t.slice(0, 1200).replace(/\s+/g, ' '));
    console.log('--- around first price ---');
    console.log(t.slice(i, i + 3500).replace(/\s+/g, ' '));
  } catch (e) { console.log(`\n=== ${u} → ERROR ${e.cause?.code || e.message}`); }
}
