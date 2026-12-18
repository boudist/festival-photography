// Pulls Daniel's public Flickr photos and writes the site's data files.
// Run: FLICKR_API_KEY=xxxx node scripts/fetch-flickr.mjs   (Node 18+, no dependencies)
//
// Output (all in site/data/):
//   index.json            totals, year + month counts, section list
//   pool.json             random 2,000 photos for the homepage, re-drawn on every run
//   years/YYYY.json       every photo taken that year, oldest first
//   sections/<slug>.json  every photo in a section, oldest first
// Each photo is [id, server, secret, "YYYY-MM-DD"]; the site builds image URLs from that.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';

const KEY = process.env.FLICKR_API_KEY;
if (!KEY) { console.error('Set FLICKR_API_KEY'); process.exit(1); }
const root = new URL('../', import.meta.url);
const cfg = JSON.parse(await readFile(new URL('sections.json', root)));
const USER = cfg.user_id;
const POOL_SIZE = 2000;
const exclude = new Set(cfg.exclude || []);

async function call(method, params, tries = 3) {
  const q = new URLSearchParams({ method, api_key: KEY, format: 'json', nojsoncallback: '1', ...params });
  try {
    const r = await fetch('https://api.flickr.com/services/rest/?' + q);
    const j = await r.json();
    if (j.stat !== 'ok') throw new Error(`${method}: ${j.message}`);
    return j;
  } catch (e) {
    if (tries > 1) { await new Promise(r => setTimeout(r, 3000)); return call(method, params, tries - 1); }
    throw e;
  }
}
// Walk every page of a paged Flickr call. `key` is 'photos' or 'photoset'.
async function all(method, params, key) {
  const out = [];
  for (let page = 1, pages = 1; page <= pages; page++) {
    const j = await call(method, { ...params, extras: 'date_taken,media,tags', per_page: '500', page: String(page) });
    pages = j[key].pages;
    out.push(...j[key].photo);
  }
  return out.filter(p => p.media !== 'video' && !exclude.has(p.id) && p.datetaken && !p.datetaken.startsWith('0000'));
}
const rec = p => [p.id, String(p.server), p.secret, p.datetaken.slice(0, 10)];
const byDate = (a, b) => a[3].localeCompare(b[3]) || a[0].localeCompare(b[0]);

// 1. Everything public
// (Tag matching happens here rather than via flickr.photos.search, which a non-commercial key can't use on public data.)
const publicPhotos = await all('flickr.people.getPublicPhotos', { user_id: USER }, 'photos');
const everything = new Map(publicPhotos.map(p => [p.id, rec(p)]));
console.log(`All public photos: ${everything.size}`);

// 2. Sections: union of tag matches and album contents
const sections = [];
await rm(new URL('site/data', root), { recursive: true, force: true });
await mkdir(new URL('site/data/years', root), { recursive: true });
await mkdir(new URL('site/data/sections', root), { recursive: true });
for (const s of cfg.sections) {
  const found = new Map();
  const want = new Set((s.tags || []).map(t => t.toLowerCase().replace(/[^a-z0-9]/g, '')));
  for (const p of publicPhotos) if ((p.tags || '').split(' ').some(t => want.has(t))) found.set(p.id, rec(p));
  for (const a of s.albums || []) for (const p of await all('flickr.photosets.getPhotos', { photoset_id: a, user_id: USER, privacy_filter: '1' }, 'photoset')) found.set(p.id, rec(p));
  const list = [...found.values()].sort(byDate);
  if (!list.length) { console.log(`${s.name}: nothing found, skipped`); continue; }
  await writeFile(new URL(`site/data/sections/${s.slug}.json`, root), JSON.stringify(list));
  const cover = (s.cover && found.get(s.cover)) || list[list.length >> 1];
  sections.push({ slug: s.slug, name: s.name, count: list.length, years: [...new Set(list.map(p => p[3].slice(0, 4)))], cover });
  console.log(`${s.name}: ${list.length}`);
}

// 3. Browse by date
const sorted = [...everything.values()].sort(byDate);
const years = {}, months = {};
for (const p of sorted) { const y = p[3].slice(0, 4), m = p[3].slice(0, 7); (years[y] ||= []).push(p); months[m] = (months[m] || 0) + 1; }
for (const [y, list] of Object.entries(years)) await writeFile(new URL(`site/data/years/${y}.json`, root), JSON.stringify(list));

// 4. Homepage pool: random sample of everything, minus any albums kept off the homepage
const offHome = new Set();
for (const a of cfg.exclude_albums_from_homepage || []) for (const p of await all('flickr.photosets.getPhotos', { photoset_id: a, user_id: USER }, 'photoset')) offHome.add(p.id);
const candidates = sorted.filter(p => !offHome.has(p[0]));
for (let i = candidates.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [candidates[i], candidates[j]] = [candidates[j], candidates[i]]; }
await writeFile(new URL('site/data/pool.json', root), JSON.stringify(candidates.slice(0, POOL_SIZE)));

const yearCounts = Object.fromEntries(Object.entries(years).map(([y, l]) => [y, l.length]));
await writeFile(new URL('site/data/index.json', root), JSON.stringify({ generated: new Date().toISOString(), user: 'dreadfuldan', total: sorted.length, years: yearCounts, months, sections }, null, 1));
console.log(`Done: ${sorted.length} photos, ${Object.keys(years).length} years, ${sections.length} sections`);

// Report: top tags and album titles (helps tune the festival filter)
if (process.env.REPORT) {
  const counts = {};
  for (const p of publicPhotos) for (const t of (p.tags || '').split(' ').filter(Boolean)) counts[t] = (counts[t] || 0) + 1;
  console.log('TOPTAGS ' + Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 500).map(([t, n]) => `${t}:${n}`).join(' '));
  const sets = [];
  for (let page = 1, pages = 1; page <= pages; page++) {
    const j = await call('flickr.photosets.getList', { user_id: USER, per_page: '500', page: String(page) });
    pages = j.photosets.pages;
    sets.push(...j.photosets.photoset);
  }
  for (const s of sets) console.log(`ALBUM ${s.id} | ${s.photos} | ${s.title._content}`);
}
