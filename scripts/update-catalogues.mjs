// Suppo catalogue bot.
// For every approved brand it tries the websites in scripts/sources.json, works out
// how the shop exposes its products (Shopify, WooCommerce, or plain product pages
// with schema.org data) and writes one small JSON file per brand to OUT_DIR.
// No API keys, no database: it runs on a schedule (GitHub Actions) and overwrites
// the previous files, so the app always reads the latest copy.
//
//   node scripts/update-catalogues.mjs [outDir] [previousDir]
//
// previousDir (optional) holds the last published files. If a site fails or suddenly
// returns far fewer products, the previous file is kept so the app never goes blank.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { productType, matchKey } from './normalise.mjs';

const OUT = process.argv[2] || 'catalogue-out';
const PREV = process.argv[3] || null;
const UA = 'SuppoCatalogBot/0.1 (store finder; reads public product listings once a day)';
const MAX_PRODUCTS = 4000;        // per brand, safety cap
const MAX_PAGE_FETCHES = 400;     // product pages read in the sitemap fallback
const DELAY_MS = 350;             // pause between requests to the same site

const sleep = ms => new Promise(r => setTimeout(r, ms));
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const log = (...a) => console.log(...a);

async function get(url, { json = false, timeout = 20000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: json ? 'application/json' : 'text/html,application/xml;q=0.9,*/*;q=0.8' }, redirect: 'follow', signal: ctl.signal });
    if (!r.ok) return { ok: false, status: r.status, url: r.url };
    const body = json ? await r.json().catch(() => null) : await r.text();
    return { ok: body != null, status: r.status, url: r.url, body };
  } catch (e) {
    return { ok: false, status: 0, error: e.cause?.code || e.name || String(e) };
  } finally { clearTimeout(t); }
}

/* ---------- robots.txt (respect Disallow for * and our bot) ---------- */
async function robots(base) {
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

const num = v => { const n = parseFloat(String(v ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null; };
const ENT = { amp: '&', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', reg: '®', trade: '™', copy: '©' };
const clean = s => String(s ?? '').replace(/<[^>]+>/g, '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
  .replace(/\s+/g, ' ').trim();
// first real category, skipping promo/housekeeping ones
const JUNK_CAT = /sale|special|black friday|deal|promo|clearance|brands?$|uncategori|new arrivals?|best ?sellers?|featured|all products|shop/i;
const pickCat = names => clean(names.map(clean).find(n => n && !JUNK_CAT.test(n)) || '');

/* ---------- Shopify ---------- */
async function shopify(base, rb) {
  if (!rb.allowed('/products.json')) return null;
  const first = await get(base + '/products.json?limit=250&page=1', { json: true });
  if (!first.ok || !Array.isArray(first.body?.products)) return null;
  const out = []; let page = 1, batch = first.body.products;
  while (batch.length && out.length < MAX_PRODUCTS) {
    for (const p of batch) {
      const vs = (p.variants || []).filter(v => num(v.price));
      if (!vs.length) continue;
      const prices = vs.map(v => num(v.price));
      const avail = vs.filter(v => v.available !== false);
      const was = Math.max(0, ...vs.map(v => num(v.compare_at_price) || 0));
      let img = p.images?.[0]?.src || null;
      if (img) img += (img.includes('?') ? '&' : '?') + 'width=160';
      out.push({
        name: clean(p.title), brand: clean(p.vendor), cat: pickCat([p.product_type, ...(p.tags || [])]),
        price: Math.min(...prices), max: Math.max(...prices), was: was > Math.min(...prices) ? was : null,
        stock: avail.length > 0, url: base + '/products/' + p.handle, img,
      });
    }
    page++; if (batch.length < 250) break;
    await sleep(DELAY_MS);
    const r = await get(base + `/products.json?limit=250&page=${page}`, { json: true });
    batch = r.ok && Array.isArray(r.body?.products) ? r.body.products : [];
  }
  return { platform: 'shopify', products: out };
}

/* ---------- WooCommerce (public Store API) ---------- */
async function woo(base, rb) {
  const ep = '/wp-json/wc/store/v1/products';
  if (!rb.allowed(ep)) return null;
  const out = [];
  for (let page = 1; page <= 60 && out.length < MAX_PRODUCTS; page++) {
    const r = await get(`${base}${ep}?per_page=100&page=${page}`, { json: true });
    if (!r.ok || !Array.isArray(r.body)) { if (page === 1) return null; break; }
    for (const p of r.body) {
      const pr = p.prices || {}; const d = 10 ** (pr.currency_minor_unit ?? 2);
      const price = num(pr.price) != null ? num(pr.price) / d : null;
      if (!price) continue;
      const lo = pr.price_range ? num(pr.price_range.min_amount) / d : price;
      const hi = pr.price_range ? num(pr.price_range.max_amount) / d : price;
      const reg = num(pr.regular_price) != null ? num(pr.regular_price) / d : null;
      out.push({
        name: clean(p.name), brand: clean((p.brands || [])[0]?.name), cat: pickCat((p.categories || []).map(c => c.name)),
        price: lo || price, max: hi || price, was: reg && reg > price ? reg : null,
        stock: p.is_in_stock !== false, url: p.permalink, img: p.images?.[0]?.thumbnail || p.images?.[0]?.src || null,
      });
    }
    if (r.body.length < 100) break;
    await sleep(DELAY_MS);
  }
  return out.length ? { platform: 'woocommerce', products: out } : null;
}

/* ---------- Magento 2 (public storefront GraphQL) ---------- */
async function magento(base, rb) {
  if (!rb.allowed('/graphql')) return null;
  const fields = `total_count page_info{total_pages} items{ name url_key url_suffix canonical_url stock_status
    small_image{url} categories{name} price_range{ minimum_price{ regular_price{value} final_price{value} } maximum_price{ final_price{value} } } }`;
  const filters = ['filter:{price:{from:"0.01"}}', 'search:"a"', 'filter:{name:{match:"a"}}'];
  for (const f of filters) {
    const out = [];
    for (let page = 1; page <= 60 && out.length < MAX_PRODUCTS; page++) {
      const q = `{products(${f},pageSize:100,currentPage:${page}){${fields}}}`;
      const r = await get(`${base}/graphql?query=${encodeURIComponent(q)}`, { json: true, timeout: 30000 });
      const d = r.ok && r.body?.data?.products;
      if (!d?.items) break;
      for (const p of d.items) {
        const mn = p.price_range?.minimum_price, price = num(mn?.final_price?.value); if (!price) continue;
        const reg = num(mn?.regular_price?.value), hi = num(p.price_range?.maximum_price?.final_price?.value);
        out.push({
          name: clean(p.name), brand: '', cat: pickCat((p.categories || []).map(c => c.name).reverse()),
          price, max: hi || price, was: reg && reg > price ? reg : null, stock: p.stock_status !== 'OUT_OF_STOCK',
          url: p.canonical_url ? new URL(p.canonical_url, base + '/').href : `${base}/${p.url_key}${p.url_suffix ?? '.html'}`,
          img: p.small_image?.url || null,
        });
      }
      if (page >= (d.page_info?.total_pages || 1)) break;
      await sleep(DELAY_MS);
    }
    if (out.length) return { platform: 'magento', products: out };
  }
  return null;
}

/* ---------- Server-rendered listing pages (e.g. Supplement World /all-products, Magento 1) ---------- */
async function listing(base, rb) {
  const path0 = '/all-products';
  if (!rb.allowed(path0)) return null;
  const byUrl = new Map();
  for (let page = 1; page <= 80 && byUrl.size < MAX_PRODUCTS; page++) {
    const r = await get(`${base}${path0}${page > 1 ? '?p=' + page : ''}`, { timeout: 30000 });
    if (!r.ok || typeof r.body !== 'string') break;
    const before = byUrl.size;
    // each card: product-image link (url, title, img) … product-price-ID … stock text
    const cards = r.body.split(/<a\s+href="(?=[^"]+"\s+title="[^"]*"\s+class="product-image")/).slice(1);
    for (const c of cards) {
      const url = c.slice(0, c.indexOf('"'));
      const name = clean((c.match(/title="([^"]*)"/) || [])[1]);
      const img = (c.match(/<img[^>]+src="([^"]+)"/) || [])[1] || null;
      const all = [...c.slice(0, 6000).matchAll(/R\s?([\d,]+\.\d{2})/g)].map(m => num(m[1]));
      const oldP = num((c.match(/old-price[^>]*>[\s\S]{0,200}?R\s?([\d,]+\.\d{2})/) || [])[1]);
      const price = num((c.match(/(?:special-price|product-price-\d+)[^>]*>[\s\S]{0,200}?R\s?([\d,]+\.\d{2})/) || [])[1]) || all[0];
      if (!name || !price || byUrl.has(url)) continue;
      const stockTxt = (c.match(/data-sw-stock-id[^>]*>([^<]*)/) || [])[1] || '';
      byUrl.set(url, { name, brand: '', cat: '', price, max: price, was: oldP && oldP > price ? oldP : null,
        from: /sw-price-from|>\s*From\s*</i.test(c.slice(0, 6000)), stock: !/out of stock|sold out/i.test(stockTxt), url, img });
    }
    if (byUrl.size === before) break;                   // page added nothing new: past the last page
    await sleep(DELAY_MS);
  }
  const out = [...byUrl.values()].map(p => { const { from, ...rest } = p; return from ? { ...rest, max: -1 } : rest; });   // -1: has options, top price unknown
  return out.length ? { platform: 'listing pages', products: out } : null;
}

/* ---------- schema.org ItemList shops (e.g. Muscle Medz: Pages/Shop.asp with ItemList + category pages) ---------- */
function itemListUrls(html) {
  const out = [];
  for (const [, raw] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let d; try { d = JSON.parse(raw.trim()); } catch { continue; }
    const stack = [d];
    while (stack.length) {
      const n = stack.pop(); if (!n || typeof n !== 'object') continue;
      if (Array.isArray(n)) { stack.push(...n); continue; }
      if (n.mainEntity) stack.push(n.mainEntity);
      if ([].concat(n['@type']).includes('ItemList')) for (const e of [].concat(n.itemListElement || [])) if (e?.url) out.push({ url: e.url, name: clean(e.name) });
    }
  }
  return out;
}
function priceNear(html) {
  // product pages on these platforms print the price as text, e.g. "R 350.00" or "Price: R350"
  const body = html.slice(Math.max(0, html.search(/<body/i)));
  const cands = [...body.matchAll(/(?:class="[^"]*price[^"]*"[^>]*>|price[^<]{0,40}?)\s*(?:<[^>]+>\s*)*R\s?([\d ,]+(?:\.\d{2})?)/gi)].map(m => num(m[1].replace(/[ ,]/g, '')));
  return cands.find(Boolean) || null;
}
async function itemList(base, rb) {
  const shop = ['/Pages/Shop.asp', '/shop', '/products'].map(p => base + p);
  let first = null, shopUrl = null;
  for (const u of shop) { const r = await get(u); if (r.ok && itemListUrls(r.body).length) { first = r.body; shopUrl = u; break; } }
  if (!first) return null;
  const items = new Map(itemListUrls(first).map(i => [i.url, i]));
  // category/department pages listed on the shop page ("AllCats" data or cid links)
  const cids = new Set([...first.matchAll(/"ID":(\d+),"N":"[^"]*","SID":\d+,"C":"(?:Department|Category)"/g)].map(m => m[1]));
  [...first.matchAll(/[?&]cid=(\d+)/g)].forEach(m => cids.add(m[1]));
  for (const cid of [...cids].slice(0, 80)) {
    const r = await get(`${shopUrl}?cid=${cid}`); await sleep(DELAY_MS);
    if (r.ok) itemListUrls(r.body).forEach(i => items.set(i.url, i));
  }
  log(`    ${base}: ${items.size} products listed across ${cids.size} categories`);
  const out = []; let shown = 0;
  for (const it of [...items.values()].slice(0, MAX_PAGE_FETCHES)) {
    if (!rb.allowed(new URL(it.url).pathname)) continue;
    const r = await get(it.url); await sleep(DELAY_MS);
    if (!r.ok) continue;
    const ld = productFromLd(r.body, it.url);
    const price = ld?.price || priceNear(r.body);
    if (!price && shown < 2) {                  // show what a product page looks like around "price", to fix the reader
      shown++;
      const b = r.body.slice(Math.max(0, r.body.search(/<body/i)));
      log(`    no price found on ${it.url}; snippets:`);
      [...b.matchAll(/price|R\s?\d{2,5}/gi)].slice(0, 6).forEach(m => log('      | ' + b.slice(Math.max(0, m.index - 150), m.index + 200).replace(/\s+/g, ' ')));
    }
    if (!price) continue;
    const img = ld?.img || (r.body.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i) || [])[1] || null;
    out.push({ name: it.name || ld?.name, brand: ld?.brand || '', cat: ld?.cat || '', price, max: price, was: null,
      stock: ld ? ld.stock : !/out of stock|sold out/i.test(r.body), url: it.url, img });
  }
  return out.length ? { platform: 'item list + product pages', products: out } : null;
}

/* ---------- Plain JS data file (e.g. Doorman: js/products.js with DNC.products = [...]) ---------- */
// Read as text and converted to JSON; the site's code is never executed.
async function jsData(base, rb) {
  const home = await get(base + '/shop.html'); const page = home.ok ? home.body : '';
  const files = [...String(page).matchAll(/<script[^>]+src=["']([^"']*products?[^"']*\.js[^"']*)/gi)].map(m => new URL(m[1], base + '/').href);
  for (const f of files) {
    if (!rb.allowed(new URL(f).pathname)) continue;
    const r = await get(f); if (!r.ok) continue;
    const m = r.body.match(/products\s*=\s*(\[[\s\S]*?\])\s*;/); if (!m) continue;
    const asset = (r.body.match(/ASSET\s*=\s*["']([^"']+)/) || [])[1] || '';
    let arr;
    try {
      arr = JSON.parse(m[1]
        .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')      // bare keys → "keys"
        .replace(/,\s*([}\]])/g, '$1'));                              // trailing commas
    } catch (e) { log(`    ${f}: could not parse product data (${e.message})`); continue; }
    const out = arr.filter(p => p && p.name && num(p.price)).map(p => ({
      name: clean(p.name), brand: clean(p.brand), cat: pickCat([p.category]), price: num(p.price), max: num(p.price),
      was: num(p.was || p.regular_price || p.compare_at), stock: p.inStock !== false && p.stock !== 0 && p.available !== false,
      id: p.id, url: `${base}/product.html?id=${encodeURIComponent(p.id || '')}`,
      img: p.image ? new URL(asset + p.image, base + '/').href : null,
    }));
    if (!out.length) continue;
    // Live price and stock per product, if the site has a product API (/api/products/<id>)
    let live = 0, fails = 0;
    for (const p of out) {
      if (!p.id || fails >= 3 || !rb.allowed('/api/products/')) break;
      const r = await get(`${base}/api/products/${encodeURIComponent(p.id)}`, { json: true, timeout: 12000 });
      await sleep(150);
      const d = r.ok && (r.body?.product ?? r.body?.data?.product ?? r.body?.data ?? r.body);
      if (!d || typeof d !== 'object') { fails++; continue; }
      fails = 0; live++;
      const vs = Array.isArray(d.variants) ? d.variants : [];
      const prices = vs.map(v => v.price_cents != null ? v.price_cents / 100 : num(v.price)).filter(Boolean);
      if (prices.length) { p.price = Math.min(...prices); p.max = Math.max(...prices); }
      else if (num(d.price)) p.price = p.max = num(d.price);
      if (vs.length) p.stock = vs.some(v => Number(v.available) > 0 || v.available === true);
      else if (d.available != null || d.in_stock != null || d.stock != null) p.stock = Number(d.available ?? d.in_stock ?? d.stock) > 0 || d.in_stock === true;
    }
    log(`    ${base}: live price/stock for ${live} of ${out.length} products`);
    out.forEach(p => delete p.id);
    return { platform: live ? 'site data + live API' : 'site data file', products: out };
  }
  return null;
}

/* ---------- Fallback: sitemap + schema.org Product on each page ---------- */
async function sitemapUrls(base, rb) {
  const seen = new Set(), urls = new Set();
  const queue = [...new Set([...rb.sitemaps, base + '/sitemap.xml', base + '/sitemap_index.xml'])];
  while (queue.length && seen.size < 30) {
    const sm = queue.shift(); if (seen.has(sm)) continue; seen.add(sm);
    const r = await get(sm, { timeout: 15000 }); if (!r.ok || typeof r.body !== 'string') continue;
    for (const [, loc] of r.body.matchAll(/<loc>\s*(?:<!\[CDATA\[)?([^<\]]+?)(?:\]\]>)?\s*<\/loc>/g)) {
      if (/\.xml(\?|$)/i.test(loc)) { if (/product|sitemap_index|sitemap\.xml/i.test(loc)) queue.push(loc); }
      else if (/\/(product|products|product-page|shop|p|item)\//i.test(loc) && rb.allowed(new URL(loc).pathname)) urls.add(loc);
    }
  }
  if (!urls.size) {                                   // e.g. Magento: products live at /name.html
    for (const sm of seen) {
      const r = await get(sm, { timeout: 15000 }); if (!r.ok || typeof r.body !== 'string') continue;
      for (const [, loc] of r.body.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g))
        if (/\.html?$/i.test(loc) && rb.allowed(new URL(loc).pathname)) urls.add(loc);
    }
  }
  return [...urls];
}
function productFromLd(html, url) {
  for (const [, raw] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(raw.trim()); } catch { continue; }
    const stack = [data];
    while (stack.length) {
      const n = stack.pop(); if (!n || typeof n !== 'object') continue;
      if (Array.isArray(n)) { stack.push(...n); continue; }
      if (n['@graph']) stack.push(n['@graph']);
      const type = [].concat(n['@type'] || []);
      if (type.includes('Product') || type.includes('ProductGroup')) {
        const offers = [].concat(n.offers || [], ...[].concat(n.hasVariant || []).map(v => v.offers || [])).flatMap(o => o?.offers ? [].concat(o.offers) : [o]);
        const prices = offers.flatMap(o => [num(o?.price), num(o?.lowPrice), num(o?.highPrice)]).filter(Boolean);
        if (!prices.length) continue;
        const stock = offers.some(o => !/OutOfStock|SoldOut|Discontinued/i.test(String(o?.availability || '')));
        const img = [].concat(n.image || [])[0];
        return {
          name: clean(n.name), brand: clean(n.brand?.name || n.brand), cat: clean(n.category),
          price: Math.min(...prices), max: Math.max(...prices), was: null, stock, url,
          img: typeof img === 'string' ? img : img?.url || null,
        };
      }
    }
  }
  return null;
}
async function pages(base, rb) {
  const urls = (await sitemapUrls(base, rb)).slice(0, MAX_PAGE_FETCHES);
  log(`    ${base}: sitemap gave ${urls.length} candidate product pages${urls[0] ? ' e.g. ' + urls[0] : ''}`);
  if (!urls.length) return null;
  const out = [];
  for (const u of urls) {
    const r = await get(u, { timeout: 15000 });
    if (r.ok && typeof r.body === 'string') { const p = productFromLd(r.body, u); if (p?.name) out.push(p); }
    await sleep(DELAY_MS);
    if (out.length === 0 && urls.indexOf(u) >= 15) break;   // first 15 pages had no product data: give up
  }
  return out.length ? { platform: 'product pages', products: out } : null;
}

/* ---------- what a site is, when we can't read it (shown in the run log) ---------- */
function hints(html) {
  if (typeof html !== 'string') return 'no html';
  const title = clean((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]).slice(0, 70);
  const gen = (html.match(/<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)/i) || [])[1];
  const tells = { wix: /wixstatic|wix\.com/i, squarespace: /squarespace/i, magento: /\/static\/version\d|Magento_|mage-init/i, shopify: /cdn\.shopify/i,
    woocommerce: /woocommerce/i, wordpress: /wp-content/i, opencart: /route=product/i, prestashop: /prestashop/i, bigcommerce: /bigcommerce/i,
    takealot: /takealot\.com/i, 'parked/for sale': /domain (is )?for sale|parked|buy this domain/i, prices: /R\s?\d{2,5}[.,]\d{2}/ };
  const found = Object.entries(tells).filter(([, re]) => re.test(html)).map(([k]) => k);
  const links = [...new Set([...html.matchAll(/<a[^>]+href=["'](\/[^"'#?]{2,80})/gi)].map(m => m[1]))].slice(0, 10);
  const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+)/gi)].map(m => m[1].replace(/^https?:\/\//, '').slice(0, 60)).slice(0, 6);
  const extra = ` | links: ${links.join(' ') || 'none'} | scripts: ${scripts.join(' ') || 'none'}`;
  const hosts = [...new Set([...html.matchAll(/<script[^>]+src=["']https?:\/\/([^/"']+)/gi)].map(m => m[1]))].slice(0, 6);
  return `title "${title}"${hosts.length ? ', scripts from ' + hosts.join(' ') : ''}${gen ? `, generator "${gen}"` : ''}${found.length ? ', signs: ' + found.join(' ') : ''}, ${html.length} bytes${extra}`;
}

/* ---------- run ---------- */
async function brand(name, candidates) {
  const tried = [];
  for (const cand of candidates) {
    const home = await get(cand, { timeout: 20000 });
    if (!home.ok) { tried.push(`${cand}: ${home.status || home.error}`); continue; }
    const base = new URL(home.url).origin;                // follow redirects (www, .com, etc.)
    const rb = await robots(base);
    for (const fn of [shopify, woo, magento, jsData, listing, itemList, pages]) {
      const res = await fn(base, rb).catch(e => { tried.push(`${base} ${fn.name}: ${e.message}`); return null; });
      if (res?.products.length) return { ...res, source: base, tried };
    }
    tried.push(`${base}: site loads but no readable product catalogue — ${hints(home.body)}`);
  }
  return { platform: null, products: [], source: null, tried };
}

function pack(name, res) {
  // compact rows: [name, productBrand, category, price, maxPrice (0 = single price, -1 = "from", top unknown), wasPrice|0, inStock 1/0, url, img]
  const seen = new Set();
  const rows = res.products
    .filter(p => p.name && p.price && !seen.has(p.url) && seen.add(p.url))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(p => [p.name, p.brand || '', p.cat || '', p.price, p.max > p.price || p.max === -1 ? p.max : 0, p.was || 0, p.stock ? 1 : 0, p.url, p.img || '']);
  return { brand: name, source: res.source, platform: res.platform, updated: new Date().toISOString(), count: rows.length, products: rows };
}

async function readJson(f) { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return null; } }

const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
await mkdir(OUT, { recursive: true });
const index = { updated: new Date().toISOString(), brands: {} };
const everything = [];   // for all.json (cross-store search)
const alerts = [];
const prevIndex = PREV ? await readJson(path.join(PREV, 'index.json')) : null;

for (const [name, candidates] of Object.entries(sources)) {
  if (name.startsWith('_')) continue;
  const file = slug(name) + '.json';
  log(`\n▸ ${name}`);
  const res = await brand(name, candidates);
  res.tried.forEach(t => log('   ', t));
  const fresh = pack(name, res);
  const prev = PREV ? await readJson(path.join(PREV, file)) : null;
  let status = 'ok', data = fresh;
  if (!fresh.count) {
    status = prev?.count ? 'stale' : 'none';
    data = prev?.count ? prev : null;
  } else if (prev?.count && fresh.count < prev.count * 0.5) {
    status = 'stale'; data = prev;                         // sudden big drop: likely a broken read, keep last good copy
    log(`    only ${fresh.count} products vs ${prev.count} last time; keeping previous copy`);
  }
  if (data) { await writeFile(path.join(OUT, file), JSON.stringify(data)); everything.push(data); }
  const was = prevIndex?.brands?.[name];
  if (status !== 'ok' && was?.status === 'ok') alerts.push(`${name}: catalogue could not be read this time (${status}); showing the last good copy from ${was.updated?.slice(0, 10) || 'before'}.`);
  if (status === 'stale' && was?.status === 'stale' && data?.updated && Date.now() - new Date(data.updated) > 7 * 864e5) alerts.push(`${name}: catalogue has been stale for over a week (last good ${data.updated.slice(0, 10)}).`);
  index.brands[name] = data
    ? { file, status, count: data.count, updated: data.updated, source: data.source, platform: data.platform }
    : { file: null, status, count: 0, updated: null, source: null, platform: null };
  log(`    → ${status}: ${data?.count || 0} products${data?.source ? ' from ' + data.source + ' (' + data.platform + ')' : ''}`);
}

await writeFile(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1));

// all.json: every product of every brand with a product type and a cross-store match key
// rows: [brandIdx, name, productBrand, category, price, max, was, inStock, url, img, type, key]
const allBrands = everything.map(d => d.brand);
const all = { updated: index.updated, brands: allBrands, types: [...new Set(['Other'])], rows: [] };
const typeIdx = t => { let i = all.types.indexOf(t); if (i < 0) { all.types.push(t); i = all.types.length - 1; } return i; };
everything.forEach((d, bi) => d.products.forEach(r => all.rows.push([bi, ...r.slice(0, 9), typeIdx(productType(r[0], r[2])), matchKey(r[0])])));
await writeFile(path.join(OUT, 'all.json'), JSON.stringify(all));
log(`all.json: ${all.rows.length} products, ${all.types.length} types`);
await writeFile('alerts.txt', alerts.join('\n'));
const ok = Object.values(index.brands).filter(b => b.count).length;
log(`\nDone: ${ok}/${Object.keys(index.brands).length} brands have a catalogue.`);
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = Object.entries(index.brands).map(([n, b]) => `| ${n} | ${b.status} | ${b.count} | ${b.platform || '–'} | ${b.source || '–'} |`).join('\n');
  await writeFile(process.env.GITHUB_STEP_SUMMARY, `### Suppo catalogues\n\n| Brand | Status | Products | Platform | Source |\n|---|---|---|---|---|\n${rows}\n`, { flag: 'a' });
}
