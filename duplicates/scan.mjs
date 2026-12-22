// Finds duplicate photos on Daniel's Flickr. READ-ONLY: every Flickr call goes through READ_ONLY below,
// so it cannot change or delete anything.
// Driven by duplicates/run.json:
//   { "step": "scan" }     lists every public photo with its details and albums (photos.json.gz), and takes a
//                          small fingerprint of each image (prints.bin.gz, in the same order).
//   { "step": "scan-private" }  the same for photos that aren't public, using the saved Flickr sign-in.
//                          This repo is public, so the results are saved only encrypted (private.enc), readable
//                          with a key kept outside the repo, and nothing about the photos is logged.
//   { "step": "verify" }   compares the likely pairs closely (verify.py) and gets the size of every original.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHmac, createHash, createCipheriv, createDecipheriv, publicEncrypt, randomBytes } from 'node:crypto';
import sharp from 'sharp';

const KEY = process.env.FLICKR_API_KEY;
if (!KEY) { console.error('Set FLICKR_API_KEY'); process.exit(1); }
const dir = new URL('./', import.meta.url);
const f = name => new URL(name, dir);
const json = async url => JSON.parse(await readFile(url, 'utf8'));
const USER = (await json(new URL('../sections.json', dir))).user_id;
const run = await json(f('run.json'));
let quiet = false;      // true for the private scan: nothing about the photos may reach the public log
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- Flickr sign-in (private scan only) ----------
const READ_ONLY = new Set(['flickr.people.getPublicPhotos', 'flickr.people.getPhotos', 'flickr.photosets.getList', 'flickr.photosets.getPhotos']);
const SECRET = process.env.FLICKR_API_SECRET || '';
let token = null;      // set by scanPrivate; calls are signed when it is
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
// The token was saved by the title-tags tool, encrypted with a key derived from FLICKR_API_SECRET.
function openToken(b64) {
  const b = Buffer.from(b64.trim(), 'base64');
  const d = createDecipheriv('aes-256-gcm', createHash('sha256').update('title-tags:' + SECRET).digest(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString());
}
function query(method, params) {
  const p = { method, format: 'json', nojsoncallback: '1', ...params };
  if (!token) return new URLSearchParams({ ...p, api_key: KEY });
  Object.assign(p, { oauth_consumer_key: KEY, oauth_token: token.token, oauth_nonce: randomBytes(12).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1', oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_version: '1.0' });
  const base = ['GET', enc('https://api.flickr.com/services/rest/'), enc(Object.keys(p).sort().map(k => `${enc(k)}=${enc(p[k])}`).join('&'))].join('&');
  p.oauth_signature = createHmac('sha1', `${enc(SECRET)}&${enc(token.secret)}`).update(base).digest('base64');
  return new URLSearchParams(p);
}
// Encrypts for the holder of the private half of public-key.pem. Padded so the size doesn't show how much is inside.
const PAD = 4 * 1024 * 1024;
async function seal(name, data) {
  const key = randomBytes(32), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const len = Buffer.alloc(8);
  len.writeBigUInt64BE(BigInt(data.length));
  const padded = Buffer.concat([len, data, Buffer.alloc(PAD - ((data.length + 8) % PAD))]);
  const body = Buffer.concat([c.update(padded), c.final()]);
  await writeFile(f(name), Buffer.concat([publicEncrypt({ key: await readFile(f('public-key.pem')), oaepHash: 'sha256' }, key), iv, c.getAuthTag(), body]));
}

async function call(method, params, tries = 4) {
  if (!READ_ONLY.has(method)) throw new Error('Not a read-only method: ' + method);
  try {
    const j = await (await fetch('https://api.flickr.com/services/rest/?' + query(method, params))).json();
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
    if (tries <= 1) { quiet || console.log('gave up on', url, e.message); return null; }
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

async function collect() {
  const extras = 'date_taken,date_upload,tags,views,count_faves,count_comments,description,media,original_format,o_dims,' + SIZES.map(s => 'url_' + s).join(',');
  // The private scan covers everything the public one didn't see
  const seen = new Set(quiet ? JSON.parse(gunzipSync(await readFile(f('photos.json.gz')))).photos.map(p => p.id) : []);
  const all = (await pages(quiet ? 'flickr.people.getPhotos' : 'flickr.people.getPublicPhotos', { user_id: USER, extras }, 'photos'))
    .filter(p => p.media !== 'video' && !seen.has(p.id) && seen.add(p.id));
  if (!quiet) {
    console.log(`Public photos: ${all.length}`);
    console.log('Fields on one photo:', Object.keys(all[0]).join(' '));
  }

  const albums = {}, inAlbums = new Map();
  for (let page = 1, n = 1; page <= n; page++) {
    const j = await call('flickr.photosets.getList', { user_id: USER, per_page: '500', page: String(page) });
    n = j.photosets.pages;
    for (const s of j.photosets.photoset) albums[s.id] = s.title._content;
  }
  for (const id of Object.keys(albums))
    for (const p of await pages('flickr.photosets.getPhotos', { photoset_id: id, user_id: USER }, 'photoset'))
      inAlbums.set(p.id, [...(inAlbums.get(p.id) || []), id]);
  if (!quiet) console.log(`Albums: ${Object.keys(albums).length}`);

  const photos = all.map(p => {
    const big = SIZES.filter(s => p['url_' + s]).map(s => [+p['width_' + s], +p['height_' + s], s]).sort((a, b) => b[0] * b[1] - a[0] * a[1])[0] || [0, 0, ''];
    return {
      id: p.id, public: +(p.ispublic ?? 1), server: p.server, secret: p.secret, title: p.title, taken: p.datetaken, takenUnknown: +p.datetakenunknown || 0, gran: +p.datetakengranularity || 0,
      uploaded: +p.dateupload, views: +p.views || 0, faves: +p.count_faves || 0, comments: +p.count_comments || 0,
      tags: p.tags || '', desc: (p.description?._content || '').trim().slice(0, 300), ow: +p.o_width || 0, oh: +p.o_height || 0,
      w: big[0], h: big[1], size: big[2], albums: inAlbums.get(p.id) || [],
    };
  });
  const prints = Buffer.alloc(all.length * PRINT);
  let missing = 0, done = 0;
  await pool(all, 16, async (p, k) => {
    const url = p.url_n || p.url_m || p.url_z || p.url_t;
    const b = url && await image(url);
    if (++done % 2500 === 0 && !quiet) console.log(`${done} fingerprints`);
    if (!b) { missing++; return; }
    try {
      const img = sharp(b).toColourspace('srgb').removeAlpha();
      const g = await img.clone().greyscale().resize(GRAY, GRAY, { fit: 'fill', kernel: 'mitchell' }).raw().toBuffer({ resolveWithObject: true });
      const c = await img.clone().resize(RGB, RGB, { fit: 'fill', kernel: 'mitchell' }).raw().toBuffer({ resolveWithObject: true });
      for (let i = 0; i < GRAY * GRAY; i++) prints[k * PRINT + i] = g.data[i * g.info.channels];
      for (let i = 0; i < RGB * RGB; i++) for (let j = 0; j < 3; j++) prints[k * PRINT + GRAY * GRAY + i * 3 + j] = c.data[i * c.info.channels + Math.min(j, c.info.channels - 1)];
    } catch (e) { missing++; quiet || console.log('unreadable', p.id, e.message); }
  });
  if (!quiet) console.log(`Fingerprints done, ${missing} missing`);
  return { albums, photos, prints, missing, inAlbums };
}

async function scan() {
  const { albums, photos, prints } = await collect();
  await writeFile(f('photos.json.gz'), gzipSync(JSON.stringify({ albums, photos })));
  await writeFile(f('prints.bin.gz'), gzipSync(prints));
}

async function scanPrivate() {
  quiet = true;
  token = openToken(await readFile(process.env.TOKEN_FILE, 'utf8'));
  const { albums, photos, prints, missing, inAlbums } = await collect();
  // returnKey lets the review step send the pairs to check back here encrypted too
  const returnKey = createHash('sha256').update('duplicates:' + SECRET).digest('hex');
  await seal('private.enc', gzipSync(JSON.stringify({ albums, photos, missing, albumsOf: [...inAlbums], returnKey, prints: prints.toString('base64') })));
  console.log('Private scan saved, encrypted');
}

// Flickr only shows an original's true size to its owner, so this uses the sign-in too.
async function originals() {
  quiet = true;
  token = openToken(await readFile(process.env.TOKEN_FILE, 'utf8'));
  const all = await pages('flickr.people.getPhotos', { user_id: USER, extras: 'o_dims,url_o,original_format' }, 'photos');
  await seal('originals.enc', gzipSync(JSON.stringify(Object.fromEntries(all.map(p => [p.id, [+p.o_width || +p.width_o || 0, +p.o_height || +p.height_o || 0, p.originalformat || '']])))));
  console.log('Original sizes saved, encrypted');
}

if (run.step === 'scan') await scan();
else if (run.step === 'scan-private' || run.step === 'verify')
  await (run.step === 'verify' ? originals() : scanPrivate()).catch(e => { console.error('Failed:', e.flickr ? e.message : e.name); process.exit(1); });
else throw new Error('Unknown step: ' + run.step);
