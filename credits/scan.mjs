// Collects who each photo on Daniel's Flickr is credited to: title, description, tags, and the credit fields
// embedded in the file (EXIF, IPTC, XMP). It reads Flickr's 1024px copies, which keep those fields and
// are served much faster than the originals. READ-ONLY: it cannot change or delete anything.
// Driven by credits/run.json (public photos only):
//   { "step": "public", "limit": 0 }   reads every public photo's credits
//   { "step": "key" }                  saves the key that locks lists sent back here (ids.enc)
//   { "step": "thumbs" }               gets small previews of the photos listed in ids.enc
// This repo is public, so results are saved only encrypted (<step>.enc) and only counts are logged.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHmac, createHash, createCipheriv, createDecipheriv, publicEncrypt, randomBytes } from 'node:crypto';

const KEY = process.env.FLICKR_API_KEY, SECRET = process.env.FLICKR_API_SECRET;
const f = name => new URL(name, new URL('./', import.meta.url));
const run = JSON.parse(await readFile(f('run.json'), 'utf8'));
const USER = JSON.parse(await readFile(f('../sections.json'), 'utf8')).user_id;
const READ_ONLY = new Set(['flickr.people.getPhotos', 'flickr.photosets.getList', 'flickr.photosets.getPhotos']);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

// The sign-in was saved by the title-tags tool, encrypted with a key derived from FLICKR_API_SECRET.
function openToken(b64) {
  const b = Buffer.from(b64.trim(), 'base64');
  const d = createDecipheriv('aes-256-gcm', createHash('sha256').update('title-tags:' + SECRET).digest(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString());
}
const token = openToken(await readFile(process.env.TOKEN_FILE, 'utf8'));

async function call(method, params, tries = 4) {
  if (!READ_ONLY.has(method)) throw new Error('Not a read-only method: ' + method);
  const p = { method, format: 'json', nojsoncallback: '1', ...params, oauth_consumer_key: KEY, oauth_token: token.token,
    oauth_nonce: randomBytes(12).toString('hex'), oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_version: '1.0' };
  const base = ['GET', enc('https://api.flickr.com/services/rest/'), enc(Object.keys(p).sort().map(k => `${enc(k)}=${enc(p[k])}`).join('&'))].join('&');
  p.oauth_signature = createHmac('sha1', `${enc(SECRET)}&${enc(token.secret)}`).update(base).digest('base64');
  try {
    const j = await (await fetch('https://api.flickr.com/services/rest/?' + new URLSearchParams(p))).json();
    if (j.stat !== 'ok') throw new Error(`${method}: ${j.message}`);
    return j;
  } catch (e) {
    if (tries <= 1) throw e;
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

// Encrypts for the holder of the private half of public-key.pem. Padded so the size doesn't show how much is inside.
const PAD = 4 * 1024 * 1024;
async function seal(name, data) {
  const key = randomBytes(32), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const len = Buffer.alloc(8);
  len.writeBigUInt64BE(BigInt(data.length));
  const body = Buffer.concat([c.update(Buffer.concat([len, data, Buffer.alloc(PAD - ((data.length + 8) % PAD))])), c.final()]);
  await writeFile(f(name), Buffer.concat([publicEncrypt({ key: await readFile(f('public-key.pem')), oaepHash: 'sha256' }, key), iv, c.getAuthTag(), body]));
}

// The start of a JPEG up to the image data, which is where all the credit fields are.
// Returns the bytes needed if the header runs past the end of what was fetched.
function header(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return { data: b };
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return { data: b.subarray(0, i) };
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xda) return { data: b.subarray(0, i) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return { more: i + 65536 };
}
const seen = {};      // how Flickr answered, for the log
async function fetchHeader(url, size = 131072, tries = 5) {
  try {
    const r = await fetch(url, { headers: { Range: `bytes=0-${size - 1}` }, signal: AbortSignal.timeout(30000) });
    seen[r.status] = (seen[r.status] || 0) + 1;
    if (r.status === 429) await sleep(Math.min(+r.headers.get('retry-after') || 20, 120) * 1000);
    if (r.status === 404 || r.status === 410) return null;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const chunks = [];
    let n = 0;
    for await (const c of r.body) { chunks.push(c); n += c.length; if (n >= size) break; }
    const b = Buffer.concat(chunks), h = header(b);
    if (h.data) return h.data;
    if (n < size || size > 8e6) return b;
    return fetchHeader(url, Math.max(h.more, size * 2), tries);
  } catch (e) {
    if (!/^HTTP/.test(e.message)) seen[e.name] = (seen[e.name] || 0) + 1;
    if (tries <= 1) return null;
    await sleep(2000 * (6 - tries));
    return fetchHeader(url, size, tries - 1);
  }
}
async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) await fn(items[i++]); }));
}

const FIELDS = ['Artist', 'XPAuthor', 'Copyright', 'CopyrightNotice', 'By-line', 'By-lineTitle', 'Credit', 'Source', 'Writer-Editor', 'Contact',
  'Creator', 'Rights', 'Owner', 'UsageTerms', 'WebStatement', 'AuthorsPosition', 'CaptionWriter', 'CreatorWorkURL', 'CreatorWorkEmail', 'CopyrightOwnerName',
  'ImageCreatorName', 'OwnerName', 'CameraOwnerName', 'SerialNumber', 'InternalSerialNumber', 'Make', 'Model', 'Caption-Abstract', 'ImageDescription', 'Description',
  'Headline', 'Title', 'ObjectName', 'SpecialInstructions', 'Instructions', 'UserComment', 'Comment', 'OriginalTransmissionReference', 'PreservedFileName',
  'RawFileName', 'DateTimeOriginal', 'Software', 'CreatorTool'];

const RETURN_KEY = createHash('sha256').update('credits:' + SECRET).digest();
// ids.enc is iv + tag + AES-256-GCM of {id: preview URL}, locked with RETURN_KEY
async function thumbs() {
  const b = Buffer.from((await readFile(f('ids.enc'), 'utf8')).trim(), 'base64');
  const d = createDecipheriv('aes-256-gcm', RETURN_KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  const list = Object.entries(JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString()));
  const out = {};
  await pool(list, 16, async ([id, url]) => {
    if (new URL(url).hostname !== 'live.staticflickr.com') return;
    const r = await fetch(url);
    if (r.ok) out[id] = Buffer.from(await r.arrayBuffer()).toString('base64');
  });
  console.log(`Previews: ${Object.keys(out).length} of ${list.length}`);
  await seal('thumbs.enc', gzipSync(JSON.stringify(out)));
}

async function readTags(tmp) {
  // exiftool returns an error code when any one file has no metadata, but still prints the rest
  const { stdout } = await promisify(execFile)('exiftool', ['-json', '-G1', '-a', '-q', '-q', '-m', ...FIELDS.map(x => '-' + x), tmp], { maxBuffer: 1 << 29 })
    .catch(e => { if (e.stdout) return e; throw new Error('exiftool failed'); });
  return JSON.parse(stdout || '[]');
}

async function main() {
  if (run.step === 'key') return seal('key.enc', gzipSync(JSON.stringify({ key: RETURN_KEY.toString('hex') })));
  if (run.step === 'thumbs') return thumbs();
  if (run.step !== 'public') throw new Error('Unknown step');
  let all = (await pages('flickr.people.getPhotos', { user_id: USER, extras: 'date_taken,date_upload,tags,description,media,original_format,views,url_o,url_k,url_l,url_n,url_m' }, 'photos'))
    .filter(p => p.media !== 'video' && +p.ispublic);
  all = [...new Map(all.map(p => [p.id, p])).values()];
  if (run.limit) { const step = Math.max(1, Math.floor(all.length / run.limit)); all = all.filter((_, i) => i % step === 0); }
  const [shard, of] = (process.env.SHARD || '0/1').split('/').map(Number);
  all = all.filter(p => Number(BigInt(p.id) % BigInt(of)) === shard);
  console.log(`Photos to check: ${all.length}`);

  const tmp = `${process.env.RUNNER_TEMP || '/tmp'}/heads`;
  const embedded = {};
  let noFile = 0;
  for (let at = 0; at < all.length; at += 500) {
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    await pool(all.slice(at, at + 500), 8, async p => {
      const b = (p.url_l || p.url_k || p.url_o) && await fetchHeader(p.url_l || p.url_k || p.url_o);
      if (!b) { noFile++; return; }
      await writeFile(`${tmp}/${p.id}.jpg`, b);
    });
    for (const { SourceFile, ...rest } of await readTags(tmp)) embedded[SourceFile.split('/').pop().replace('.jpg', '')] = rest;
    console.log(`${Math.min(at + 500, all.length)} checked ${JSON.stringify(seen)}`);
  }
  // Flickr's copies drop the XMP fields and camera details, so check the original of anything with no credit so far
  const NAMES = /:(Artist|XPAuthor|Copyright|CopyrightNotice|By-line|Credit|Source|Creator|Rights)$/;
  const bare = all.filter(p => p.url_o && !Object.entries(embedded[p.id] || {}).some(([k, v]) => NAMES.test(k) && String(v).trim()));
  await rm(tmp, { recursive: true, force: true });
  await mkdir(tmp, { recursive: true });
  let gave = 0;
  await pool(bare, 3, async p => { const b = await fetchHeader(p.url_o); if (b) await writeFile(`${tmp}/${p.id}.jpg`, b); else gave++; });
  for (const { SourceFile, ...rest } of await readTags(tmp)) embedded[SourceFile.split('/').pop().replace('.jpg', '')] = { ...rest, original: 1 };
  console.log(`Originals checked: ${bare.length - gave} of ${bare.length} ${JSON.stringify(seen)}`);
  console.log(`Files read: ${all.length - noFile}, not readable: ${noFile}`);
  const photos = all.map(p => ({ id: p.id, public: +p.ispublic, title: p.title, desc: p.description?._content || '', tags: p.tags || '', taken: p.datetaken,
    uploaded: +p.dateupload, views: +p.views || 0, thumb: p.url_n || p.url_m || '', original: !!p.url_o, file: embedded[p.id] || null }));
  await seal(`public-${shard}.enc`, gzipSync(JSON.stringify({ photos })));
  console.log('Saved, encrypted');
}
await main().catch(e => { console.error('Failed:', e.message?.startsWith('flickr.') || /exiftool|Unknown/.test(e.message) ? e.message : e.name); process.exit(1); });
