// Deletes the duplicate copies Daniel approved on 2026-12-23, after copying anything the keeper is missing.
// This is the only file here that can change Flickr. Deleting is permanent.
// Driven by duplicates/run.json:
//   { "step": "delete-auth-start" }                asks Flickr for a sign-in link with delete access (delete-auth-url.txt).
//   { "step": "delete-auth-finish", "code": "…" }  swaps the code Flickr shows for a token (saved encrypted).
//   { "step": "delete", "limit": 10 }              works through delete-plan.enc, resuming where the last run stopped.
//   { "step": "delete-check" }                     confirms which photos are gone and that every keeper is still there.
// For each photo: check it and its keeper are the ones in the plan, copy tags, title, description and albums across,
// then delete. If any check or copy fails, that photo is left alone and noted.
// The repo is public, so the plan, the token and the log are encrypted and nothing about the photos is printed.
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHmac, createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const dir = new URL('./', import.meta.url);
const f = name => new URL(name, dir);
const run = JSON.parse(await readFile(f('run.json'), 'utf8'));
const USER = JSON.parse(await readFile(new URL('../sections.json', dir), 'utf8')).user_id;
const KEY = process.env.FLICKR_API_KEY, SECRET = process.env.FLICKR_API_SECRET;
if (!KEY || !SECRET) { console.error('Set FLICKR_API_KEY and FLICKR_API_SECRET'); process.exit(1); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const API = 'https://api.flickr.com/services/rest/';
const GAP = 1050;                                   // stay under Flickr's 3,600 calls an hour

// ---------- Encrypted files (same layout as Python's AESGCM: iv, data, tag) ----------
const aes = createHash('sha256').update('duplicates:' + SECRET).digest();
async function save(name, value) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', aes, iv);
  const data = Buffer.concat([c.update(gzipSync(JSON.stringify(value))), c.final()]);
  await writeFile(f(name), Buffer.concat([iv, data, c.getAuthTag()]));
}
async function load(name, fallback) {
  let b;
  try { b = await readFile(f(name)); } catch (e) { if (fallback !== undefined && e.code === 'ENOENT') return fallback; throw e; }
  const d = createDecipheriv('aes-256-gcm', aes, b.subarray(0, 12));
  d.setAuthTag(b.subarray(-16));
  return JSON.parse(gunzipSync(Buffer.concat([d.update(b.subarray(12, -16)), d.final()])));
}

// ---------- Flickr ----------
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
function signed(method, url, params, tokenSecret = '') {
  const p = { oauth_consumer_key: KEY, oauth_nonce: randomBytes(12).toString('hex'), oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_version: '1.0', ...params };
  const base = [method, enc(url), enc(Object.keys(p).sort().map(k => `${enc(k)}=${enc(p[k])}`).join('&'))].join('&');
  p.oauth_signature = createHmac('sha1', `${enc(SECRET)}&${enc(tokenSecret)}`).update(base).digest('base64');
  return new URLSearchParams(p);
}
async function signIn(path, params, secret) {
  const url = 'https://www.flickr.com/services/oauth/' + path;
  const r = await fetch(url + '?' + signed('GET', url, params, secret));
  const body = await r.text();
  if (!r.ok || !body.includes('oauth_token')) throw new Error('Flickr sign-in step was refused');
  return Object.fromEntries(new URLSearchParams(body));
}
let token;
// Only network trouble is retried, and never for a delete: a repeat of any other call is harmless.
async function api(method, params, tries = method === 'flickr.photos.delete' ? 1 : 3) {
  await sleep(GAP);
  let j;
  try {
    const body = signed('POST', API, { oauth_token: token.token, method, format: 'json', nojsoncallback: '1', ...params }, token.secret);
    j = await (await fetch(API, { method: 'POST', body })).json();
  } catch (e) {
    if (tries <= 1) throw e;
    await sleep(5000);
    return api(method, params, tries - 1);
  }
  if (j.stat !== 'ok') { const e = new Error(j.message); e.flickr = j.code; throw e; }
  return j;
}
const info = async id => {
  try { return (await api('flickr.photos.getInfo', { photo_id: id })).photo; } catch (e) { if (e.flickr === 1) return null; throw e; }
};

// ---------- Steps ----------
async function authStart() {
  const r = await signIn('request_token', { oauth_callback: 'oob' });
  await save('delete-pending.enc', { token: r.oauth_token, secret: r.oauth_token_secret });
  await writeFile(f('delete-auth-url.txt'), `https://www.flickr.com/services/oauth/authorize?oauth_token=${r.oauth_token}&perms=delete\n`);
}
async function authFinish() {
  const p = await load('delete-pending.enc');
  const r = await signIn('access_token', { oauth_token: p.token, oauth_verifier: String(run.code || '').replace(/\s/g, '') }, p.secret);
  if (r.user_nsid !== USER) throw new Error('Signed in to a different Flickr account');
  await save('delete-token.enc', { token: r.oauth_token, secret: r.oauth_token_secret });
  token = await load('delete-token.enc');
  await api('flickr.test.login', {});
  console.log('Signed in');
}

async function handle(item) {
  const [gone, keep] = [await info(item.id), await info(item.keep)];
  if (!keep || keep.owner.nsid !== USER || +keep.dateuploaded !== item.keepUp) return { status: 'left', why: 'keeper not as planned' };
  if (!gone) return { status: 'already gone' };
  if (gone.owner.nsid !== USER || +gone.dateuploaded !== item.up || gone.id === keep.id) return { status: 'left', why: 'photo not as planned' };

  const copied = {};
  const have = new Set(keep.tags.tag.map(t => t._content));
  const tags = gone.tags.tag.filter(t => !have.has(t._content) && !t.machine_tag).map(t => t.raw);
  if (tags.length) {
    await api('flickr.photos.addTags', { photo_id: keep.id, tags: tags.map(t => `"${t.replace(/"/g, '')}"`).join(' ') });
    copied.tags = tags;
  }
  const title = item.title && keep.title._content === item.oldTitle ? item.title : null;
  const desc = item.desc && !keep.description._content ? gone.description._content : null;
  if (title || desc) {
    await api('flickr.photos.setMeta', { photo_id: keep.id, title: title || keep.title._content, description: desc || keep.description._content });
    Object.assign(copied, title && { title, oldTitle: item.oldTitle }, desc && { desc });
  }
  for (const album of item.albums) {
    try { await api('flickr.photosets.addPhoto', { photoset_id: album, photo_id: keep.id }); }
    catch (e) {
      if (e.flickr === 4) continue;                  // 4: Flickr's own "Auto Upload" album, which can't be added to
      if (e.flickr !== 3) throw e;                   // 3: already in that album
    }
    (copied.albums ||= []).push(album);
  }
  await api('flickr.photos.delete', { photo_id: gone.id });
  return { status: 'deleted', copied };
}

async function remove() {
  token = await load('delete-token.enc');
  const plan = await load('delete-plan.enc');
  const doomed = new Set(plan.map(i => i.id));
  if (doomed.size !== plan.length || plan.some(i => doomed.has(i.keep))) throw new Error('The plan would delete a keeper');
  const log = await load('delete-log.enc', {});
  const finished = i => log[i.id] && log[i.id].status !== 'error';
  const todo = plan.filter(i => !finished(i)).slice(0, Number(run.limit || Infinity));
  const stopAt = Date.now() + 5 * 3600e3;           // GitHub stops jobs at 6 hours
  let n = 0, inARow = 0;
  for (const item of todo) {
    if (Date.now() > stopAt) break;
    try { log[item.id] = await handle(item); inARow = 0; } catch (e) {
      log[item.id] = { status: 'error', why: e.flickr ? `${e.flickr} ${e.message}` : e.name };
      if (e.flickr === 98 || e.flickr === 99 || ++inARow >= 5) { console.log('Stopping early'); break; }
    }
    if (++n % 50 === 0) { await save('delete-log.enc', log); console.log(`${n} of ${todo.length}`); }
  }
  await save('delete-log.enc', log);
  const count = {};
  for (const l of Object.values(log)) count[l.status] = (count[l.status] || 0) + 1;
  console.log('So far:', JSON.stringify(count), 'of', plan.length);
}

async function check() {
  token = await load('delete-token.enc');
  const plan = await load('delete-plan.enc');
  const here = new Set();
  for (let page = 1, n = 1; page <= n; page++) {
    const j = await api('flickr.people.getPhotos', { user_id: USER, per_page: '500', page: String(page) });
    n = j.photos.pages;
    for (const p of j.photos.photo) here.add(p.id);
  }
  const missing = [...new Set(plan.map(i => i.keep))].filter(id => !here.has(id));
  await save('delete-check.enc', { total: here.size, stillHere: plan.filter(i => here.has(i.id)).map(i => i.id), missingKeepers: missing });
  console.log('Checked');
}

const steps = { 'delete-auth-start': authStart, 'delete-auth-finish': authFinish, delete: remove, 'delete-check': check };
if (!steps[run.step]) { console.error('Unknown step'); process.exit(1); }
await steps[run.step]().catch(e => { console.error('Failed:', e.flickr ? `${e.flickr} ${e.message}` : e.message.slice(0, 80)); process.exitCode = 1; });
