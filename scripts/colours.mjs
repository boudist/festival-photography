// Works out the main colour of every photo on the site, from Flickr's tiny 100px thumbnails.
// Results are kept in cache/colours.json, so each photo is only ever looked at once.
//   { photoId: [hue 0-23 (15 degrees each), strength 0-99, brightness 0-99] }
import { readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const SITE = process.env.SITE || 'https://festival-photography.com/data/';
const CACHE = 'cache/colours.json', AT_ONCE = 12, MINUTES = +(process.env.MINUTES || 12);
const cache = JSON.parse(await readFile(CACHE, 'utf8').catch(() => '{}'));
const get = p => fetch(SITE + p).then(r => r.json());

const index = await get('index.json');
const photos = (await Promise.all(Object.keys(index.years).map(y => get(`years/${y}.json`)))).flat();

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
console.log(`${photos.length} photos, ${todo.length} to look at`);
let done = 0, failed = 0;
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  while (todo.length && Date.now() < end && !(failed > 60 && failed > done)) {
    const p = todo.pop();
    try { cache[p[0]] = await mainColour(p); done++; }
    catch (e) { failed++; errors[e.message] = (errors[e.message] || 0) + 1; }
  }
}));
console.log({ done, failed, errors, left: todo.length });
await writeFile(CACHE, '{\n' + Object.entries(cache).map(([k, v]) => `"${k}":[${v}]`).join(',\n') + '\n}\n');
if (process.env.PHOTOS_OUT) await writeFile(process.env.PHOTOS_OUT, JSON.stringify({ total: index.total, years: Object.keys(index.years).length, note: { done, failed, errors }, photos }));
