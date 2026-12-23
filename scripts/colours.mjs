// Sorts the homepage photos by colour. Runs after fetch-flickr.mjs, before the site is published.
// It works out the main colour of every photo from Flickr's tiny 100px thumbnails, then re-draws
// site/data/pool.json as a random selection with a fair share of each colour.
//
// Sections with "wall": true in sections.json (Crowds) are walls too, so all their photos get a colour.
//
// Colours are kept in cache/colours.json, so each photo is only ever looked at once:
//   { photoId: [hue 0-23 (15 degrees each), strength 0-99, brightness 0-99] }
// Each photo in pool.json and in a wall section gets three extra values on the end: colour group, strength, brightness.
// Groups match COLOURS in site/app.js. If this script fails, the wall still works, just without patches.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const CACHE = 'cache/colours.json', DATA = 'site/data/', AT_ONCE = 12, MINUTES = +(process.env.MINUTES || 12);
const PER_GROUP = 320;
//               red      amber   gold    green    teal      blue      violet    pink      (first and last hue)
const GROUPS = [[23, 0], [1, 2], [3, 4], [5, 11], [12, 14], [15, 16], [17, 20], [21, 22]];
const DARK = 8, LIGHT = 9;
const groupOf = ([h, strength, bright], warm = 15, goldGreen = 7, cool = 15) => {
  const enough = h > 2 && h < 12 ? goldGreen : h < 12 || h === 23 ? warm : cool;           // gold and green stage light is rare, so it gets in more easily
  if (strength < enough) return bright < 40 ? DARK : LIGHT;
  return GROUPS.findIndex(([a, b]) => a <= b ? h >= a && h <= b : h >= a || h <= b);
};

const json = async p => JSON.parse(await readFile(p, 'utf8'));
const cache = await json(CACHE).catch(() => ({}));
const photos = (await Promise.all((await readdir(DATA + 'years')).map(f => json(`${DATA}years/${f}`)))).flat();

async function mainColour(p) {
  const r = await fetch(`https://live.staticflickr.com/${p[1]}/${p[0]}_${p[2]}_t.jpg`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const d = await sharp(Buffer.from(await r.arrayBuffer())).resize(32, 32, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
  const hist = Array(24).fill(0);
  let bright = 0;
  for (let i = 0; i < d.length; i += 3) {
    const R = d[i], G = d[i + 1], B = d[i + 2], max = Math.max(R, G, B), c = max - Math.min(R, G, B);
    bright += 0.299 * R + 0.587 * G + 0.114 * B;
    if (c < 30) continue;
    const h = max === R ? ((G - B) / c + 6) % 6 : max === G ? (B - R) / c + 2 : (R - G) / c + 4;
    hist[Math.floor(h * 4) % 24] += c;
  }
  // The main colour is the busiest 60-degree slice of the colour wheel
  let hue = 0, best = -1;
  for (let k = 0; k < 24; k++) {
    const s = hist[k] + 0.8 * (hist[(k + 1) % 24] + hist[(k + 23) % 24]) + 0.3 * (hist[(k + 2) % 24] + hist[(k + 22) % 24]);
    if (s > best) { best = s; hue = k; }
  }
  const all = hist.reduce((a, b) => a + b, 0), share = all ? Math.min(1, best / all) : 0;
  return [hue, Math.min(99, Math.round(best / 1024 / 2.55 * share)), Math.min(99, Math.round(bright / 1024 / 2.55))];
}

const todo = photos.filter(p => !cache[p[0]]), end = Date.now() + MINUTES * 60e3, errors = {};
let done = 0, failed = 0;
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  while (todo.length && Date.now() < end && !(failed > 60 && failed > done)) {
    const p = todo.pop();
    try { cache[p[0]] = await mainColour(p); done++; }
    catch (e) { failed++; errors[e.message] = (errors[e.message] || 0) + 1; }
  }
}));
console.log(`Colours: ${photos.length} photos, ${done} new, ${failed} failed`, errors);
await writeFile(CACHE, '{\n' + Object.entries(cache).map(([k, v]) => `"${k}":[${v}]`).join(',\n') + '\n}\n');

// A wall section keeps every photo, so fainter colours count too, or few patches would have any. Red and amber
// need more, because skin alone gives a faint amber. One without a colour goes to the edge of the dark patches.
for (const s of (await json(DATA + 'index.json')).sections.filter(s => s.wall)) {
  const file = `${DATA}sections/${s.slug}.json`, tally = Array(10).fill(0);
  const list = (await json(file)).map(p => {
    const c = cache[p[0]], g = c ? groupOf(c, 10, 5, 6) : DARK;
    tally[g]++;
    return [...p.slice(0, 7), g, ...(c ? c.slice(1) : [14, 39])];
  });
  await writeFile(file, JSON.stringify(list));
  console.log(`${s.name} photos per colour:`, tally.join(', '));
}

const groups = Array.from({ length: 10 }, () => []);
for (const p of photos) if (cache[p[0]]) { const g = groupOf(cache[p[0]]); groups[g].push([...p.slice(0, 7), g, cache[p[0]][1], cache[p[0]][2]]); }
const pool = groups.flatMap((list, g) => {
  const neutral = g >= DARK;                          // dark and light patches want the least colour, the rest want the most
  const best = list.sort((a, b) => neutral ? a[8] - b[8] : b[8] - a[8]).slice(0, neutral ? 2000 : 700);
  for (let i = best.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [best[i], best[j]] = [best[j], best[i]]; }
  return best.slice(0, PER_GROUP);
});
console.log('Homepage photos per colour:', groups.map(l => Math.min(l.length, PER_GROUP)).join(', '));
if (pool.length < 500) throw new Error('Too few photos have a colour, so the homepage keeps its plain random selection');
await writeFile(DATA + 'pool.json', JSON.stringify(pool));
