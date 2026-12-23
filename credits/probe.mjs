// Times how fast Flickr serves original files and resized copies, to see why the credit check is slow. Read-only.
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
const { photos } = JSON.parse(gunzipSync(await readFile(process.env.PHOTOS)));
const pick = Array.from({ length: 30 }, (_, i) => photos[Math.floor(i * photos.length / 30)]);
const KEY = process.env.FLICKR_API_KEY;
for (const kind of ['large', 'getExif']) {
  const out = [];
  await Promise.all(pick.map(async (p, i) => {
    await new Promise(r => setTimeout(r, i * 300));
    const t = Date.now();
    try {
      const url = kind === 'large' ? `https://live.staticflickr.com/${p.server}/${p.id}_${p.secret}_b.jpg`
        : `https://api.flickr.com/services/rest/?method=flickr.photos.getExif&format=json&nojsoncallback=1&api_key=${KEY}&photo_id=${p.id}`;
      const r = await fetch(url, { headers: kind === 'large' ? { Range: 'bytes=0-65535' } : {}, signal: AbortSignal.timeout(30000) });
      const b = Buffer.from(await r.arrayBuffer());
      const has = kind === 'large' ? /Photoshop 3\.0|ns\.adobe\.com|Exif\0/.test(b.toString('latin1'))
        : JSON.parse(b).photo?.exif?.filter(e => /^(Artist|By-line|Creator|Copyright|Copyright Notice|Rights)$/.test(e.label || e.tag)).length;
      out.push(`${r.status} ${Date.now() - t}ms ${b.length}b credit:${has} ${r.headers.get('x-cache') || ''} retry:${r.headers.get('retry-after')}`);
    } catch (e) { out.push(e.name + ' ' + (Date.now() - t)); }
  }));
  console.log(kind + '\n' + out.join('\n'));
}
