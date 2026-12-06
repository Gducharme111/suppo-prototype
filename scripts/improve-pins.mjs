// Suppo pin bot: makes store pins more accurate using OpenStreetMap (free, no key).
//   node scripts/improve-pins.mjs data/stores.json
// For every store that isn't exact yet it tries, in order:
//   1. OpenStreetMap shops named like the brand, close to the current pin (Overpass API)
//   2. the shopping centre / mall named in the address (Nominatim)
//   3. the full street address (Nominatim)
// A new position is only used if it is more precise than the current one AND within a sane
// distance of it, and (for brand shops) no other branch of the same brand is closer.
// It never makes a pin less precise. Changes are logged.

import { readFile, writeFile } from 'node:fs/promises';
import { get, sleep, log } from './lib.mjs';

const FILE = process.argv[2] || 'data/stores.json';
const MAXKM = { 1: 3, 2: 8 };            // how far a pin may move, by current precision
const data = JSON.parse(await readFile(FILE, 'utf8'));
const stores = data.stores;

const km = (a, b) => {
  const r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lon - a.lon) * r;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const round = n => Math.round(n * 1e6) / 1e6;
const squash = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const esc = s => s.replace(/[\\"]/g, '\\$&');

// Overpass: shops/amenities whose name matches the brand, around the pin
async function osmBrand(store, radiusKm) {
  const words = store.brand.replace(/nutrition|supplements?/i, '').trim() || store.brand;
  const q = `[out:json][timeout:25];(nwr["name"~"${esc(words)}",i](around:${radiusKm * 1000},${store.lat},${store.lon});` +
            `nwr["brand"~"${esc(words)}",i](around:${radiusKm * 1000},${store.lat},${store.lon}););out center 20;`;
  for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
    const r = await get(`${host}?data=${encodeURIComponent(q)}`, { json: true, timeout: 40000 });
    if (r.ok && Array.isArray(r.body?.elements)) {
      return r.body.elements.map(e => ({ lat: e.lat ?? e.center?.lat, lon: e.lon ?? e.center?.lon, name: e.tags?.name, kind: 'osm-shop' }))
        .filter(e => e.lat != null && squash(e.name).includes(squash(store.brand)));
    }
    await sleep(2000);
  }
  return [];
}

// Nominatim: 1 request per second, as its usage policy asks
let lastNom = 0;
async function nominatim(q) {
  const wait = 1100 - (Date.now() - lastNom); if (wait > 0) await sleep(wait);
  lastNom = Date.now();
  const r = await get(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=za&limit=5&addressdetails=1&q=${encodeURIComponent(q)}`, { json: true, timeout: 20000, headers: { 'accept-language': 'en' } });
  return r.ok && Array.isArray(r.body) ? r.body : [];
}
const MALL_RE = /([A-Z][\w'’&.-]*(?:\s+[A-Z][\w'’&.-]*)*\s+(?:Mall|Shopping Centre|Shopping Center|Centre|Center|Square|Plaza|Corner|Crossing|Junction|Lifestyle Centre|Village|Galleria|Pavilion|Grove|Walk|Park))/;
// How precise a Nominatim hit is for this store, or null if it isn't the place we asked for.
//   the named mall itself, the brand's own shop, or a numbered street address → exact (0)
//   the street → 1;  anything else (another shop that happens to be in the mall, a suburb) → ignored / 2
const words = t => String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !/^(mall|shopping|centre|center|the|and|nutrition|supplements?|fitness|health|sports?|world|shop|store)$/.test(w));
function nomPrecision(hit, store, mall) {
  const cls = hit.category || hit.class, type = hit.type, name = hit.name || hit.display_name?.split(',')[0] || '';
  const nw = words(name);
  if (mall && (type === 'mall' || cls === 'building' || type === 'retail') && words(mall).length && words(mall).every(w => nw.includes(w))) return 0;
  const bw = words(store.brand);
  if (bw.length && bw.every(w => nw.includes(w)) && (cls === 'shop' || cls === 'amenity')) return 0;
  if (hit.address?.house_number && (cls === 'building' || cls === 'place')) return 0;
  if (cls === 'highway') return 1;
  if (cls === 'place' || cls === 'boundary') return 2;
  return null;
}

let changed = 0;
for (const s of stores) {
  if (s.precision === 0) continue;
  const lim = MAXKM[s.precision] || 3, here = { lat: s.lat, lon: s.lon };
  let best = null;

  // 1. a mapped shop of this brand nearby, that isn't closer to another branch of ours
  const shops = await osmBrand(s, lim);
  for (const c of shops) {
    const d = km(here, c);
    const rival = stores.some(o => o !== s && o.brand === s.brand && km(o, c) < d);
    if (!rival && d <= lim && (!best || d < best.d)) best = { ...c, d, precision: 0, how: `OSM shop "${c.name}"` };
  }
  await sleep(1000);

  // 2. the shopping centre named in the address, 3. the full address
  if (!best) {
    const mall = (s.address.match(MALL_RE) || [])[1];
    const town = s.address.split(',').slice(-2).join(',').replace(/\d{4}/, '').trim();
    const queries = [mall && `${mall}, ${town}`, s.address.replace(/^(shop|unit)\s+[\w-]+,?\s*/i, '').replace(/\(.*?\)/g, '')].filter(Boolean);
    for (const q of queries) {
      for (const h of await nominatim(q)) {
        const c = { lat: +h.lat, lon: +h.lon }, d = km(here, c), p = nomPrecision(h, s, mall);
        if (p != null && d <= lim && p < s.precision && (!best || p < best.precision || (p === best.precision && d < best.d)))
          best = { ...c, d, precision: p, how: `${h.category || h.class}/${h.type} "${(h.display_name || '').split(',').slice(0, 2).join(',')}"` };
      }
      if (best?.precision === 0) break;
    }
  }

  if (best && best.precision < s.precision) {
    log(`✓ ${s.brand} · ${s.name}: precision ${s.precision} → ${best.precision}, moved ${(best.d * 1000).toFixed(0)} m — ${best.how}`);
    Object.assign(s, { lat: round(best.lat), lon: round(best.lon), precision: best.precision, pinSource: best.how.slice(0, 90) });
    changed++;
  } else {
    log(`· ${s.brand} · ${s.name}: unchanged (precision ${s.precision})`);
  }
}

const txt = '{\n "_note": ' + JSON.stringify(data._note) + ',\n "stores": [\n' + stores.map(x => '  ' + JSON.stringify(x)).join(',\n') + '\n ]\n}\n';
await writeFile(FILE, txt);
const count = p => stores.filter(x => x.precision === p).length;
log(`\nImproved ${changed} pins. Now: ${count(0)} exact, ${count(1)} street-level, ${count(2)} suburb-level.`);
if (process.env.GITHUB_STEP_SUMMARY)
  await writeFile(process.env.GITHUB_STEP_SUMMARY, `### Suppo pins\nImproved ${changed}. Now ${count(0)} exact · ${count(1)} street · ${count(2)} suburb.\n`, { flag: 'a' });
