// Festival Photography: a tiny static app. All data lives in /data, refreshed weekly from Flickr.
// Photo record: [id, server, secret, "YYYY-MM-DD", title, sectionIndex, heightOverWidth]
(() => {
  const FLICKR_USER = 'dreadfuldan';
  const BATCH = 30;
  const view = document.getElementById('view');
  const cache = {};
  let index = null, current = [], lbIndex = 0;

  const getJSON = path => cache[path] ||= (window.__DATA?.[path] ? Promise.resolve(window.__DATA[path]) : fetch(path, path === 'data/index.json' ? { cache: 'no-cache' } : {}).then(r => r.json()));
  const url = (p, size) => `https://live.staticflickr.com/${p[1]}/${p[0]}_${p[2]}${size ? '_' + size : ''}.jpg`;
  const flickrLink = p => `https://www.flickr.com/photos/${FLICKR_USER}/${p[0]}/`;
  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const niceDate = d => `${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
  const monthName = ym => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
  const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };

  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) k === 'class' ? n.className = v : k.startsWith('on') ? n.addEventListener(k.slice(2), v) : n.setAttribute(k, v);
    n.append(...kids);
    return n;
  }
  // Older uploads lack big sizes, so step down until one loads.
  function img(p, sizes, eager) {
    const i = el('img', { alt: p[4] || `Photograph, ${niceDate(p[3])}`, decoding: 'async', loading: eager ? 'eager' : 'lazy' });
    let k = 0;
    i.addEventListener('error', () => { if (++k < sizes.length) i.src = url(p, sizes[k]); });
    i.addEventListener('load', () => i.classList.add('loaded'));
    i.src = url(p, sizes[0]);
    return i;
  }
  const BIG = ['b', 'c', 'z', ''], THUMB = ['z', 'n', ''];

  const sectionName = p => (p[5] >= 0 && index.sections[p[5]]) ? index.sections[p[5]].name : '';
  // Caption: title (if any) on one line, date underneath
  const caption = p => { const f = document.createDocumentFragment(); if (p[4]) f.append(el('span', { class: 'title' }, p[4])); f.append(el('span', {}, niceDate(p[3]))); return f; };
  function cells(list) {
    const start = current.length;
    current = current.concat(list);
    return list.map((p, n) => {
      const c = el('div', { class: 'cell', onclick: () => openLb(start + n) },
        el('div', { class: 'frame', style: `aspect-ratio:1/${p[6] || 0.667}` }, img(p, THUMB)), el('div', { class: 'cap' }, caption(p)));
      c.ratio = p[6] || 0.667;
      return c;
    });
  }
  // Masonry: each photo goes into the currently shortest column, so the page keeps rough
  // left-to-right reading order. Heights come from each photo's aspect ratio (no waiting for images).
  function masonry() {
    const box = el('div', { class: 'masonry' });
    let items = [], cols = [], heights = [];
    const count = () => { const w = box.clientWidth || innerWidth; return w >= 1100 ? 4 : w >= 700 ? 3 : 2; };
    const place = c => { const i = heights.indexOf(Math.min(...heights)); cols[i].append(c); heights[i] += c.ratio + 0.12; };
    const layout = () => {
      const n = count();
      cols = Array.from({ length: n }, () => el('div', { class: 'col' }));
      heights = Array(n).fill(0);
      box.replaceChildren(...cols);
      items.forEach(place);
    };
    let last = 0;
    new ResizeObserver(() => { if (count() !== last) { last = count(); layout(); } }).observe(box);
    return { el: box, add(list) { if (!cols.length) layout(); for (const c of list) { items.push(c); place(c); } } };
  }
  const masonryOf = list => { const m = masonry(); m.add(cells(list)); return m.el; };
  const head = (title, right) => el('div', { class: 'section-head' }, el('h1', {}, title), right || '');

  // Home: fresh random selection on every visit
  async function renderHome() {
    const pool = await getJSON('data/pool.json');
    const boud = document.documentElement.classList.contains('boud');
    let order = shuffle(pool), pos = 1;
    // New look: lead with a landscape photo, since the hero is cropped wide
    if (boud) { const i = order.findIndex(p => p[6] && p[6] < 0.8 && p[4]); if (i > 0) [order[0], order[i]] = [order[i], order[0]]; }
    current = [];
    const hero = order[0];
    current = [hero];
    const heroImg = img(hero, BIG, true);
    heroImg.addEventListener('click', () => openLb(0));
    const grid = masonry();
    const more = el('button', { class: 'more' }, 'More');
    const add = () => { grid.add(cells(order.slice(pos, pos + BATCH))); pos += BATCH; if (pos >= order.length) more.remove(); };
    more.addEventListener('click', add);
    add();
    const extra = [];
    if (boud) {
      const years = Object.keys(index.years).sort();
      const fests = index.sections.filter(s => !['crowds', 'backstage-portraits'].includes(s.slug));
      extra.push(el('p', { class: 'intro' }, `${index.total.toLocaleString()} photographs from ${years.length} years of festivals. `, el('em', {}, 'Shuffled fresh every visit.')),
        el('div', { class: 'strip' }, ...fests.map(s => el('a', { href: `#/s/${s.slug}` }, img(coverOf(s), BIG), el('span', {}, s.name, el('small', {}, `${span(s.years)} · ${s.count.toLocaleString()}`))))));
    }
    const heroCap = el('div', { class: 'cap' }, caption(hero));
    if (boud && sectionName(hero)) heroCap.lastChild.textContent = `${sectionName(hero)}  ·  ${niceDate(hero[3])}`;
    view.replaceChildren(
      el('section', { class: 'hero' }, heroImg, heroCap), ...extra,
      head('From the archive', el('a', { href: '#/', onclick: e => { e.preventDefault(); route(); } }, 'Shuffle')),
      grid.el, el('div', { class: 'more-wrap' }, more));
  }

  // Festivals & series: covers
  function renderSections() {
    const list = index.sections.filter(s => !['crowds', 'backstage-portraits'].includes(s.slug));
    view.replaceChildren(head('Festivals'), el('div', { class: 'grid covers' }, ...list.map(s =>
      el('a', { class: 'cell', href: `#/s/${s.slug}` },
        el('div', { class: 'frame' }, img(coverOf(s), THUMB)),
        el('div', { class: 'cap strong' }, s.name),
        el('div', { class: 'cap' }, `${span(s.years)} · ${s.count} photographs`)))));
  }
  const coverOf = s => s.covers?.length ? s.covers[Math.random() * s.covers.length | 0] : s.cover;
  const span = ys => ys.length > 1 ? `${ys[0]}–${ys[ys.length - 1]}` : (ys[0] || '');

  // One section, grouped by year
  async function renderSection(slug) {
    const s = index.sections.find(x => x.slug === slug);
    if (!s) return renderSections();
    const list = await getJSON(`data/sections/${slug}.json`);
    current = [];
    const parts = [head(s.name, el('span', { class: 'mute' }, `${span(s.years)} · ${s.count} photographs`))];
    const jump = el('nav', { class: 'jump' }, ...s.years.map(y => el('a', { href: `#y${slug}-${y}`, onclick: e => { e.preventDefault(); document.getElementById(`y${slug}-${y}`).scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, y)));
    if (s.years.length > 1) parts.push(jump);
    for (const y of s.years) {
      parts.push(el('h2', { class: 'sub', id: `y${slug}-${y}` }, y));
      parts.push(masonryOf(list.filter(p => p[3].startsWith(y))));
    }
    view.replaceChildren(...parts);
  }

  // Archive: every year and month
  function renderArchive() {
    const years = Object.keys(index.years).sort();
    const max = Math.max(...Object.values(index.years));
    view.replaceChildren(head('Archive', el('span', { class: 'mute' }, `${index.total.toLocaleString()} photographs`)),
      el('ol', { class: 'years' }, ...years.map(y => {
        const months = Object.keys(index.months).filter(m => m.startsWith(y));
        return el('li', {},
          el('a', { class: 'yr', href: `#/y/${y}` }, y),
          el('div', { class: 'bar' }, el('i', { style: `width:${index.years[y] / max * 100}%` })),
          el('span', { class: 'mute' }, index.years[y].toLocaleString()),
          el('div', { class: 'months' }, ...months.map(m => el('a', { href: `#/y/${m}` }, MONTHS[+m.slice(5) - 1].slice(0, 3)))));
      })));
  }

  async function renderYear(key) {
    const y = key.slice(0, 4);
    if (!index.years[y]) return renderArchive();
    const list = (await getJSON(`data/years/${y}.json`)).filter(p => p[3].startsWith(key));
    const years = Object.keys(index.years).sort(), i = years.indexOf(y);
    const nav = el('span', { class: 'mute' },
      years[i - 1] ? el('a', { href: `#/y/${years[i - 1]}` }, `← ${years[i - 1]}`) : '', '   ',
      years[i + 1] ? el('a', { href: `#/y/${years[i + 1]}` }, `${years[i + 1]} →`) : '');
    current = [];
    const parts = [head(key.length > 4 ? monthName(key) : y, nav)];
    const months = [...new Set(list.map(p => p[3].slice(0, 7)))];
    if (key.length === 4 && months.length > 1) parts.push(el('nav', { class: 'jump' }, ...months.map(m => el('a', { href: `#m${m}`, onclick: e => { e.preventDefault(); document.getElementById(`m${m}`).scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, MONTHS[+m.slice(5) - 1].slice(0, 3)))));
    for (const m of months) {
      if (key.length === 4) parts.push(el('h2', { class: 'sub', id: `m${m}` }, el('a', { href: `#/y/${m}` }, MONTHS[+m.slice(5) - 1])));
      parts.push(masonryOf(list.filter(p => p[3].startsWith(m))));
    }
    view.replaceChildren(...parts);
  }

  // Tags: an index of every tag, and a page per tag (newest first, loaded in batches)
  async function renderTags() {
    const tags = await getJSON('data/tags.json');
    const byName = tags.slice().sort((a, b) => a[0].localeCompare(b[0]));
    view.replaceChildren(head('Tags', el('span', { class: 'mute' }, `${tags.length.toLocaleString()} tags`)),
      el('div', { class: 'taglist' }, ...byName.map(([t, n]) => el('a', { href: `#/t/${t}` }, t, el('span', { class: 'mute' }, ` ${n}`)))));
  }
  async function renderTag(t) {
    const list = await getJSON(`data/tag/${t}.json`).catch(() => null);
    if (!list) return renderTags();
    const order = list.slice().reverse();
    current = [];
    let pos = 0;
    const grid = masonry();
    const more = el('button', { class: 'more' }, 'More');
    const add = () => { grid.add(cells(order.slice(pos, pos + BATCH * 2))); pos += BATCH * 2; if (pos >= order.length) more.remove(); };
    more.addEventListener('click', add);
    add();
    view.replaceChildren(head(t, el('span', { class: 'mute' }, `${list.length.toLocaleString()} photographs  ·  `, el('a', { href: '#/tags' }, 'All tags'))),
      grid.el, el('div', { class: 'more-wrap' }, more));
  }

  function renderInfo() {
    view.replaceChildren(el('section', { class: 'info' },
      el('p', {}, 'Twenty years of music festivals, club nights and the crowds who make them. Photographs by Daniel Boud, a Sydney photographer working in live music and the performing arts.'),
      el('p', {}, 'The homepage pulls a fresh random selection from the archive every time you visit. The complete archive lives on ', el('a', { href: `https://www.flickr.com/photos/${FLICKR_USER}/` }, 'Flickr'), '.'),
      el('p', {}, 'Prints, licensing and commissions: ', el('a', { href: 'https://danielboud.com' }, 'danielboud.com'))));
  }

  // Lightbox
  const lb = document.getElementById('lightbox');
  const lbFig = lb.querySelector('figure');
  function openLb(i) { lbIndex = i; showLb(); lb.hidden = false; document.body.style.overflow = 'hidden'; }
  function closeLb() { lb.hidden = true; document.body.style.overflow = ''; }
  // Camera details load per year, only when someone opens the full-screen view
  const exifLine = async p => {
    const all = await getJSON(`data/exif/${p[3].slice(0, 4)}.json`).catch(() => ({}));
    const [camera, lens, focal, f, shutter, iso] = (all[p[0]] || '').split('|');
    return [camera, lens, focal, f && (f.startsWith('f/') ? f : `f/${f}`), shutter && `${(shutter.match(/\((1\/[\d.]+)\)/) || [, shutter.replace(/\s*sec.*$/, '')])[1]}s`, iso && `ISO ${iso}`].filter(Boolean).join('  ·  ');
  };
  function showLb() {
    const p = current[lbIndex];
    const sec = sectionName(p);
    const meta = el('div', { class: 'meta' });
    const capt = el('div', { class: 'caption' });
    const tagRow = el('div', { class: 'tags' });
    lbFig.replaceChildren(img(p, BIG, true), el('figcaption', { class: 'cap' },
      p[4] ? el('div', { class: 'title' }, p[4]) : '',
      capt,
      el('div', {},
        sec ? el('a', { href: `#/s/${index.sections[p[5]].slug}` }, sec) : '', sec ? '  ·  ' : '',
        el('a', { href: `#/y/${p[3].slice(0, 7)}` }, niceDate(p[3])), '  ·  ',
        el('a', { href: flickrLink(p), target: '_blank', rel: 'noopener' }, 'View on Flickr')),
      meta, tagRow));
    exifLine(p).then(t => { if (current[lbIndex] === p) meta.textContent = t; });
    getJSON(`data/captions/${p[3].slice(0, 4)}.json`).catch(() => ({})).then(all => { if (current[lbIndex] === p) capt.textContent = all[p[0]] || ''; });
    getJSON(`data/tags/${p[3].slice(0, 4)}.json`).catch(() => ({})).then(all => {
      if (current[lbIndex] === p) tagRow.replaceChildren(...(all[p[0]] || []).map(t => el('a', { href: `#/t/${t}` }, t)));
    });
  }
  const step = d => { lbIndex = (lbIndex + d + current.length) % current.length; showLb(); };
  lb.querySelector('.lb-close').addEventListener('click', closeLb);
  lb.querySelector('.lb-prev').addEventListener('click', () => step(-1));
  lb.querySelector('.lb-next').addEventListener('click', () => step(1));
  lbFig.addEventListener('click', e => { if (e.target.tagName === 'A') closeLb(); });
  document.addEventListener('keydown', e => {
    if (lb.hidden) return;
    if (e.key === 'Escape') closeLb(); else if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1);
  });

  function route() {
    closeLb();
    const h = location.hash.replace(/^#\/?/, '');
    const top = h.startsWith('s/crowds') ? 's/crowds' : h.startsWith('s/backstage') ? 's/backstage-portraits' : h.startsWith('s/') ? 'festivals' : h.startsWith('y/') ? 'archive' : h.startsWith('t/') ? 'tags' : h;
    document.querySelectorAll('.top nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#/' + top));
    window.scrollTo(0, 0);
    if (h === 'festivals') renderSections();
    else if (h === 'archive') renderArchive();
    else if (h === 'info') renderInfo();
    else if (h === 'tags') renderTags();
    else if (h.startsWith('t/')) renderTag(decodeURIComponent(h.slice(2)).replace(/[^a-z0-9]/g, ''));
    else if (h.startsWith('s/')) renderSection(h.slice(2));
    else if (h.startsWith('y/')) renderYear(h.slice(2));
    else renderHome();
  }

  // Keep the header height in a CSS variable so the year links can stick just below it
  const topBar = document.querySelector('.top');
  new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', topBar.offsetHeight + 'px')).observe(topBar);

  getJSON('data/index.json').then(d => { index = d; route(); window.addEventListener('hashchange', route); })
    .catch(() => { view.textContent = 'Could not load photographs.'; });
})();
