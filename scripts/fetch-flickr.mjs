// Pulls Daniel's public Flickr photos, keeps the festival ones, and writes the site's data files.
// Run: FLICKR_API_KEY=xxxx node scripts/fetch-flickr.mjs   (Node 18+, no dependencies)
// The filter rules live in sections.json and are explained in FILTER.md.
//
// Output (all in site/data/):
//   index.json            totals, year + month counts, section list
//   pool.json             random 2,000 festival photos for the homepage, re-drawn on every run
//                         (colours.mjs then swaps it for a selection balanced by colour)
//   years/YYYY.json       every festival photo taken that year, oldest first
//   sections/<slug>.json  every photo in a section, oldest first
//   exif/YYYY.json        camera details by photo id, for the full-screen view
//   captions/YYYY.json    Flickr descriptions by photo id, for the full-screen view
// Each photo is [id, server, secret, "YYYY-MM-DD", title, sectionIndex, heightOverWidth]; sectionIndex is -1 when none.
// Camera details are slow to fetch (one call per photo), so they're cached in cache/exif.json
// and filled in a few thousand at a time on each run.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const KEY = process.env.FLICKR_API_KEY;
if (!KEY) { console.error('Set FLICKR_API_KEY'); process.exit(1); }
const root = new URL('../', import.meta.url);
const cfg = JSON.parse(await readFile(new URL('sections.json', root)));
const USER = cfg.user_id;
const POOL_SIZE = 2000;
const EXIF_PER_RUN = Number(process.env.EXIF_PER_RUN || 3000);
const excludeIds = new Set(cfg.exclude || []);

async function call(method, params, tries = 3) {
  const q = new URLSearchParams({ method, api_key: KEY, format: 'json', nojsoncallback: '1', ...params });
  try {
    const r = await fetch('https://api.flickr.com/services/rest/?' + q);
    const j = await r.json();
    if (j.stat !== 'ok') { const e = new Error(`${method}: ${j.message}`); e.flickr = j.code; throw e; }
    return j;
  } catch (e) {
    if (e.flickr) throw e;                       // a real "no" from Flickr: don't retry
    if (tries > 1) { await new Promise(r => setTimeout(r, 3000)); return call(method, params, tries - 1); }
    throw e;
  }
}
async function pages(method, params, key) {
  const out = [];
  for (let page = 1, n = 1; page <= n; page++) {
    const j = await call(method, { ...params, extras: 'date_taken,date_upload,media,tags,url_z,url_l,description', per_page: '500', page: String(page) });
    n = j[key].pages;
    out.push(...j[key].photo);
  }
  return out;
}

// Tag matching: a rule tag matches any photo tag that starts with it.
const norm = t => t.toLowerCase().replace(/[^a-z0-9]/g, '');
const tagsOf = p => (p.tags || '').split(' ').filter(Boolean);
const hasTag = (p, rules) => rules.length > 0 && tagsOf(p).some(t => rules.some(r => t.startsWith(r)));
const titleHit = (title, words) => words.some(w => title.toLowerCase().includes(w));

// Camera filenames make poor titles, so hide them.
const cleanTitle = t => {
  t = (t || '').trim();
  if (/^(img|dsc|dscf|dscn|_mg|_dsc|p\d|untitled|photo|image)[\s_\-]*\d*/i.test(t) || /^[\d\s_\-.]+$/.test(t)) return '';
  // Drop frame numbers on the end ("Faker 042", "Pulp_12"); keep "Blink 182" and years
  return t.replace(/(\s+0\d{1,3}|_\d{1,4})$/, '').slice(0, 120);
};

// Flickr descriptions can hold HTML; keep plain text, first ~600 characters.
// Lines that are old promo or links ("For more of my ... see ...", web addresses, copyright notes) are dropped,
// and so is a caption that just repeats the title.
const PROMO = [/\bfor more\b/i, /\bmore (of )?(my|photos|pictures|pics|images|shots)\b/i, /\bsee (more|the rest|all)\b/i, /\bcheck out\b/i,
  /\bprints? (are )?(available|for sale)\b/i, /\blicen[cs]ing\b/i, /\b(contact|e-?mail) me\b/i, /\bplease (credit|ask|contact)\b/i];
// Inline bits removed from otherwise good lines: copyright notes and web addresses
const INLINE = [/\s*(©|\(c\)|copyright\b).*$/i, /\s*all rights reserved\.?/gi, /\s*(https?:\/\/|www\.)\S+/gi, /\s*\b[\w.-]+\.(com|net|org|com\.au|net\.au|co\.uk)\b\S*/gi];
const removed = new Map();
const cleanCaption = (d, title) => {
  let s = (d?._content || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+/g, ' ');
  s = s.split('\n').map(line => {
    const k = line.trim().slice(0, 80);
    if (PROMO.some(r => r.test(line))) { removed.set(k, (removed.get(k) || 0) + 1); return null; }
    let t = line; for (const r of INLINE) t = t.replace(r, '');
    t = t.replace(/[\s,;:–-]+$/, '').replace(/\s+(for|at|see|by|on|via|visit)$/i, '').trim();
    if (t !== line.trim()) { removed.set('(trimmed) ' + k, (removed.get('(trimmed) ' + k) || 0) + 1); if ((t.match(/[a-z]/gi) || []).length < 3) return null; }
    return t;
  }).filter(l => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // Same as the title, or opening with the title: drop the repeat
  const tn = norm(title || '');
  if (tn) { const lines = s.split('\n'); if (norm(lines[0]) === tn) s = lines.slice(1).join('\n').trim(); }
  if (norm(s) === tn) return '';
  return s.length > 600 ? s.slice(0, 597).trimEnd() + '…' : s;
};

// Tags shown on the site: skip machine tags, numbers and camera gear; only tags on 3+ photos get a page.
const TAG_MIN = 3;
const JUNK_TAG = /^(\d+|.{1,2}|.{31,}|.*[:=].*|(canon|nikon|eos|ef\d|sigma|tamron|leica|fuji|sony|olympus|lumix|iphone).*|\d+mm|\d+d(mark)?\w*|f\d.*|iso\d+|dslr|digital|photo|photos|photograph|photography|photographer|flickr|daniel|boud|danielboud|danielboudphotography|boudist|dreadfuldan|uploadedbyflickr|instagramapp|square|squareformat|notfestival|autotagged)$/;
const showTags = p => [...new Set(tagsOf(p).filter(t => !JUNK_TAG.test(t)))];

// 1. Every public photo
const all = (await pages('flickr.people.getPublicPhotos', { user_id: USER }, 'photos'))
  .filter(p => p.media !== 'video' && p.datetaken && !p.datetaken.startsWith('0000') && !excludeIds.has(p.id));
const byId = new Map(all.map(p => [p.id, p]));
console.log(`All public photos: ${all.length}`);

const includeTags = (cfg.include_tags || []).map(norm);
const excludeTags = (cfg.exclude_tags || []).map(norm);

// 2. Festival albums (by title keywords)
const albumIds = new Set();
const sets = [];
for (let page = 1, n = 1; page <= n; page++) {
  const j = await call('flickr.photosets.getList', { user_id: USER, per_page: '500', page: String(page) });
  n = j.photosets.pages;
  sets.push(...j.photosets.photoset);
}
// exclude_album_days: hide photos from these days in an album (e.g. other shoots filed in a festival album)
const hidden = new Set();
for (const r of cfg.exclude_album_days || []) for (const set of sets.filter(x => titleHit(x.title._content, [r.album.toLowerCase()])))
  for (const p of await pages('flickr.photosets.getPhotos', { photoset_id: set.id, user_id: USER }, 'photoset')) { const q = byId.get(p.id); if (q && r.dates.includes(q.datetaken.slice(0, 10))) hidden.add(p.id); }
for (const a of cfg.exclude_albums || []) {                     // whole albums kept off the site, except listed days
  const { album, except_dates = [] } = typeof a === 'string' ? { album: a } : a;
  for (const p of await pages('flickr.photosets.getPhotos', { photoset_id: album, user_id: USER }, 'photoset')) { const q = byId.get(p.id); if (!q || !except_dates.includes(q.datetaken.slice(0, 10))) hidden.add(p.id); }
}
if (hidden.size) console.log(`Hidden by exclude_album_days and exclude_albums: ${hidden.size}`);
const festivalAlbums = sets.filter(s => titleHit(s.title._content, cfg.include_album_keywords || []) && !titleHit(s.title._content, cfg.exclude_album_keywords || []));
for (const s of festivalAlbums) for (const p of await pages('flickr.photosets.getPhotos', { photoset_id: s.id, user_id: USER }, 'photoset')) albumIds.add(p.id);
console.log(`Festival albums: ${festivalAlbums.length} (${festivalAlbums.map(s => s.title._content).join('; ')})`);

// 3. Sections, then 4. the festival filter
// A photo passes the filter if it has an include tag, is in a festival album, or is in a normal section,
// and has no exclude tag. Sections marked festival_only only take photos that pass without them.
const baseFestival = p => hasTag(p, includeTags) || albumIds.has(p.id);
const sections = [];
const sectionOf = new Map();
const inNormalSection = new Set();
const found = [];
for (const s of cfg.sections) {
  const rules = (s.tags || []).map(norm);
  const words = (s.title_keywords || []).map(w => w.toLowerCase());
  const ids = new Set(all.filter(p => hasTag(p, rules) || (words.length && titleHit(p.title || '', words))).map(p => p.id));
  const notWords = (s.exclude_title_keywords || []).map(w => w.toLowerCase());
  for (const a of s.albums || []) for (const p of await pages('flickr.photosets.getPhotos', { photoset_id: a, user_id: USER }, 'photoset')) if (byId.has(p.id)) ids.add(p.id);
  // album_keywords: every album whose title contains one of these words
  const albumWords = (s.album_keywords || []).map(w => w.toLowerCase());
  if (albumWords.length) for (const set of sets.filter(x => titleHit(x.title._content, albumWords))) for (const p of await pages('flickr.photosets.getPhotos', { photoset_id: set.id, user_id: USER }, 'photoset')) if (byId.has(p.id)) ids.add(p.id);
  if (notWords.length) for (const id of [...ids]) if (titleHit(byId.get(id)?.title || '', notWords)) ids.delete(id);
  if (s.exclude_dates) for (const id of [...ids]) if (s.exclude_dates.includes(byId.get(id)?.datetaken.slice(0, 10))) ids.delete(id);
  for (const id of s.exclude_photos || []) ids.delete(id);   // single photos left out of this section only (Flickr ids)
  // skip_earlier_sections: leave out photos already in a section above (e.g. festival shots tagged livemusic stay out of Gigs)
  if (s.skip_earlier_sections) {
    for (const f of found) for (const id of f.ids) ids.delete(id);
    // ...and festival photos that aren't in a named festival section (festival tags or festival albums)
    const festTags = includeTags.filter(t => !['livemusic', 'concert'].includes(t));
    for (const id of [...ids]) { const p = byId.get(id); if (albumIds.has(id) || hasTag(p, festTags)) ids.delete(id); }
  }
  if (!s.festival_only) for (const id of ids) inNormalSection.add(id);
  found.push({ s, ids });
}
const excludeTitles = (cfg.exclude_title_keywords || []).map(w => w.toLowerCase());
const isFestival = p => !hidden.has(p.id) && !hasTag(p, excludeTags) && !titleHit(p.title || '', excludeTitles) && (baseFestival(p) || inNormalSection.has(p.id));
for (const { s, ids } of found) {
  const kept = [...ids].filter(id => isFestival(byId.get(id)));
  if (!kept.length) { console.log(`${s.name}: nothing found, skipped`); continue; }
  const idx = sections.length;
  for (const id of kept) if (!sectionOf.has(id)) sectionOf.set(id, idx);
  sections.push({ cfg: s, ids: kept });
}

const keep = all.filter(isFestival);
const why = { tag: 0, album: 0, section: 0 };
for (const p of keep) hasTag(p, includeTags) ? why.tag++ : albumIds.has(p.id) ? why.album++ : why.section++;
console.log(`Festival photos kept: ${keep.length} of ${all.length} (by tag ${why.tag}, album only ${why.album}, section only ${why.section})`);

// LIST_TAG=party: save the left-out photos carrying that exact tag, encrypted (party/list.enc), then stop.
// This repo and its logs are public, so only counts are logged.
if (process.env.LIST_TAG) {
  const { publicEncrypt, randomBytes, createCipheriv } = await import('node:crypto');
  const tag = process.env.LIST_TAG, kept = new Set(keep.map(p => p.id));
  const tagged = all.filter(p => tagsOf(p).includes(tag)), out = tagged.filter(p => !kept.has(p.id));
  const ids = new Set(out.map(p => p.id)), albums = new Map();
  for (const set of sets) for (const p of await pages('flickr.photosets.getPhotos', { photoset_id: set.id, user_id: USER }, 'photoset'))
    if (ids.has(p.id)) (albums.get(p.id) || albums.set(p.id, []).get(p.id)).push([set.id, set.title._content]);
  const near = new Map();
  for (const p of all) if (!kept.has(p.id)) for (const t of tagsOf(p)) if (t !== tag && t.includes(tag)) near.set(t, (near.get(t) || 0) + 1);
  // Small previews, one at a time; if Flickr says slow down, wait before trying again
  const thumbs = {};
  let waits = 0;
  for (const p of out) {
    for (let t = 0; t < 4 && !thumbs[p.id]; t++) {
      const r = await fetch(`https://live.staticflickr.com/${p.server}/${p.id}_${p.secret}_n.jpg`).catch(() => null);
      if (r?.ok) thumbs[p.id] = Buffer.from(await r.arrayBuffer()).toString('base64');
      else { waits++; await new Promise(f => setTimeout(f, (Number(r?.headers.get('retry-after')) || 5 * (t + 1)) * 1000)); }
      if (waits > 40) break;
    }
    if (waits > 40) break;
    await new Promise(f => setTimeout(f, 250));
  }
  console.log(`Previews: ${Object.keys(thumbs).length} of ${out.length}, waits ${waits}`);
  const data = gzipSync(JSON.stringify({
    thumbs, tagged: tagged.length, near: [...near],
    on: tagged.filter(p => kept.has(p.id)).map(p => [p.id, p.datetaken, p.title, sectionOf.has(p.id) ? sections[sectionOf.get(p.id)].cfg.name : '']),
    out: out.map(p => ({ id: p.id, server: p.server, secret: p.secret, taken: p.datetaken, title: p.title, tags: p.tags, desc: p.description?._content || '',
      albums: albums.get(p.id) || [], w: p.width_z, h: p.height_z, url: p.url_z, excluded: hidden.has(p.id) || hasTag(p, excludeTags) })),
  }));
  const key = randomBytes(32), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(data), c.final()]);
  await writeFile(new URL('party/list.enc', root), Buffer.concat([publicEncrypt({ key: await readFile(new URL('party/public-key.pem', root)), oaepHash: 'sha256' }, key), iv, c.getAuthTag(), body]));
  console.log(`Tagged ${tag}: ${tagged.length}, left out: ${out.length}`);
  process.exit(0);
}

// REPORT=1: list what the filter leaves out (by album, tag, title words), then stop without building the site
if (process.env.REPORT) {
  const kept = new Set(keep.map(p => p.id));
  const out = all.filter(p => !kept.has(p.id));
  const MUSIC = /\b(live|gig|gigs|concert|band|tour|stage|perform|performs|performing|music|dj|club|show|launch|enmore|metro|hordern|annandale|oxford ?art ?factory|oaf|factory theatre|opera house|chinese laundry|goodgod|beresford|forum|tivoli|corner hotel|hi-?fi|vanguard|lansdowne|manning bar|roundhouse|bowl|domain|arena|entertainment centre|town hall|state theatre|basement|spectrum|gaelic|zanzibar|world bar|cherry bar)\b/i;
  const top = (m, n = 60) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
  const tagCount = new Map(), wordCount = new Map();
  let music = 0;
  for (const p of out) {
    for (const t of tagsOf(p)) tagCount.set(t, (tagCount.get(t) || 0) + 1);
    const w = cleanTitle(p.title).replace(/\s+\d+$/, '').trim();
    if (w) wordCount.set(w, (wordCount.get(w) || 0) + 1);
    if (MUSIC.test(`${p.title} ${p.tags} ${p.description?._content || ''}`)) music++;
  }
  // Gigs albums: what's in each, by day (to spot travel or other non-gig shoots)
  for (const a of (cfg.sections.find(x => x.slug === 'gigs')?.albums || [])) {
    const set = sets.find(x => x.id === a); const byDay = new Map();
    for (const p of await pages('flickr.photosets.getPhotos', { photoset_id: a, user_id: USER }, 'photoset')) {
      const q = byId.get(p.id); if (!q || !kept.has(p.id)) continue;
      const k = q.datetaken.slice(0, 10); const e = byDay.get(k) || byDay.set(k, { n: 0, t: new Set(), tags: new Map() }).get(k); e.n++; if (e.t.size < 4) e.t.add(q.title);
      for (const t of tagsOf(q)) e.tags.set(t, (e.tags.get(t) || 0) + 1);
    }
    for (const [k, e] of [...byDay].sort()) console.log(`GIGALBUM ${set?.title._content} | ${k} | ${e.n} | ${[...e.t].join(' / ')} | ${[...e.tags].sort((x, y) => y[1] - x[1]).slice(0, 8).map(x => x[0]).join(' ')}`);
  }
  // Where each section's photos come from, by day: tag, title or album (named)
  for (const { s: sc, ids } of found) {
    if (!['v-festival', 'sound-relief', 'come-together', 'great-escape', 'more-festivals'].includes(sc.slug)) continue;
    const rules = (sc.tags || []).map(norm), words = (sc.title_keywords || []).map(w => w.toLowerCase());
    const inAlbum = new Map();
    for (const set of sets.filter(x => titleHit(x.title._content, (sc.album_keywords || []).map(w => w.toLowerCase()))))
      for (const p of await pages('flickr.photosets.getPhotos', { photoset_id: set.id, user_id: USER }, 'photoset')) (inAlbum.get(p.id) || inAlbum.set(p.id, []).get(p.id)).push(set.title._content);
    const byDay = new Map();
    for (const id of ids) {
      const p = byId.get(id); if (!p) continue;
      const how = hasTag(p, rules) ? 'tag' : (words.length && titleHit(p.title || '', words)) ? 'title' : `album: ${(inAlbum.get(id) || ['?']).join(' + ')}`;
      const k = `${p.datetaken.slice(0, 10)} | ${how}`;
      const e = byDay.get(k) || byDay.set(k, { n: 0, t: p.title }).get(k); e.n++;
    }
    console.log(`\n=== SOURCES ${sc.name} ===`);
    for (const [k, e] of [...byDay].sort()) console.log(`${k} | ${e.n} | e.g. ${e.t}`);
  }
  // Kept photos with no section of their own: which festivals are they from?
  {
    const loose = keep.filter(p => !sectionOf.has(p.id));
    const tc = new Map(), yrs = new Map(), al = new Map();
    const COMMON = new Set(['australia', 'nsw', 'sydney', 'vic', 'qld', 'melbourne', 'brisbane', 'festival', 'musicfestival', 'music', 'livemusic', 'gig', 'concert', 'danielboud', 'daniel', 'boud', 'people', 'crowd', 'artist', 'band', 'live']);
    for (const p of loose) for (const t of tagsOf(p)) if (!COMMON.has(t)) { tc.set(t, (tc.get(t) || 0) + 1); (yrs.get(t) || yrs.set(t, new Set()).get(t)).add(p.datetaken.slice(0, 4)); }
    console.log(`\n=== UNSECTIONED: ${loose.length} festival photos have no section ===`);
    console.log([...tc].sort((a, b) => b[1] - a[1]).slice(0, 120).map(([t, n]) => `${t}:${n}[${[...yrs.get(t)].sort().join(',')}]`).join(' '));
    for (const set of festivalAlbums) {
      const ids = (await pages('flickr.photosets.getPhotos', { photoset_id: set.id, user_id: USER }, 'photoset')).map(p => p.id).filter(id => kept.has(id) && !sectionOf.has(id));
      if (ids.length) al.set(set.title._content, [ids.length, [...new Set(ids.map(id => byId.get(id).datetaken.slice(0, 4)))].sort().join(',')]);
    }
    for (const [t, [n, y]] of [...al].sort((a, b) => b[1][0] - a[1][0])) console.log(`FESTALBUM ${n} | ${y} | ${t}`);
  }
  console.log(`\n=== REPORT: ${out.length} photos left out; ${music} mention music/live/venue words ===`);
  console.log('\n--- Albums (left-out photos in each) ---');
  const rows = [];
  for (const set of sets) {
    const ids = (await pages('flickr.photosets.getPhotos', { photoset_id: set.id, user_id: USER }, 'photoset')).map(p => p.id).filter(id => byId.has(id));
    const o = ids.filter(id => !kept.has(id));
    if (!o.length) continue;
    const m = o.filter(id => { const p = byId.get(id); return MUSIC.test(`${p.title} ${p.tags} ${p.description?._content || ''} ${set.title._content}`); }).length;
    rows.push([o.length, m, ids.length - o.length, set.id, set.title._content, byId.get(o[0]).datetaken.slice(0, 7)]);
  }
  rows.sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  for (const r of rows.slice(0, 150)) console.log(`ALBUM ${r[0]} out (${r[1]} music, ${r[2]} already in) | ${r[5]} | ${r[3]} | ${r[4]}`);
  console.log(`Albums with left-out photos: ${rows.length}`);
  console.log('\n--- Top tags on left-out photos ---');
  console.log(top(tagCount, 150).map(([t, n]) => `${t}:${n}`).join(' '));
  console.log('\n--- Most repeated titles on left-out photos ---');
  console.log(top(wordCount, 120).map(([t, n]) => `${t} (${n})`).join(' | '));
  process.exit(0);
}

// Recent uploads (last 3 days): where did they land?
{
  const since = Date.now() / 1000 - 3 * 86400;
  const recent = all.filter(p => +p.dateupload > since);
  if (recent.length) {
    const kept = new Set(keep.map(p => p.id));
    const by = new Map();
    for (const p of recent) { const k = !kept.has(p.id) ? 'left out' : sectionOf.has(p.id) ? sections[sectionOf.get(p.id)].cfg.name : 'on site, no section'; by.set(k, (by.get(k) || 0) + 1); }
    console.log(`Uploaded in the last 3 days: ${recent.length} (${[...by].map(([k, n]) => `${k} ${n}`).join(', ')})`);
    const out = recent.filter(p => !kept.has(p.id)), tc = new Map();
    for (const p of out) for (const t of tagsOf(p)) tc.set(t, (tc.get(t) || 0) + 1);
    if (out.length) console.log(`Left-out recent uploads, top tags: ${[...tc].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([t, n]) => `${t}:${n}`).join(' ')}`);
    if (out.length) console.log(`Left-out recent uploads, sample titles: ${[...new Set(out.map(p => p.title))].slice(0, 30).join(' | ')}`);
  }
}

const rec = p => [p.id, String(p.server), p.secret, p.datetaken.slice(0, 10), cleanTitle(p.title), sectionOf.has(p.id) ? sectionOf.get(p.id) : -1, p.width_z && p.height_z ? +(p.height_z / p.width_z).toFixed(3) : 0.667];
const byDate = (a, b) => a[3].localeCompare(b[3]) || a[0].localeCompare(b[0]);
const records = new Map(keep.map(p => [p.id, rec(p)]));

// 5. Camera details (cached)
const cacheUrl = new URL('cache/exif.json', root);
let exif = {};
try { exif = JSON.parse(await readFile(cacheUrl)); } catch {}
const pick = (list, ...tags) => { for (const t of tags) { const e = list.find(x => x.tag === t); if (e) return (e.clean?._content || e.raw._content).trim(); } return ''; };
const missing = keep.filter(p => !(p.id in exif)).sort((a, b) => b.datetaken.localeCompare(a.datetaken)).slice(0, EXIF_PER_RUN);
let done = 0;
for (const p of missing) {
  try {
    const j = await call('flickr.photos.getExif', { photo_id: p.id, secret: p.secret });
    const list = j.photo.exif || [];
    const camera = j.photo.camera || pick(list, 'Model');
    const lens = pick(list, 'LensModel', 'Lens', 'LensInfo');
    const focal = pick(list, 'FocalLength');
    const fnum = pick(list, 'FNumber');
    const shutter = pick(list, 'ExposureTime');
    const iso = pick(list, 'ISO', 'ISOSpeed');
    exif[p.id] = [camera, lens, focal, fnum, shutter, iso].join('|');
  } catch (e) {
    exif[p.id] = '';                                // hidden or missing: remember so we don't ask again
  }
  if (++done % 250 === 0) console.log(`Camera details: ${done}/${missing.length}`);
  await new Promise(r => setTimeout(r, 900));       // stay under Flickr's 3,600 calls an hour
}
await mkdir(new URL('cache', root), { recursive: true });
await writeFile(cacheUrl, JSON.stringify(exif));
// Photos that have a 1024px size, so build-pages.mjs only picks share previews that exist (not saved to the repo)
await writeFile(new URL('cache/large.json', root), JSON.stringify(keep.filter(p => p.width_l).map(p => p.id)));
const stillMissing = keep.filter(p => !(p.id in exif)).length;
console.log(`Camera details: fetched ${done} this run, ${stillMissing} still to fetch`);

// 6. Write the site data
await rm(new URL('site/data', root), { recursive: true, force: true });
for (const d of ['years', 'sections', 'exif', 'captions', 'tags', 'tag']) await mkdir(new URL(`site/data/${d}`, root), { recursive: true });

const sectionMeta = [];
for (const { cfg: s, ids } of sections) {
  const list = ids.map(id => records.get(id)).filter(Boolean).sort(byDate);
  await writeFile(new URL(`site/data/sections/${s.slug}.json`, root), JSON.stringify(list));
  const cover = (s.cover && records.get(s.cover)) || list[list.length >> 1];
  // A random handful of photos for the cover, so the site can pick a different one on each visit
  const pickFrom = list.filter(p => p[4]).length >= 12 ? list.filter(p => p[4]) : list;
  const covers = [];
  for (let k = 0; k < Math.min(40, pickFrom.length); k++) covers.push(pickFrom[Math.random() * pickFrom.length | 0]);
  sectionMeta.push({ slug: s.slug, name: s.name, title: s.page_title || `${s.name} photos`, newest: !!s.newest_first, wall: !!s.wall, subtitle: s.subtitle, old: s.old_slugs, count: list.length, years: [...new Set(list.map(p => p[3].slice(0, 4)))], cover, covers: [...new Set(covers)] });
  console.log(`${s.name}: ${list.length}`);
}

const sorted = [...records.values()].sort(byDate);
const years = {}, months = {};
for (const p of sorted) { const y = p[3].slice(0, 4), m = p[3].slice(0, 7); (years[y] ||= []).push(p); months[m] = (months[m] || 0) + 1; }
for (const [y, list] of Object.entries(years)) {
  await writeFile(new URL(`site/data/years/${y}.json`, root), JSON.stringify(list));
  const ex = {};
  for (const p of list) if (exif[p[0]]) ex[p[0]] = exif[p[0]];
  await writeFile(new URL(`site/data/exif/${y}.json`, root), JSON.stringify(ex));
  const cap = {};
  for (const p of list) { const c = cleanCaption(byId.get(p[0]).description, byId.get(p[0]).title); if (c) cap[p[0]] = c; }
  await writeFile(new URL(`site/data/captions/${y}.json`, root), JSON.stringify(cap));
}

// Tags: which tags each photo shows (per year), a page per tag, and a list of all tags
const tagPhotos = new Map();
for (const p of sorted) for (const t of showTags(byId.get(p[0]))) (tagPhotos.get(t) || tagPhotos.set(t, []).get(t)).push(p);
for (const [t, l] of tagPhotos) if (l.length < TAG_MIN) tagPhotos.delete(t);
for (const [y, list] of Object.entries(years)) {
  const tg = {};
  for (const p of list) { const ts = showTags(byId.get(p[0])).filter(t => tagPhotos.has(t)); if (ts.length) tg[p[0]] = ts; }
  await writeFile(new URL(`site/data/tags/${y}.json`, root), JSON.stringify(tg));
}
for (const [t, l] of tagPhotos) await writeFile(new URL(`site/data/tag/${t}.json`, root), JSON.stringify(l));
await writeFile(new URL('site/data/tags.json', root), JSON.stringify([...tagPhotos].map(([t, l]) => [t, l.length]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))));
console.log(`Tags with their own page: ${tagPhotos.size}`);
console.log(`Caption lines hidden: ${[...removed.values()].reduce((a, b) => a + b, 0)}. Most common:`);
for (const [k, n] of [...removed].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${n}× ${k}`);

// Search index: each photo record plus its searchable words (tags, then the start of the caption).
// Downloaded only when someone opens Search.
{
  const capOf = {};
  for (const y of Object.keys(years)) Object.assign(capOf, JSON.parse(await readFile(new URL(`site/data/captions/${y}.json`, root), 'utf8')));
  // Leave out words nearly every photo has, and tags already in the title or festival name, to keep the file small
  const COMMON = new Set(['australia', 'nsw', 'vic', 'qld', 'festival', 'musicfestival', 'music', 'livemusic', 'gig', 'concert', 'live', 'band', 'artist', 'onfestivalsite']);
  const words = p => {
    const known = norm(`${p[4]} ${p[5] >= 0 ? sections[p[5]].cfg.name : ''}`);
    const tags = showTags(byId.get(p[0])).filter(t => !COMMON.has(t) && !known.includes(t));
    return [tags.join(' '), (capOf[p[0]] || '').replace(/\s+/g, ' ').slice(0, 160)].filter(Boolean).join(' · ');
  };
  const rows = sorted.map(p => [...p, words(p)]);
  const json = JSON.stringify(rows);
  await writeFile(new URL('site/data/search.json', root), json);
  console.log(`Search index: ${rows.length} photos, ${(json.length / 1024).toFixed(0)} KB, about ${(gzipSync(json).length / 1024).toFixed(0)} KB to download`);
}

const pool = sorted.slice();
for (let i = pool.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [pool[i], pool[j]] = [pool[j], pool[i]]; }
await writeFile(new URL('site/data/pool.json', root), JSON.stringify(pool.slice(0, POOL_SIZE)));

const yearCounts = Object.fromEntries(Object.entries(years).map(([y, l]) => [y, l.length]));
await writeFile(new URL('site/data/index.json', root), JSON.stringify({ generated: new Date().toISOString(), user: 'dreadfuldan', total: sorted.length, years: yearCounts, months, sections: sectionMeta }, null, 1));
console.log(`Done: ${sorted.length} photos, ${Object.keys(years).length} years, ${sectionMeta.length} sections`);

// Cache-bust the CSS and JS so visitors get the latest version straight away
const htmlUrl = new URL('site/index.html', root);
const v = Date.now().toString(36);
await writeFile(htmlUrl, (await readFile(htmlUrl, 'utf8')).replace(/(style\.css|app\.js|boud\.css)\?v=[\w]+/g, `$1?v=${v}`));
