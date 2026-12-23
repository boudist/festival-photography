// Copies each Flickr photo's title in as tags, e.g. "Flume - Fremantle Laneway Festival 2016"
// becomes the tags "flume" and "fremantle laneway festival 2016".
// See title-tags/README.md. Driven by title-tags/run.json (step: preview | auth-start | auth-finish | write).
//
//   preview      reads every public photo, works out the tags, writes title-tags/plan.json + preview.html.
//                Nothing is written to Flickr.
//   auth-start   asks Flickr for a sign-in link (write access) and saves it to title-tags/auth-url.txt.
//   auth-finish  swaps the code Flickr shows after sign-in for a lasting token (saved encrypted).
//   write        adds the planned tags to Flickr, oldest-first, resuming where the last run stopped.
//
// Env: FLICKR_API_KEY, FLICKR_API_SECRET, ANTHROPIC_API_KEY (preview only, for messy titles).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHmac, createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const root = new URL('../', import.meta.url);
const dir = new URL('title-tags/', root);
const f = name => new URL(name, dir);
const readJson = async (name, fallback) => { try { return JSON.parse(await readFile(f(name), 'utf8')); } catch { return fallback; } };
const cfg = JSON.parse(await readFile(new URL('sections.json', root)));
const USER = cfg.user_id;
const KEY = process.env.FLICKR_API_KEY;
const SECRET = process.env.FLICKR_API_SECRET || '';
const run = await readJson('run.json', { step: 'preview' });
await mkdir(dir, { recursive: true });

// ---------- Flickr (read) ----------
async function call(method, params, tries = 3) {
  const q = new URLSearchParams({ method, api_key: KEY, format: 'json', nojsoncallback: '1', ...params });
  try {
    const j = await (await fetch('https://api.flickr.com/services/rest/?' + q)).json();
    if (j.stat !== 'ok') { const e = new Error(`${method}: ${j.message}`); e.flickr = j.code; throw e; }
    return j;
  } catch (e) {
    if (e.flickr || tries <= 1) throw e;
    await new Promise(r => setTimeout(r, 3000));
    return call(method, params, tries - 1);
  }
}

// ---------- Title rules ----------
export const norm = t => t.toLowerCase().replace(/[^a-z0-9]/g, '');
const SMALL = new Set(['the', 'of', 'and', 'in', 'a', 'an', 'for', 'to', 'on', 'vs', 'de', 'la', 'le', 'el', 'y', 'und', 'with', 'n']);
// Words that make a title a description rather than a name.
const GENERIC = /\b(class photo|crowd|audience|backstage|portrait|merch|untitled|photo pit|press conference)\b/i;

// Camera filenames and number-only titles: no tags.
export const isJunk = t =>
  !t || /^(img|dsc|dscf|dscn|_mg|_dsc|p\d|untitled|photo|image|pict|db)[\s_\-]*\d*(\.\w+)?$/i.test(t) ||
  /^[\d\s_\-.()]+(\.(jpe?g|png|tiff?))?$/i.test(t) ||
  /^[_\-]?[a-z0-9]*\d[a-z0-9]*\.(jpe?g|png|tiff?|nef|cr2)$/i.test(t);   // _E0C0995.jpg

// "kings-of-leon-027.JPG", "big-day-out-08-0532", "gnarls-barkley_DB3.JPG" -> "kings of leon" etc.
export function fromFilename(t) {
  if (/\s/.test(t.replace(/\s*\(\d+\)\s*(\.\w+)?$/, '')) || !/[-_]/.test(t)) return null;
  let s = t.replace(/\.(jpe?g|png|tiff?|nef|cr2)$/i, '').replace(/\s*\(\d+\)$/, '').replace(/_db\d*$/i, '');
  const words = s.split(/[-_]+/).filter(Boolean);
  while (words.length && /^(\d+|db\d*|day\d+|\d+[a-z]?)$/i.test(words[words.length - 1])) words.pop();
  if (!words.length || words.every(w => /\d/.test(w))) return [];
  return [words.join(' ').toLowerCase()];
}

// "kings-of-leon-027.JPG" -> "Kings of Leon 027". Only for filename-style titles; null otherwise.
export function fixTitle(t) {
  t = (t || '').trim();
  if (isJunk(t)) return null;
  if (!fromFilename(t)?.length) {
    // Titles with spaces that still end in a file extension: "Sydney Laneway Festival_2015_credit-Daniel_Boud_003.jpg"
    if (!/\.(jpe?g|png|tiff?|nef|cr2)$/i.test(t)) return null;
    let s = t.replace(/\.(jpe?g|png|tiff?|nef|cr2)$/i, '').replace(/[\s_-]*credit[\s_:-]*daniel[\s_-]*boud/ig, ' ')
      .replace(/_+/g, ' ').replace(/\s+-\s+(?=-|\d|$)/g, ' ').replace(/\s+/g, ' ').replace(/\s-(?=\d)/g, ' ').replace(/[\s-]+$/, '').trim();
    if (s === s.toLowerCase()) s = s.replace(/\b[a-z]/g, c => c.toUpperCase());
    return s && s !== t ? s : null;
  }
  const words = t.replace(/\.(jpe?g|png|tiff?|nef|cr2)$/i, '').split(/[-_\s]+/).filter(Boolean);
  const out = words.map((w, i) => {
    if (/\d/.test(w) || /^\(.*\)$/.test(w)) return w;                           // 027, day1, (47)
    if (w.length > 1 && w === w.toUpperCase()) return w;                          // JET, DIVA stay capitals
    if (i > 0 && SMALL.has(w.toLowerCase())) return w.toLowerCase();
    return w[0].toUpperCase() + w.slice(1).toLowerCase();
  }).join(' ');
  return out === t ? null : out;
}

// A part is a clean name when it's 1-6 words (2+ if it's the whole title) and every word is
// capitalised (or a small joining word). One-word titles go to Haiku: "Matt" vs "Flume" needs judgement.
const isCleanName = (p, alone) => {
  const w = p.split(/\s+/);
  if (w.length < (alone ? 2 : 1) || w.length > 6 || GENERIC.test(p)) return false;
  return w.every((x, i) => /^[A-Z0-9!&'"(]/.test(x) || (i > 0 && SMALL.has(x.toLowerCase())));
};

// Returns { kind: 'junk' | 'rule' | 'haiku', tags? }
export function byRules(title) {
  const t = (title || '').trim();
  if (isJunk(t)) return { kind: 'junk' };
  const fn = fromFilename(t);
  if (fn) return fn.length ? { kind: 'rule', tags: fn } : { kind: 'junk' };
  // Single-part titles ("Model Casting" vs "Romance Was Born") need judgement, so they go to Haiku.
  const parts = t.split(/\s+[-–—|]\s+|\s*\|\s*|\s+(?:at|with|featuring|feat\.?|ft\.?)\s+/i).map(s => s.trim()).filter(Boolean)
    .filter(x => !/^[\d\s/.\-]+$/.test(x));                                      // drop dates like 7/1/2006
  if (parts.length > 1 && parts.every(x => isCleanName(x, false))) return { kind: 'rule', tags: parts.map(p => p.toLowerCase()) };
  if (parts.length === 1 && t.includes(' - ') && isCleanName(parts[0], false)) return { kind: 'rule', tags: [parts[0].toLowerCase()] };
  return { kind: 'haiku' };
}

// ---------- Claude Haiku for messy titles ----------
const HAIKU_PROMPT = `These are photo titles from a Sydney music festival and live-events photographer's Flickr.
For each title, list the proper names in it that people would browse by: artists, bands, DJs, performers,
festivals, events, stages, venues and cities. Copy each name as written in the title, in lowercase.
Keep a year that's attached to an event name ("laneway festival 2018").
Leave out descriptions and generic words ("crowd surfing", "the photo pit", "class photo").
Leave out first names on their own ("Matt", "Amy") and names of people who aren't performers or public figures.
If a title has no such names, return an empty list for it. When unsure, leave it out.`;

async function haikuTags(titles) {
  const cache = await readJson('haiku-cache.json', {});
  const todo = [...new Set(titles)].filter(t => !(t in cache));
  if (todo.length && !process.env.ANTHROPIC_API_KEY) {
    console.log(`${todo.length} messy titles are waiting for Claude Haiku (no ANTHROPIC_API_KEY yet).`);
    return cache;
  }
  if (todo.length) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const client = new Anthropic();
    const schema = {
      type: 'object', additionalProperties: false, required: ['results'],
      properties: { results: { type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['i', 'tags'],
        properties: { i: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' } } } } } },
    };
    for (let s = 0; s < todo.length; s += 100) {
      const chunk = todo.slice(s, s + 100);
      try {
        const res = await client.messages.create({
          model: 'claude-haiku-5-5',
          max_tokens: 16000,
          output_config: { effort: 'low', format: { type: 'json_schema', schema } },
          system: HAIKU_PROMPT,
          messages: [{ role: 'user', content: chunk.map((t, i) => `${i}\t${t}`).join('\n') }],
        });
        if (res.stop_reason === 'refusal') { console.log(`Haiku declined a chunk at ${s}; those titles get no tags.`); chunk.forEach(t => (cache[t] = [])); continue; }
        const text = res.content.find(b => b.type === 'text')?.text || '{"results":[]}';
        const out = JSON.parse(text).results || [];
        chunk.forEach((t, i) => (cache[t] = (out.find(r => r.i === i)?.tags || []).map(x => x.trim().toLowerCase()).filter(Boolean)));
      } catch (e) {
        console.log(`Haiku chunk at ${s} failed (${e.message}); will retry next preview.`);
      }
      console.log(`Haiku: ${Math.min(s + 100, todo.length)}/${todo.length}`);
      await writeFile(f('haiku-cache.json'), JSON.stringify(cache, null, 0));
    }
  }
  return cache;
}

// ---------- Flickr OAuth 1.0a (write) ----------
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
function sign(method, url, params, tokenSecret = '') {
  const base = [method, enc(url), enc(Object.keys(params).sort().map(k => `${enc(k)}=${enc(params[k])}`).join('&'))].join('&');
  return createHmac('sha1', `${enc(SECRET)}&${enc(tokenSecret)}`).update(base).digest('base64');
}
function oauthParams(extra = {}) {
  return { oauth_consumer_key: KEY, oauth_nonce: randomBytes(12).toString('hex'), oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_version: '1.0', ...extra };
}
async function oauthGet(url, extra, tokenSecret) {
  const p = oauthParams(extra);
  p.oauth_signature = sign('GET', url, p, tokenSecret);
  const r = await fetch(url + '?' + new URLSearchParams(p));
  const body = await r.text();
  if (!r.ok || !body.includes('oauth_token')) throw new Error(`Flickr sign-in step failed: ${body.slice(0, 200)}`);
  return Object.fromEntries(new URLSearchParams(body));
}
// Tokens are kept in the (public) repo only encrypted with a key derived from FLICKR_API_SECRET,
// which lives in GitHub's secrets. Without that secret the file is useless.
const aesKey = () => createHash('sha256').update('title-tags:' + SECRET).digest();
function seal(obj) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', aesKey(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
function unseal(b64) {
  const b = Buffer.from(b64, 'base64'), d = createDecipheriv('aes-256-gcm', aesKey(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString());
}
async function apiPost(method, params, tok) {
  const url = 'https://api.flickr.com/services/rest';
  const p = { ...oauthParams({ oauth_token: tok.token }), method, format: 'json', nojsoncallback: '1', ...params };
  p.oauth_signature = sign('POST', url, p, tok.secret);
  const j = await (await fetch(url, { method: 'POST', body: new URLSearchParams(p) })).json();
  if (j.stat !== 'ok') { const e = new Error(`${method}: ${j.message}`); e.flickr = j.code; throw e; }
  return j;
}

// ---------- Steps ----------
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function preview() {
  const photos = [];
  for (let page = 1, n = 1; page <= n; page++) {
    const j = await call('flickr.people.getPublicPhotos', { user_id: USER, extras: 'tags,date_upload,description', per_page: '500', page: String(page) });
    n = j.photos.pages;
    photos.push(...j.photos.photo);
  }
  console.log(`Public photos: ${photos.length}`);
  const rules = new Map();
  for (const p of photos) if (!rules.has(p.title)) rules.set(p.title, byRules(p.title));
  const messy = [...rules].filter(([, r]) => r.kind === 'haiku').map(([t]) => t);
  const haiku = await haikuTags(messy);

  const plan = {};
  const groups = new Map();   // title -> { r, tags, photos: [] }
  let waiting = 0;
  for (const p of photos) {
    const r = rules.get(p.title);
    let tags = r.kind === 'rule' ? r.tags : r.kind === 'haiku' ? haiku[p.title] : [];
    if (r.kind === 'haiku' && !tags) { waiting++; tags = []; }
    const have = new Set((p.tags || '').split(' ').filter(Boolean));
    const add = [...new Set(tags)].filter(t => t.length > 1 && !have.has(norm(t)));
    const title = fixTitle(p.title);
    if (add.length || title) plan[p.id] = title ? { tags: add, title, old: p.title, desc: p.description?._content || '' } : { tags: add };
    const g = groups.get(p.title) || { r, tags, title, n: 0, adds: 0, first: p };
    g.n++; if (add.length) g.adds++;
    groups.set(p.title, g);
  }
  await writeFile(f('plan.json'), JSON.stringify(plan));
  const count = k => [...groups.values()].filter(g => g.r.kind === k).reduce((a, g) => a + g.n, 0);
  const summary = {
    generated: new Date().toISOString(), photos: photos.length, photos_getting_tags: Object.values(plan).filter(x => x.tags.length).length,
    tags_to_add: Object.values(plan).reduce((a, x) => a + x.tags.length, 0), titles_to_fix: Object.values(plan).filter(x => x.title).length, distinct_titles: groups.size,
    by_rule: count('rule'), by_haiku: count('haiku'), skipped_junk: count('junk'), waiting_for_haiku: waiting,
  };
  await writeFile(f('summary.json'), JSON.stringify(summary, null, 1));
  console.log(summary);

  const label = { rule: 'Rule', haiku: 'Haiku', junk: 'Skipped' };
  const rows = [...groups].sort((a, b) => b[1].n - a[1].n).map(([t, g]) => {
    const p = g.first;
    const img = `https://live.staticflickr.com/${p.server}/${p.id}_${p.secret}_q.jpg`;
    const tags = g.r.kind === 'haiku' && !haiku[t] ? '<i>waiting for Haiku</i>' : (g.tags || []).map(x => `<code>${esc(x)}</code>`).join(' ') || '<i>none</i>';
    return `<tr data-k="${g.r.kind}"><td><a href="https://www.flickr.com/photos/dreadfuldan/${p.id}"><img loading="lazy" src="${img}" width="75" height="75" alt=""></a></td><td>${esc(t) || '<i>(no title)</i>'}</td><td>${g.title ? `<b>${esc(g.title)}</b>` : ''}</td><td>${tags}</td><td>${label[g.r.kind]}</td><td>${g.n}</td></tr>`;
  });
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Title tags preview</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:14px/1.4 Helvetica,Arial,sans-serif;margin:24px;color:#111}table{border-collapse:collapse;width:100%}td,th{padding:6px 8px;border-bottom:1px solid #eee;text-align:left;vertical-align:middle}code{background:#f3f3f3;padding:1px 5px;border-radius:3px}button{margin:0 6px 12px 0;padding:6px 10px;border:1px solid #ccc;background:#fff;border-radius:4px;cursor:pointer}button.on{background:#111;color:#fff}</style></head><body>
<h1>Title tags preview</h1>
<p>${summary.photos.toLocaleString()} public photos. <b>${summary.photos_getting_tags.toLocaleString()}</b> would get new tags (${summary.tags_to_add.toLocaleString()} tags in all). <b>${summary.titles_to_fix.toLocaleString()}</b> filename titles would be renamed (e.g. kings-of-leon-027.JPG to Kings of Leon 027). Nothing has been written to Flickr.</p>
<p>From rules: ${summary.by_rule.toLocaleString()} photos · From Claude Haiku: ${summary.by_haiku.toLocaleString()} · Skipped (camera filenames, no title): ${summary.skipped_junk.toLocaleString()}${summary.waiting_for_haiku ? ` · <b>Waiting for Haiku: ${summary.waiting_for_haiku.toLocaleString()}</b>` : ''}</p>
<p>One row per title. Descriptions are left exactly as they are. Tags a photo already has are skipped automatically.</p>
<div><button class="on" data-f="">All</button><button data-f="rule">Rule</button><button data-f="haiku">Haiku</button><button data-f="junk">Skipped</button></div>
<table><thead><tr><th></th><th>Title now</th><th>New title</th><th>Tags it would add</th><th>How</th><th>Photos</th></tr></thead><tbody>${rows.join('')}</tbody></table>
<script>document.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{document.querySelectorAll('button').forEach(x=>x.classList.toggle('on',x===b));const k=b.dataset.f;document.querySelectorAll('tbody tr').forEach(r=>{r.style.display=!k||r.dataset.k===k?'':'none'})}))</script>
</body></html>`;
  await writeFile(f('preview.html'), html);
}

async function authStart() {
  const r = await oauthGet('https://www.flickr.com/services/oauth/request_token', { oauth_callback: 'oob' });
  await writeFile(f('pending-auth.enc'), seal({ token: r.oauth_token, secret: r.oauth_token_secret }));
  const url = `https://www.flickr.com/services/oauth/authorize?oauth_token=${r.oauth_token}&perms=write`;
  await writeFile(f('auth-url.txt'), url + '\n');
  console.log('Open this link, approve, then copy the code Flickr shows:\n' + url);
}

async function authFinish() {
  const pend = unseal((await readFile(f('pending-auth.enc'), 'utf8')).trim());
  const code = String(run.code || '').replace(/\s/g, '');
  const r = await oauthGet('https://www.flickr.com/services/oauth/access_token', { oauth_token: pend.token, oauth_verifier: code }, pend.secret);
  await writeFile(f('token.enc'), seal({ token: r.oauth_token, secret: r.oauth_token_secret, user: r.user_nsid }));
  await writeFile(f('pending-auth.enc'), '');
  await writeFile(f('auth-url.txt'), `Signed in as ${r.username} (${r.user_nsid}) on ${new Date().toISOString()}\n`);
  if (r.user_nsid !== USER) throw new Error(`Signed in as ${r.user_nsid}, expected ${USER}`);
  const t = unseal((await readFile(f('token.enc'), 'utf8')).trim());
  await apiPost('flickr.test.login', {}, t);
  console.log(`Signed in to Flickr as ${r.username}.`);
}

async function write() {
  const tok = unseal((await readFile(f('token.enc'), 'utf8')).trim());
  const plan = await readJson('plan.json', {});
  const done = await readJson('written.json', {});   // photo id -> { tags added, old title } (the undo log)
  const skipTags = new Set((await readFile(f('skip.txt'), 'utf8').catch(() => '')).split('\n').map(s => s.trim().toLowerCase()).filter(s => s && !s.startsWith('#')));
  const limit = Number(run.limit || Infinity);
  const stopAt = Date.now() + 5 * 3600e3;            // GitHub stops jobs at 6 hours
  const ids = Object.keys(plan).filter(id => !(id in done)).sort();
  let n = 0;
  for (const id of ids) {
    if (n >= limit || Date.now() > stopAt) break;
    const item = Array.isArray(plan[id]) ? { tags: plan[id] } : plan[id];
    const tags = item.tags.filter(t => !skipTags.has(t));
    try {
      if (tags.length) await apiPost('flickr.photos.addTags', { photo_id: id, tags: tags.map(t => `"${t.replace(/"/g, '')}"`).join(' ') }, tok);
      if (item.title && run.titles !== false) {
        await apiPost('flickr.photos.setMeta', { photo_id: id, title: item.title, description: item.desc || '' }, tok);
        await new Promise(r => setTimeout(r, 1100));
      }
      done[id] = item.title && run.titles !== false ? { tags, old_title: item.old, title: item.title } : { tags };
    } catch (e) {
      console.log(`${id}: ${e.message}`);
      if (e.flickr === 98 || e.flickr === 99) throw e;   // sign-in rejected: stop
    }
    if (++n % 250 === 0) { await writeFile(f('written.json'), JSON.stringify(done)); console.log(`Written ${n}`); }
    await new Promise(r => setTimeout(r, 1100));       // stay under Flickr's 3,600 calls an hour
  }
  await writeFile(f('written.json'), JSON.stringify(done));
  console.log(`Done this run: ${n}. Total written: ${Object.keys(done).length} of ${Object.keys(plan).length}.`);
}

// Add the same tags to a hand-picked list of photos: run.json { "step": "add-tags", "tags": ["portrait"], "ids": [...] }
async function addTags() {
  const tok = unseal((await readFile(f('token.enc'), 'utf8')).trim());
  const tags = (run.tags || []).map(t => String(t).trim()).filter(Boolean);
  let ids = [...new Set((run.ids || []).map(String))];
  // Or pick photos by a phrase in the title or description: run.json { "match": "sydney opera house" }
  if (run.match) {
    const phrase = String(run.match).toLowerCase().replace(/\s+/g, ' ');
    const want = tags.map(norm);
    for (let page = 1, n = 1; page <= n; page++) {
      const j = await call('flickr.people.getPublicPhotos', { user_id: USER, extras: 'tags,description', per_page: '500', page: String(page) });
      n = j.photos.pages;
      for (const p of j.photos.photo) {
        const text = `${p.title} ${(p.description?._content || '').replace(/<[^>]+>/g, ' ')}`.toLowerCase().replace(/&amp;/g, '&').replace(/\s+/g, ' ');
        const has = (p.tags || '').split(' ');
        if (text.includes(phrase) && !want.every(t => has.includes(t))) ids.push(p.id);
      }
    }
    ids = [...new Set(ids)];
    console.log(`Photos with "${run.match}" in the title or description, not yet tagged: ${ids.length}`);
  }
  if (!tags.length || !ids.length) { console.log('add-tags: nothing to do'); return; }
  const log = await readJson('added.json', {});      // photo id -> tags added by this step
  let ok = 0;
  for (const id of ids) {
    try {
      await apiPost('flickr.photos.addTags', { photo_id: id, tags: tags.map(t => `"${t.replace(/"/g, '')}"`).join(' ') }, tok);
      log[id] = [...new Set([...(log[id] || []), ...tags])];
      ok++;
    } catch (e) {
      console.log(`${id}: ${e.message}`);
      if (e.flickr === 98 || e.flickr === 99) throw e;
    }
    await new Promise(r => setTimeout(r, 1100));
  }
  await writeFile(f('added.json'), JSON.stringify(log, null, 1));
  console.log(`Added ${tags.join(', ')} to ${ok} of ${ids.length} photos.`);
}

// Replace a mistyped tag: run.json { "step": "fix-tags", "fixes": [{ "from": "pjharveylivemusic", "to": ["pjharvey", "livemusic"] }] }
// Finds public photos carrying the "from" tag, adds the "to" tags, then removes the "from" tag. Log: title-tags/fixed.json
async function fixTags() {
  const tok = unseal((await readFile(f('token.enc'), 'utf8')).trim());
  const fixes = run.fixes || [];
  const photos = [];
  for (let page = 1, n = 1; page <= n; page++) {
    const j = await call('flickr.people.getPublicPhotos', { user_id: USER, extras: 'tags', per_page: '500', page: String(page) });
    n = j.photos.pages; photos.push(...j.photos.photo);
  }
  const log = await readJson('fixed.json', {});
  for (const fx of fixes) {
    const ids = photos.filter(p => (p.tags || '').split(' ').includes(fx.from)).map(p => p.id);
    console.log(`"${fx.from}" on ${ids.length} photos -> ${fx.to.join(', ')}`);
    let ok = 0;
    for (const id of ids) {
      try {
        await apiPost('flickr.photos.addTags', { photo_id: id, tags: fx.to.map(t => `"${t.replace(/"/g, '')}"`).join(' ') }, tok);
        const info = await apiPost('flickr.photos.getInfo', { photo_id: id }, tok);
        for (const t of info.photo.tags.tag.filter(t => t._content === fx.from)) await apiPost('flickr.photos.removeTag', { tag_id: t.id }, tok);
        log[id] = [...(log[id] || []), { from: fx.from, to: fx.to }];
        ok++;
      } catch (e) {
        console.log(`${id}: ${e.message}`);
        if (e.flickr === 98 || e.flickr === 99) throw e;
      }
      await new Promise(r => setTimeout(r, 1100));
    }
    console.log(`Fixed ${ok} of ${ids.length}`);
  }
  await writeFile(f('fixed.json'), JSON.stringify(log, null, 1));
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href) {
  if (!KEY) { console.error('Set FLICKR_API_KEY'); process.exit(1); }
  const steps = { preview, 'auth-start': authStart, 'auth-finish': authFinish, write, 'add-tags': addTags, 'fix-tags': fixTags };
  if (!steps[run.step]) throw new Error(`Unknown step "${run.step}"`);
  if (run.step !== 'preview' && !SECRET) throw new Error('Add the FLICKR_API_SECRET repo secret first');
  await steps[run.step]();
}
