// Suppo brand-info bot: opening hours, logo, phone and WhatsApp for every approved brand.
// One set of hours per brand (branches of a chain share hours), read from the brand's own website.
//
//   node scripts/update-brand-info.mjs <dataDir> <logoDir>
//
// Writes <dataDir>/brands.json and logo files into <logoDir>. Values that can't be found this time
// are kept from the previous brands.json, and scripts/brand-overrides.json (if present) wins over both.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { get, robots, clean, textLines, sleep, slug, log } from './lib.mjs';

const DATA = process.argv[2] || 'data';
const LOGOS = process.argv[3] || 'assets/logos';
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/* ---------- opening hours ---------- */
const DAY_RE = '(?:mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|weekdays?|weekends?|public\\s+holidays?)';
const SEP_RE = '(?:\\s*(?:-|–|—|to|till|until|through|&|and|,|/)\\s*)';
const TIME_RE = '(?:\\d{1,2}(?:[:h.]\\d{2})?\\s*(?:am|pm|a\\.m\\.|p\\.m\\.)?|noon|midday)';
const RANGE_RE = `(${TIME_RE})\\s*(?:-|–|—|to|till|until)\\s*(${TIME_RE})`;
const dayIdx = t => {
  t = t.toLowerCase();
  if (t.startsWith('weekday')) return [0, 1, 2, 3, 4];
  if (t.startsWith('weekend')) return [5, 6];
  if (t.startsWith('public')) return [];
  return [DAYS.findIndex(d => t.startsWith(d))];
};
function parseTime(s, ref) {
  s = s.toLowerCase().replace(/\s+/g, '').replace(/\./g, (m, i, str) => /\d\.\d/.test(str.slice(i - 1, i + 2)) ? ':' : '');
  if (s === 'noon' || s === 'midday') return 12 * 60;
  const m = s.match(/^(\d{1,2})(?:[:h](\d{2}))?(am|pm)?$/); if (!m) return null;
  let h = +m[1]; const min = +(m[2] || 0);
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  if (!m[3] && ref != null && h * 60 + min <= ref && h < 12) h += 12;  // "9 - 5" means 17:00
  return h > 24 || min > 59 ? null : h * 60 + min;
}
const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
function daysFrom(expr) {
  const toks = [...expr.matchAll(new RegExp(`${DAY_RE}|-|–|—|\\bto\\b|till|until|through`, 'gi'))].map(m => m[0]);
  const out = new Set(); let prev = null, range = false;
  for (const t of toks) {
    if (/^(-|–|—|to|till|until|through)$/i.test(t)) { range = true; continue; }
    const ids = dayIdx(t);
    if (range && prev != null && ids.length === 1) { for (let i = prev; i !== ids[0]; i = (i + 1) % 7) out.add(i); }
    ids.forEach(i => out.add(i)); prev = ids.length === 1 ? ids[0] : prev; range = false;
  }
  return [...out];
}
export function parseHours(lines) {
  // merge "Monday - Friday" + next line "08:00 - 17:00"
  const L = [];
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i], b = lines[i + 1] || '';
    const hasDay = new RegExp(DAY_RE, 'i').test(a), hasTime = new RegExp(RANGE_RE, 'i').test(a) || /closed/i.test(a);
    const bDay = new RegExp(DAY_RE, 'i').test(b), bTime = new RegExp(RANGE_RE, 'i').test(b) || /^closed/i.test(b);
    if (hasDay && !hasTime && bTime && !bDay) { L.push(a + ' ' + b); i++; } else L.push(a);
  }
  const blocks = []; let cur = null;
  const seg = new RegExp(`(${DAY_RE}(?:${SEP_RE}${DAY_RE})*)\\s*(?:[:\\-–|]|\\(.*?\\))?\\s*(?:${RANGE_RE}|(closed))`, 'gi');
  L.forEach((line, i) => {
    let found = false;
    for (const m of line.matchAll(seg)) {
      const ds = daysFrom(m[1]); if (!ds.length) continue;
      let span = null;
      if (!m[4]) { const o = parseTime(m[2]), c = parseTime(m[3], o); if (o == null || c == null || c <= o) continue; span = [hhmm(o), hhmm(c)]; }
      if (!cur || i - cur.last > 3) blocks.push(cur = { week: {}, text: [], last: i });
      ds.forEach(d => { if (!(DAYS[d] in cur.week)) cur.week[DAYS[d]] = span ? [span] : []; });
      cur.last = i; found = true;
    }
    if (found) cur.text.push(line.slice(0, 120));
  });
  const good = blocks.filter(b => Object.keys(b.week).length >= 3)
    .sort((a, b) => Object.keys(b.week).length - Object.keys(a.week).length);
  return good[0] || null;
}
function hoursFromLd(html) {
  for (const [, raw] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let d; try { d = JSON.parse(raw.trim()); } catch { continue; }
    const stack = [d];
    while (stack.length) {
      const n = stack.pop(); if (!n || typeof n !== 'object') continue;
      if (Array.isArray(n)) { stack.push(...n); continue; }
      if (n['@graph']) stack.push(n['@graph']);
      const spec = [].concat(n.openingHoursSpecification || []);
      if (spec.length) {
        const week = {};
        for (const s of spec) for (const day of [].concat(s.dayOfWeek || [])) {
          const i = DAYS.findIndex(x => String(day).toLowerCase().replace(/.*\//, '').startsWith(x));
          if (i >= 0 && s.opens && s.closes) (week[DAYS[i]] ||= []).push([s.opens.slice(0, 5), s.closes.slice(0, 5)]);
        }
        if (Object.keys(week).length >= 3) return { week, text: ['schema.org openingHoursSpecification'] };
      }
      if (n.openingHours) {
        const lines = [].concat(n.openingHours).map(s => String(s).replace(/\bMo\b/g, 'Mon').replace(/\bTu\b/g, 'Tue').replace(/\bWe\b/g, 'Wed')
          .replace(/\bTh\b/g, 'Thu').replace(/\bFr\b/g, 'Fri').replace(/\bSa\b/g, 'Sat').replace(/\bSu\b/g, 'Sun'));
        const p = parseHours(lines); if (p) return p;
      }
    }
  }
  return null;
}

/* ---------- logo, phone, WhatsApp ---------- */
function logoCandidates(html, base) {
  const out = [];
  const header = (html.match(/<header[\s\S]*?<\/header>/i) || [''])[0];
  for (const src of [header, html]) {
    for (const [tag] of src.matchAll(/<img\b[^>]*>/gi)) {
      if (!/logo/i.test(tag)) continue;
      const u = (tag.match(/\b(?:data-src|src)=["']([^"']+)["']/i) || [])[1];
      const set = (tag.match(/\bsrcset=["']([^"']+)["']/i) || [])[1];
      const best = set ? set.split(',').map(s => s.trim().split(/\s+/)).sort((a, b) => parseInt(b[1]) - parseInt(a[1]))[0]?.[0] : null;
      for (const c of [best, u]) if (c && !c.startsWith('data:')) out.push(new URL(c.replace(/&amp;/g, '&'), base + '/').href);
    }
  }
  for (const re of [/<link[^>]+rel=["'][^"']*apple-touch-icon[^"']*["'][^>]*>/gi, /<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]*>/gi])
    for (const [tag] of html.matchAll(re)) { const u = (tag.match(/href=["']([^"']+)/i) || [])[1]; if (u) out.push(new URL(u, base + '/').href); }
  return [...new Set(out)];
}
const phones = text => [...new Set([...text.matchAll(/(?:\+27|\b0)\s?\(?\d{2}\)?[\s-]?\d{3}[\s-]?\d{4}\b/g).map(m => m[0].replace(/[^\d+]/g, '').replace(/^0/, '+27'))])];

/* ---------- run ---------- */
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
const fallbacks = JSON.parse(await readFile(new URL('./brand-fallbacks.json', import.meta.url), 'utf8').catch(() => '{}'));
const overrides = JSON.parse(await readFile(new URL('./brand-overrides.json', import.meta.url), 'utf8').catch(() => '{}'));
const prev = JSON.parse(await readFile(path.join(DATA, 'brands.json'), 'utf8').catch(() => '{"brands":{}}'));
await mkdir(LOGOS, { recursive: true }); await mkdir(DATA, { recursive: true });
const result = { updated: new Date().toISOString(), brands: {} };

for (const [name, sites] of Object.entries(sources)) {
  if (name.startsWith('_')) continue;
  log(`\n▸ ${name}`);
  const info = { site: null, logo: null, phone: null, whatsapp: null, hours: null, hoursText: null, hoursPage: null };
  for (const cand of sites) {
    const home = await get(cand, { timeout: 25000 });
    if (!home.ok || typeof home.body !== 'string') { log(`    ${cand}: ${home.status || home.error}`); continue; }
    const base = new URL(home.url).origin; info.site = base;
    const rb = await robots(base);
    // homepage + likely contact / store pages on the same site
    const links = [...home.body.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)]
      .map(m => ({ u: (() => { try { return new URL(m[1].replace(/&amp;/g, '&'), base + '/'); } catch { return null; } })(), t: clean(m[2]) }))
      .filter(l => l.u && l.u.origin === base && /contact|store|location|branch|find|visit|hours|trading|about/i.test(l.u.pathname + ' ' + l.t) && rb.allowed(l.u.pathname))
      .map(l => l.u.href.split('#')[0]);
    const extra = ['/contact', '/contact-us', '/stores', '/our-stores', '/store-locator', '/locations', '/pages/contact', '/Pages/Contact-Us.asp'].map(p => base + p);
    const pages = [home.url, ...new Set([...links, ...extra])].slice(0, 12);
    let allText = '';
    for (const pg of pages) {
      const r = pg === home.url ? home : await get(pg, { timeout: 20000 });
      if (!r.ok || typeof r.body !== 'string') continue;
      if (pg !== home.url) await sleep(300);
      const lines = textLines(r.body); allText += '\n' + lines.join('\n');
      const h = hoursFromLd(r.body) || parseHours(lines);
      if (h && (!info.hours || Object.keys(h.week).length > Object.keys(info.hours).length)) {
        info.hours = h.week; info.hoursText = h.text.slice(0, 8); info.hoursPage = pg;
      }
      if (!info.whatsapp) { const w = r.body.match(/(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=)(\+?\d{9,13})/i); if (w) info.whatsapp = '+' + w[1].replace(/^\+/, ''); }
      if (!info.phone) { const t = r.body.match(/href=["']tel:([^"']+)/i); if (t) info.phone = t[1].replace(/[^\d+]/g, '').replace(/^0/, '+27'); }
    }
    if (!info.phone) info.phone = phones(allText)[0] || null;
    if (!info.hours) {                       // show what the site says about hours so a reader can be added
      const hint = allText.split('\n').filter(l => /(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b.*\d/i.test(l) || /trading|opening|hours/i.test(l)).slice(0, 12);
      log('    no hours found; lines mentioning days/hours:'); hint.forEach(l => log('      | ' + l.slice(0, 140)));
    }
    // logo: first candidate that is a real image
    for (const u of logoCandidates(home.body, base)) {
      const r = await get(u, { binary: true, timeout: 20000 });
      if (!r.ok || !/image\//.test(r.type) || r.body.length < 300 || r.body.length > 400000) continue;
      const ext = /svg/.test(r.type) ? 'svg' : /png/.test(r.type) ? 'png' : /webp/.test(r.type) ? 'webp' : /jpe?g/.test(r.type) ? 'jpg' : /icon/.test(r.type) ? 'ico' : null;
      if (!ext || ext === 'ico') continue;
      const file = `${slug(name)}.${ext}`;
      await writeFile(path.join(LOGOS, file), r.body);
      info.logo = `${path.basename(LOGOS) === 'logos' ? 'assets/logos' : LOGOS}/${file}`; info.logoSource = u;
      break;
    }
    break;
  }
  const old = prev.brands?.[name] || {};
  const merged = { ...info };
  for (const k of Object.keys(info)) if (merged[k] == null && old[k] != null) merged[k] = old[k];   // keep last known
  for (const [k, v] of Object.entries(fallbacks[name] || {})) if (merged[k] == null) merged[k] = v;   // hand-found, only if still missing
  if (fallbacks[name]?.hours && merged.hours === fallbacks[name].hours) merged.hoursPage = fallbacks[name].hoursPage;
  Object.assign(merged, overrides[name] || {});
  result.brands[name] = merged;
  log(`    site ${merged.site || '–'} | phone ${merged.phone || '–'} | whatsapp ${merged.whatsapp || '–'} | logo ${merged.logo || '–'}`);
  log(`    hours ${merged.hours ? JSON.stringify(merged.hours) : '–'}${merged.hoursPage ? ' from ' + merged.hoursPage : ''}`);
  (merged.hoursText || []).forEach(t => log('      » ' + t));
}

await writeFile(path.join(DATA, 'brands.json'), JSON.stringify(result, null, 1) + '\n');
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = Object.entries(result.brands).map(([n, b]) => `| ${n} | ${b.hours ? Object.keys(b.hours).length + ' days' : '–'} | ${b.phone || '–'} | ${b.logo ? '✓' : '–'} |`).join('\n');
  await writeFile(process.env.GITHUB_STEP_SUMMARY, `### Suppo brand info\n\n| Brand | Hours | Phone | Logo |\n|---|---|---|---|\n${rows}\n`, { flag: 'a' });
}
