// Makes the private Flickr photos Daniel approved public. This is the only change it can make: ALLOWED below.
// Driven by publish/run.json: { "step": "check" } reads each photo's settings and changes nothing;
// { "step": "publish", "limit": 5 } makes the next ones public, resuming where the last run stopped.
// The repo is public, so the list (publish/plan.enc) and log (publish/log.enc) are encrypted and no photo is named in the output.
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHmac, createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALLOWED = new Set(['flickr.photos.getInfo', 'flickr.photos.getPerms', 'flickr.photos.setPerms']);
const f = name => new URL(name, import.meta.url);
const run = JSON.parse(await readFile(f('run.json'), 'utf8'));
const USER = JSON.parse(await readFile(f('../sections.json'), 'utf8')).user_id;
const KEY = process.env.FLICKR_API_KEY, SECRET = process.env.FLICKR_API_SECRET;
const API = 'https://api.flickr.com/services/rest/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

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
// Flickr sign-in saved by the title-tags tool (iv, tag, data; base64)
const tb = Buffer.from((await readFile(process.env.TOKEN_FILE, 'utf8')).trim(), 'base64');
const td = createDecipheriv('aes-256-gcm', createHash('sha256').update('title-tags:' + SECRET).digest(), tb.subarray(0, 12));
td.setAuthTag(tb.subarray(12, 28));
const token = JSON.parse(Buffer.concat([td.update(tb.subarray(28)), td.final()]).toString());

const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
async function api(method, params, tries = 3) {
  if (!ALLOWED.has(method)) throw new Error('Not allowed: ' + method);
  await sleep(1050);                                 // stay under Flickr's 3,600 calls an hour
  let j;
  try {
    const p = { method, format: 'json', nojsoncallback: '1', ...params, oauth_consumer_key: KEY, oauth_token: token.token, oauth_nonce: randomBytes(12).toString('hex'),
      oauth_signature_method: 'HMAC-SHA1', oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_version: '1.0' };
    const base = ['POST', enc(API), enc(Object.keys(p).sort().map(k => `${enc(k)}=${enc(p[k])}`).join('&'))].join('&');
    p.oauth_signature = createHmac('sha1', `${enc(SECRET)}&${enc(token.secret)}`).update(base).digest('base64');
    j = await (await fetch(API, { method: 'POST', body: new URLSearchParams(p) })).json();
  } catch (e) { if (tries <= 1) throw e; await sleep(5000); return api(method, params, tries - 1); }
  if (j.stat !== 'ok') { const e = new Error(j.message); e.flickr = j.code; throw e; }
  return j;
}

const plan = await load('plan.enc');                 // [{ id, uploaded }]
const log = await load('log.enc', {});
const n = {};
const todo = plan.filter(p => run.step === 'check' || log[p.id]?.status !== 'public').slice(0, Number(run.limit || Infinity));
try {
  for (const p of todo) {
    let status;
    try {
      const i = (await api('flickr.photos.getInfo', { photo_id: p.id })).photo;
      if (i.owner.nsid !== USER || +i.dateuploaded !== p.uploaded) status = 'not as planned';
      else {
        const was = (await api('flickr.photos.getPerms', { photo_id: p.id })).perms;
        if (was.ispublic) status = 'public';
        else if (run.step !== 'publish') status = 'private';
        else {
          log[p.id] = { was };                       // kept so it can be put back
          await api('flickr.photos.setPerms', { photo_id: p.id, is_public: '1', is_friend: '0', is_family: '0', perm_comment: String(was.permcomment), perm_addmeta: String(was.permaddmeta) });
          status = (await api('flickr.photos.getPerms', { photo_id: p.id })).perms.ispublic ? 'public' : 'still private';
        }
      }
    } catch (e) { status = e.flickr ? `Flickr error ${e.flickr}` : 'network error'; }
    log[p.id] = { ...log[p.id], status };
    n[status] = (n[status] || 0) + 1;
  }
} finally { await save('log.enc', log); }
console.log(`${run.step}: ${todo.length} of ${plan.length}`, JSON.stringify(n));
