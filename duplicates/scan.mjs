// Finds duplicate photos on Daniel's Flickr. READ-ONLY: it uses the API key alone, with no sign-in,
// so it cannot change or delete anything. Public photos only.
// Driven by duplicates/run.json:
//   { "step": "scan" }     lists every public photo with its details and albums (photos.json.gz), and takes a
//                          small fingerprint of each image (prints.bin.gz, in the same order).
//   { "step": "verify" }   compares the pairs in pairs.json at 1024px (verified.json) and saves
//                          thumbnails for the review page (thumbs/).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';

const KEY = process.env.FLICKR_API_KEY;
if (!KEY) { console.error('Set FLICKR_API_KEY'); process.exit(1); }
const dir = new URL('./', import.meta.url);
const f = name => new URL(name, dir);
const json = async url => JSON.parse(await readFile(url, 'utf8'));
const USER = (await json(new URL('../sections.json', dir))).user_id;
const run = await json(f('run.json'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(method, params, tries = 4) {
  const q = new URLSearchParams({ method, api_key: KEY, format: 'json', nojsoncallback: '1', ...params });
  try {
    const j = await (await fetch('https://api.flickr.com/services/rest/?' + q)).json();
    if (j.stat !== 'ok') { const e = new Error(`${method}: ${j.message}`); e.flickr = j.code; throw e; }
    return j;
  } catch (e) {
    if (e.flickr || tries <= 1) throw e;
    await sleep(3000);
    return call(method, params, tries - 1);
  }
}
async function pages(method, params, key) {
  const out = [];
  for (let page = 1, n = 1; page <= n; page++) {
    const j = await call(method, { ...params, per_page: '500', page: String(page) });
    n = j[key].pages;
    out.push(...j[key].photo);
  }
  return out;
}
async function image(url, tries = 5) {
  try {
    const r = await fetch(url);
    if (r.status === 404 || r.status === 410) return null;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return Buffer.from(await r.arrayBuffer());
  } catch (e) {
    if (tries <= 1) { console.log('gave up on', url, e.message); return null; }
    await sleep(2000 * (6 - tries));
    return image(url, tries - 1);
  }
}
async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

const SIZES = ['o', '6k', '5k', '4k', '3k', 'k', 'h', 'l', 'c', 'z', 'n', 'm', 't'];
const GRAY = 16, RGB = 4;
export const PRINT = GRAY * GRAY + RGB * RGB * 3;

async function scan() {
  const extras = 'date_taken,date_upload,tags,views,count_faves,count_comments,description,media,original_format,o_dims,' + SIZES.map(s => 'url_' + s).join(',');
  const seen = new Set();
  const all = (await pages('flickr.people.getPublicPhotos', { user_id: USER, extras }, 'photos'))
    .filter(p => p.media !== 'video' && !seen.has(p.id) && seen.add(p.id));
  console.log(`Public photos: ${all.length}`);
  console.log('Fields on one photo:', Object.keys(all[0]).join(' '));

  const albums = {}, inAlbums = new Map();
  for (let page = 1, n = 1; page <= n; page++) {
    const j = await call('flickr.photosets.getList', { user_id: USER, per_page: '500', page: String(page) });
    n = j.photosets.pages;
    for (const s of j.photosets.photoset) albums[s.id] = s.title._content;
  }
  for (const id of Object.keys(albums))
    for (const p of await pages('flickr.photosets.getPhotos', { photoset_id: id, user_id: USER }, 'photoset'))
      inAlbums.set(p.id, [...(inAlbums.get(p.id) || []), id]);
  console.log(`Albums: ${Object.keys(albums).length}`);

  const photos = all.map(p => {
    const big = SIZES.filter(s => p['url_' + s]).map(s => [+p['width_' + s], +p['height_' + s], s]).sort((a, b) => b[0] * b[1] - a[0] * a[1])[0] || [0, 0, ''];
    return {
      id: p.id, server: p.server, secret: p.secret, title: p.title, taken: p.datetaken, takenUnknown: +p.datetakenunknown || 0, gran: +p.datetakengranularity || 0,
      uploaded: +p.dateupload, views: +p.views || 0, faves: +p.count_faves || 0, comments: +p.count_comments || 0,
      tags: p.tags || '', desc: (p.description?._content || '').trim().slice(0, 300), ow: +p.o_width || 0, oh: +p.o_height || 0,
      w: big[0], h: big[1], size: big[2], albums: inAlbums.get(p.id) || [],
    };
  });
  await writeFile(f('photos.json.gz'), gzipSync(JSON.stringify({ albums, photos })));

  const prints = Buffer.alloc(all.length * PRINT);
  let missing = 0, done = 0;
  await pool(all, 16, async (p, k) => {
    const url = p.url_n || p.url_m || p.url_z || p.url_t;
    const b = url && await image(url);
    if (++done % 2500 === 0) console.log(`${done} fingerprints`);
    if (!b) { missing++; return; }
    try {
      const img = sharp(b).toColourspace('srgb').removeAlpha();
      const g = await img.clone().greyscale().resize(GRAY, GRAY, { fit: 'fill', kernel: 'mitchell' }).raw().toBuffer({ resolveWithObject: true });
      const c = await img.clone().resize(RGB, RGB, { fit: 'fill', kernel: 'mitchell' }).raw().toBuffer({ resolveWithObject: true });
      for (let i = 0; i < GRAY * GRAY; i++) prints[k * PRINT + i] = g.data[i * g.info.channels];
      for (let i = 0; i < RGB * RGB; i++) for (let j = 0; j < 3; j++) prints[k * PRINT + GRAY * GRAY + i * 3 + j] = c.data[i * c.info.channels + Math.min(j, c.info.channels - 1)];
    } catch (e) { missing++; console.log('unreadable', p.id, e.message); }
  });
  await writeFile(f('prints.bin.gz'), gzipSync(prints));
  console.log(`Fingerprints done, ${missing} missing`);
}

if (run.step === 'scan') await scan();
else throw new Error('Unknown step: ' + run.step);
