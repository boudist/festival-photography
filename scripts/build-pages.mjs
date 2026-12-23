// Gives every festival, year, month and tag its own web page, so search engines can list it and shared links
// show a photo. Runs last in the weekly workflow: copies site/ to dist/ and adds the pages there. dist/ is what goes live.
// Run: node scripts/build-pages.mjs   (no dependencies)
//
// Each page is site/index.html with its own title, description and preview photo, plus a short plain version of the
// page (heading, some photos, links) for search engines that don't run scripts. For visitors, app.js draws the real page.
//
//   /laneway/   /2008/   /2008/02/   /tag/faker/   /festivals/ /archive/ /tags/ /search/ /info/
//   sitemap.xml, robots.txt, and 404.html (the app again, so an address without a page still opens something)
import { readFile, writeFile, mkdir, rm, cp } from 'node:fs/promises';

const root = new URL('../', import.meta.url), site = new URL('site/', root), dist = new URL('dist/', root);
const ORIGIN = 'https://festival-photography.com', BY = 'Daniel Boud';
const PHOTOS = 24;                                    // photos in the plain version of a page
const json = async (path, base = site) => JSON.parse(await readFile(new URL(path, base), 'utf8'));

const index = await json('data/index.json');
const tags = await json('data/tags.json');
const large = new Set(await json('cache/large.json', root).catch(() => []));
const colours = await json('cache/colours.json', root).catch(() => ({}));
const config = (await json('sections.json', root)).sections;
const covers = Object.fromEntries(config.map(s => [s.slug, s.cover]));
const template = await readFile(new URL('index.html', site), 'utf8');

// Addresses used by the site itself, which a section can't have
const RESERVED = ['festivals', 'archive', 'tags', 'tag', 'search', 'info', 'pick', 'data', 'vendor'];
for (const s of index.sections) if (RESERVED.includes(s.slug) || /^\d/.test(s.slug)) throw new Error(`sections.json: "${s.slug}" can't be used as a slug`);

await rm(dist, { recursive: true, force: true });
await cp(site, dist, { recursive: true });

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const link = (path, text) => `<a href="${esc(path)}">${esc(text)}</a>`;
const list = items => `<ul>${items.map(i => `<li>${i}</li>`).join('')}</ul>`;
const niceDate = d => `${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
const monthName = ym => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
const span = ys => ys.length > 1 ? `${ys[0]}–${ys.at(-1)}` : (ys[0] || '');
const count = n => `${n.toLocaleString('en-AU')} photograph${n === 1 ? '' : 's'}`;
const photoUrl = (p, size) => `https://live.staticflickr.com/${p[1]}/${p[0]}_${p[2]}_${size}.jpg`;
const GENERAL = new Set(['more-festivals', 'gigs', 'parties-awards', 'portraits', 'crowds']);   // not the name of one festival
const festivals = index.sections.filter(s => !['gigs', 'parties-awards', 'portraits', 'crowds'].includes(s.slug));

// Flickr squashes tags together ("kingsofleon"). Find how the words are really written from photo titles and captions.
const norm = t => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const wanted = new Set(tags.map(t => t[0])), longest = Math.max(...tags.map(t => t[0].length)), spellings = new Map();
const readWords = (text, weight) => {
  const words = text.split(/\s+/).map(w => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}!]+$/gu, ''));
  for (let i = 0; i < words.length; i++) for (let j = i, k = ''; j < Math.min(words.length, i + 8); j++) {
    k += norm(words[j]);
    if (k.length > longest) break;
    if (!words[i] || !words[j] || !wanted.has(k)) continue;
    const s = words.slice(i, j + 1).join(' ').replace(/!+$/, ''), seen = spellings.get(k) || spellings.set(k, new Map()).get(k);
    if (/\p{Lu}/u.test(s[0]) || /^\d/.test(s)) seen.set(s, (seen.get(s) || 0) + weight);   // names only
  }
};
const byYear = {};
for (const s of index.sections) readWords(s.name, 1e6);
for (const y of Object.keys(index.years)) {
  byYear[y] = await json(`data/years/${y}.json`);
  for (const p of byYear[y]) if (p[4]) readWords(p[4], 3);
  for (const c of Object.values(await json(`data/captions/${y}.json`).catch(() => ({})))) readWords(c, 1);
}
const nameOf = t => {
  const seen = [...(spellings.get(t) || [])].sort((a, b) => b[1] - a[1]);
  const shouted = s => s.length > 4 && s === s.toUpperCase();   // "PULP LIVE", but BDO and MTV are fine
  if (t.length <= 3 && seen.some(([s]) => s === t.toUpperCase())) return t.toUpperCase();
  return (seen.find(([s]) => !shouted(s)) || seen[0])?.[0] || t;
};
const names = new Map(tags.map(([t]) => [t, nameOf(t)]));
await writeFile(new URL('data/tags.json', dist), JSON.stringify(tags.map(([t, n]) => names.get(t) === t ? [t, n] : [t, n, names.get(t)])));

const alt = p => [p[4], GENERAL.has(index.sections[p[5]]?.slug) ? '' : index.sections[p[5]]?.name, niceDate(p[3])].filter(Boolean).join(', ');
const spread = (photos, n) => photos.length <= n ? photos : Array.from({ length: n }, (_, i) => photos[Math.floor((i + 0.5) * photos.length / n)]);
const gallery = photos => spread(photos, PHOTOS).map(p =>
  `<figure><img src="${photoUrl(p, 'z')}" alt="${esc(alt(p))}" loading="lazy"><figcaption>${esc(alt(p))}</figcaption></figure>`).join('\n');
// Preview photo for shared links: a landscape photo with a big version and strong colour, which mostly means stage light.
// Strength comes from cache/colours.json (see colours.mjs). A "cover" set in sections.json wins.
const preview = (photos, cover) => {
  const strength = p => colours[p[0]]?.[1] || 0;
  const ok = photos.filter(p => p[0] === cover || (large.has(p[0]) && p[6] >= 0.5 && p[6] <= 0.8));
  const titled = ok.filter(p => p[4]), best = (titled.length ? titled : ok).sort((a, b) => strength(b) - strength(a) || a[0].localeCompare(b[0]));
  return ok.find(p => p[0] === cover) || best[Math.floor(best.length * 0.04)];   // the very strongest are often just haze
};

const urls = [];
async function page(path, { title, about, body, photo, noindex, extra = '' }) {
  const image = photo
    ? { url: photoUrl(photo, 'b'), w: 1024, h: Math.round(1024 * photo[6]), alt: alt(photo) }
    : { url: `${ORIGIN}/share.jpg`, w: 1200, h: 630, alt: `Festival and gig photographs by ${BY}` };
  const head = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(about)}">`,
    noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${ORIGIN}${encodeURI(path)}">`,
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Festival Photography">',
    '<meta property="og:locale" content="en_AU">',
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(about)}">`,
    ...(noindex ? [] : [`<meta property="og:url" content="${ORIGIN}${encodeURI(path)}">`]),
    `<meta property="og:image" content="${image.url}">`,
    `<meta property="og:image:width" content="${image.w}">`,
    `<meta property="og:image:height" content="${image.h}">`,
    `<meta property="og:image:alt" content="${esc(image.alt)}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    extra
  ].filter(Boolean).join('\n');
  // Replacements are functions so a "$" in a photo title stays a "$"
  const html = template
    .replace(/<!-- page -->[\s\S]*<!-- \/page -->/, () => head)
    .replace('<main id="view"></main>', () => `<main id="view"><div class="plain">\n${body}\n</div></main>`);
  if (!html.includes('class="plain"') || html.includes('<!-- page -->')) throw new Error('site/index.html has lost its page markers');
  const file = new URL(path.endsWith('/') ? `.${encodeURI(path)}index.html` : `.${path}`, dist);
  await mkdir(new URL('./', file), { recursive: true });
  await writeFile(file, html);
  if (!noindex) urls.push(path);
}

const by = `by Sydney photographer ${BY}`;
const total = index.total.toLocaleString('en-AU'), years = Object.keys(index.years).sort(), months = Object.keys(index.months).sort();
const sectionLinks = list(index.sections.map(s => link(`/${s.slug}/`, `${s.title} (${span(s.years)})`)));
const everything = Object.values(byYear).flat();

await page('/', {
  title: `Festival Photography · ${BY}`,
  about: `An archive of ${total} music festival, gig and crowd photographs ${by}: Splendour in the Grass, Laneway, Big Day Out, Homebake and more, ${years[0]} onwards.`,
  body: `<h1>${total} photographs from ${years.length} years of festivals, gigs and parties.</h1>\n${sectionLinks}\n${list(years.map(y => link(`/${y}/`, y)))}\n${gallery(everything)}`,
  extra: `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebSite', name: 'Festival Photography', url: `${ORIGIN}/`, author: { '@type': 'Person', name: BY, jobTitle: 'Photographer', url: 'https://www.danielboud.com/' } })}</script>`
});

// The most photographed names in a set of photos, e.g. the bands in a festival
const SKIP = /festival|awards|sydney|melbourne|brisbane|adelaide|perth|domain|theatre|20\d\d|^(australia|nsw|vic|qld|sa|wa|fremantle|auckland|singapore|uk|london|england|leeds|brighton|austin|texas|usa|bdo|mtv|aria|arias|music|live|gigs?|concerts?|bands?|artist|crowds?|people|portraits?|backstage|party|stage|singer|guitar|night|splendour.*|greatescape|thelair|lair|studio|fans|friends|smoking|joy|legs|fishnets|jenna|hayfight|theband)$/;
const tagsByPhoto = Object.assign({}, ...await Promise.all(years.map(y => json(`data/tags/${y}.json`).catch(() => ({})))));
const sectionNames = index.sections.map(s => norm(s.name).replace(/festival$/, ''));
const whoIsIn = (photos, n = 6) => {
  const seen = new Map();
  for (const p of photos) for (const t of tagsByPhoto[p[0]] || []) {
    // Only tags that also appear in the photo's title: those are the act, not the venue or the mood
    if (SKIP.test(t) || sectionNames.some(n => t.includes(n)) || names.get(t) === t || !norm(p[4]).includes(t)) continue;
    seen.set(t, (seen.get(t) || 0) + 1);
  }
  return [...seen].sort((a, b) => b[1] - a[1]).slice(0, n).map(([t]) => t);
};
const including = who => who.length > 2 ? ` Including ${who.slice(0, -1).map(t => names.get(t)).join(', ')} and ${names.get(who.at(-1))}.` : '';
const whoLinks = photos => list(whoIsIn(photos, 40).map(t => link(`/tag/${t}/`, names.get(t))));

for (const s of index.sections) {
  const photos = await json(`data/sections/${s.slug}.json`);
  const acts = !['purple-sneakers', 'parties-awards', 'portraits', 'crowds'].includes(s.slug);   // the rest are about bands
  const about = (GENERAL.has(s.slug) ? `${s.title}, ${span(s.years)}: ${count(s.count)} ${by}.` : `${count(s.count)} of ${s.name} ${by}, ${span(s.years)}.`)
    + (acts ? including(whoIsIn(photos)) : '');
  await page(`/${s.slug}/`, {
    title: `${s.title}, ${span(s.years)} · ${BY}`, about, photo: preview(photos, covers[s.slug]),
    body: `<h1>${esc(s.name)}</h1>\n${s.subtitle ? `<p>${esc(s.subtitle)}</p>\n` : ''}<p>${esc(about)}</p>\n${gallery(photos)}\n${acts ? whoLinks(photos) : ''}\n${sectionLinks}`
  });
}

// A renamed section keeps its old address, which sends visitors and search engines to the new one ("old_slugs" in sections.json)
for (const s of config) for (const old of s.old_slugs || []) {
  const to = `/${s.slug}/`;
  if (index.sections.some(x => x.slug === old)) throw new Error(`sections.json: "${old}" is both a slug and an old slug`);
  await mkdir(new URL(`${old}/`, dist), { recursive: true });
  await writeFile(new URL(`${old}/index.html`, dist), `<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8"><title>${esc(s.name)}</title>
<link rel="canonical" href="${ORIGIN}${to}"><meta http-equiv="refresh" content="0; url=${to}">
</head><body><a href="${to}">${esc(s.name)}</a></body></html>
`);
}

for (const y of years) {
  const photos = byYear[y], mine = months.filter(m => m.startsWith(y));
  const about = `${count(photos.length)} of festivals, gigs and parties in ${y}, ${by}.${including(whoIsIn(photos))}`;
  await page(`/${y}/`, {
    title: `Festival and gig photos from ${y} · ${BY}`, about, photo: preview(photos),
    body: `<h1>${y}</h1>\n<p>${esc(about)}</p>\n${list(mine.map(m => link(`/${m.replace('-', '/')}/`, monthName(m))))}\n${gallery(photos)}\n${whoLinks(photos)}`
  });
  for (const m of mine) {
    const inMonth = photos.filter(p => p[3].startsWith(m));
    const aboutMonth = `${count(inMonth.length)} of festivals, gigs and parties in ${monthName(m)}, ${by}.${including(whoIsIn(inMonth))}`;
    await page(`/${m.replace('-', '/')}/`, {
      title: `Festival and gig photos from ${monthName(m)} · ${BY}`, about: aboutMonth, photo: preview(inMonth),
      body: `<h1>${monthName(m)}</h1>\n<p>${esc(aboutMonth)}</p>\n${gallery(inMonth)}\n${whoLinks(inMonth)}\n<p>${link(`/${y}/`, `All of ${y}`)}</p>`
    });
  }
}

for (const [t] of tags) {
  const photos = await json(`data/tag/${encodeURIComponent(t)}.json`), name = names.get(t);
  const ys = [...new Set(photos.map(p => p[3].slice(0, 4)))];
  const where = [...new Set(photos.map(p => index.sections[p[5]]).filter(s => s && !GENERAL.has(s.slug) && norm(s.name) !== t).map(s => s.name))].slice(0, 4);
  const about = `${count(photos.length)} tagged ${name}, ${span(ys)}, ${by}.${where.length ? ` Taken at ${where.join(', ')}.` : ''}`;
  await page(`/tag/${t}/`, {
    title: `${name} photos · ${BY}`, about, photo: preview(photos),
    body: `<h1>${esc(name)}</h1>\n<p>${esc(about)}</p>\n${gallery(photos)}\n<p>${link('/tags/', 'All tags')}</p>`
  });
}

await page('/festivals/', {
  title: `Music festival photos · ${BY}`,
  about: `Photographs from ${festivals.filter(s => !GENERAL.has(s.slug)).slice(0, 8).map(s => s.name).join(', ')} and more, ${by}.`,
  body: `<h1>Festivals</h1>\n${list(festivals.map(s => `${link(`/${s.slug}/`, s.name)} ${span(s.years)}, ${count(s.count)}`))}`
});
await page('/archive/', {
  title: `Archive by date, ${years[0]} to ${years.at(-1)} · ${BY}`,
  about: `Browse ${total} festival and gig photographs ${by}, by year and month.`,
  body: `<h1>Archive</h1>\n${list(years.map(y => `${link(`/${y}/`, y)} ${months.filter(m => m.startsWith(y)).map(m => link(`/${m.replace('-', '/')}/`, monthName(m))).join(' ')}`))}`
});
await page('/tags/', {
  title: `Artists, places and tags · ${BY}`,
  about: `Every artist, festival, venue and place in ${total} festival and gig photographs ${by}.`,
  body: `<h1>Tags</h1>\n${list(tags.map(([t, n]) => `${link(`/tag/${t}/`, names.get(t))} ${n}`))}`
});
await page('/search/', {
  title: `Search the archive · ${BY}`, about: `Search ${total} festival and gig photographs by artist, festival, place or year.`,
  body: '<h1>Search</h1>'
});
await page('/info/', {
  title: `About the archive · ${BY}`,
  about: `Twenty years of music festivals, club nights and the crowds who make them, photographed ${by}. Prints, licensing and commissions.`,
  body: `<h1>Info</h1>\n<p>Twenty years of music festivals, club nights and the crowds who make them. Photographs ${by}.</p>`
});
await page('/404.html', { title: `Festival Photography · ${BY}`, about: 'Festival, gig and crowd photographs.', body: `<h1>Page not found</h1>\n${sectionLinks}`, noindex: true });

await writeFile(new URL('sitemap.xml', dist), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `<url><loc>${esc(ORIGIN + encodeURI(u))}</loc></url>`).join('\n')}\n</urlset>\n`);
await writeFile(new URL('robots.txt', dist), `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`);
console.log(`Pages: ${urls.length} (${index.sections.length} sections, ${years.length} years, ${months.length} months, ${tags.length} tags). Tags with a readable name: ${[...names].filter(([t, n]) => t !== n).length}`);
