// Deletes the photos Daniel marked and approved on 2026-12-23. Deleting is permanent.
// Driven by credits/run.json:
//   { "step": "delete-auth-start" }                asks Flickr for a sign-in link with delete access (delete-auth-url.txt)
//   { "step": "delete-auth-finish", "code": "…" }  swaps the code Flickr shows for a token (saved encrypted)
//   { "step": "delete", "limit": 5 }               works through delete-plan.enc, resuming where the last run stopped
// Each photo's owner and upload time must match the plan, or it is left alone. Afterwards it checks what is still there.
// The repo is public, so the plan, token and log are encrypted and only counts are printed.
import { readFile, writeFile } from 'node:fs/promises';
import { createHmac, createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const f = name => new URL(name, new URL('./', import.meta.url));
const run = JSON.parse(await readFile(f('run.json'), 'utf8'));
const USER = JSON.parse(await readFile(f('../sections.json'), 'utf8')).user_id;
const KEY = process.env.FLICKR_API_KEY, SECRET = process.env.FLICKR_API_SECRET;
const API = 'https://api.flickr.com/services/rest/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const aes = createHash('sha256').update('credits:' + SECRET).digest();
async function save(name, value) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', aes, iv);
  const data = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
  await writeFile(f(name), Buffer.concat([iv, c.getAuthTag(), data]));
}
async function load(name, fallback) {
  let b;
  try { b = await readFile(f(name)); } catch (e) { if (fallback !== undefined && e.code === 'ENOENT') return fallback; throw e; }
  const d = createDecipheriv('aes-256-gcm', aes, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString());
}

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
async function api(method, params) {
  await sleep(1050);                                 // stay under Flickr's 3,600 calls an hour
  const body = signed('POST', API, { oauth_token: token.token, method, format: 'json', nojsoncallback: '1', ...params }, token.secret);
  const j = await (await fetch(API, { method: 'POST', body })).json();
  if (j.stat !== 'ok') { const e = new Error(j.message); e.flickr = j.code; throw e; }
  return j;
}
const info = async id => {
  try { return (await api('flickr.photos.getInfo', { photo_id: id })).photo; } catch (e) { if (e.flickr === 1) return null; throw e; }
};

const steps = {
  async 'delete-auth-start'() {
    const r = await signIn('request_token', { oauth_callback: 'oob' });
    await save('delete-pending.enc', { token: r.oauth_token, secret: r.oauth_token_secret });
    await writeFile(f('delete-auth-url.txt'), `https://www.flickr.com/services/oauth/authorize?oauth_token=${r.oauth_token}&perms=delete\n`);
  },
  async 'delete-auth-finish'() {
    const p = await load('delete-pending.enc');
    const r = await signIn('access_token', { oauth_token: p.token, oauth_verifier: String(run.code || '').replace(/\s/g, '') }, p.secret);
    if (r.user_nsid !== USER) throw new Error('Signed in to a different Flickr account');
    await save('delete-token.enc', { token: r.oauth_token, secret: r.oauth_token_secret });
    console.log('Signed in');
  },
  async delete() {
    token = await load('delete-token.enc');
    const plan = await load('delete-plan.enc'), log = await load('delete-log.enc', {});
    const todo = plan.filter(i => !log[i.id] || log[i.id] === 'error').slice(0, Number(run.limit || Infinity));
    let inARow = 0;
    for (const { id, up } of todo) {
      try {
        const p = await info(id);
        if (!p) log[id] = 'already gone';
        else if (p.owner.nsid !== USER || +p.dateuploaded !== up) log[id] = 'not as planned';
        else { await api('flickr.photos.delete', { photo_id: id }); log[id] = 'deleted'; }
        inARow = 0;
      } catch (e) {
        log[id] = 'error';
        console.log('Error', e.flickr ? `${e.flickr} ${e.message}` : e.name);
        if (e.flickr === 98 || e.flickr === 99 || ++inARow >= 3) { console.log('Stopping early'); break; }
      }
      await save('delete-log.enc', log);
    }
    await save('delete-log.enc', log);
    let still = 0;
    for (const { id } of todo) if (log[id] !== 'error' && await info(id)) still++;
    const count = {};
    for (const s of Object.values(log)) count[s] = (count[s] || 0) + 1;
    console.log('So far:', JSON.stringify(count), 'of', plan.length, '| from this run, still on Flickr:', still);
  },
};
if (!steps[run.step]) { console.error('Unknown step'); process.exit(1); }
await steps[run.step]().catch(e => { console.error('Failed:', e.flickr ? `${e.flickr} ${e.message}` : e.message.slice(0, 80)); process.exitCode = 1; });
