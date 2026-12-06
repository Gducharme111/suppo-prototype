// Shared helpers for the Suppo bots.
export const UA = 'SuppoCatalogBot/0.1 (store finder; reads public store information)';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const log = (...a) => console.log(...a);

export async function get(url, { json = false, timeout = 20000, binary = false, headers = {} } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: json ? 'application/json' : '*/*', ...headers }, redirect: 'follow', signal: ctl.signal });
    if (!r.ok) return { ok: false, status: r.status, url: r.url };
    const body = binary ? Buffer.from(await r.arrayBuffer()) : json ? await r.json().catch(() => null) : await r.text();
    return { ok: body != null, status: r.status, url: r.url, body, type: r.headers.get('content-type') || '' };
  } catch (e) {
    return { ok: false, status: 0, error: e.cause?.code || e.name || String(e) };
  } finally { clearTimeout(t); }
}

const ENT = { amp: '&', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', reg: '®', trade: '™', copy: '©' };
export const decode = s => String(s ?? '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
export const clean = s => decode(String(s ?? '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

// Page → readable text with line breaks at block elements (for hours, phone numbers…)
export function textLines(html) {
  return decode(String(html)
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|td|th|h\d|section|article|footer|header|dt|dd|span)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

export async function robots(base) {
  const r = await get(base + '/robots.txt', { timeout: 10000 });
  const rules = [];
  if (!r.ok || typeof r.body !== 'string') return { allowed: () => true, sitemaps: [] };
  let applies = false; const sitemaps = [];
  for (const raw of r.body.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const [k, ...rest] = line.split(':'); const v = rest.join(':').trim(); const key = k.trim().toLowerCase();
    if (key === 'user-agent') applies = v === '*' || /suppo/i.test(v);
    else if (key === 'disallow' && applies && v) rules.push(v);
    else if (key === 'sitemap') sitemaps.push(v);
  }
  const allowed = p => !rules.some(rule => {
    const re = new RegExp('^' + rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    return re.test(p);
  });
  return { allowed, sitemaps };
}
