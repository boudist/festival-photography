// Festival Photography: a tiny static app. All data lives in /data, refreshed weekly from Flickr.
// Every page has a real address (/laneway/, /2008/02/, /tag/faker/), made by scripts/build-pages.mjs. Links inside the
// site swap the page without reloading. Old addresses with a # still work.
// Photo record: [id, server, secret, "YYYY-MM-DD", title, sectionIndex, heightOverWidth]
(() => {
  const FLICKR_USER = 'dreadfuldan';
  const BATCH = 30;
  const view = document.getElementById('view');
  const cache = {};
  let index = null, current = [], lbList = [], lbIndex = 0;     // lbList: what the full-screen arrows go through

  const getJSON = path => cache[path] ||= (window.__DATA?.[path] ? Promise.resolve(window.__DATA[path]) : fetch('/' + path, path === 'data/index.json' ? { cache: 'no-cache' } : {}).then(r => r.json()));
  const url = (p, size) => `https://live.staticflickr.com/${p[1]}/${p[0]}_${p[2]}${size ? '_' + size : ''}.jpg`;
  const flickrLink = p => `https://www.flickr.com/photos/${FLICKR_USER}/${p[0]}/`;
  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const niceDate = d => `${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
  const monthPath = d => `/${d.slice(0, 4)}/${d.slice(5, 7)}/`;
  const monthName = ym => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
  const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };

  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) k === 'class' ? n.className = v : k.startsWith('on') ? n.addEventListener(k.slice(2), v) : n.setAttribute(k, v);
    n.append(...kids);
    return n;
  }
  // Describes the photo for search engines and screen readers: title, festival, date (same as in build-pages.mjs)
  const GENERAL = ['more-festivals', 'gigs', 'parties', 'portraits', 'crowds'];
  const altText = p => [p[4], GENERAL.includes(index.sections[p[5]]?.slug) ? '' : sectionName(p), niceDate(p[3])].filter(Boolean).join(', ');
  // Older uploads lack big sizes, so step down until one loads.
  function img(p, sizes, eager) {
    const i = el('img', { alt: altText(p), decoding: 'async', loading: eager ? 'eager' : 'lazy' });
    let k = 0;
    i.addEventListener('error', () => { if (++k < sizes.length) i.src = url(p, sizes[k]); });
    i.addEventListener('load', () => i.classList.add('loaded'));
    i.src = url(p, sizes[0]);
    return i;
  }
  const BIG = ['b', 'c', 'z', ''], THUMB = ['z', 'n', ''], SMALL = ['w', 'n', ''];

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
  function masonry(colsFor = w => w >= 1100 ? 4 : w >= 700 ? 3 : 2) {
    const box = el('div', { class: 'masonry' });
    let items = [], cols = [], heights = [];
    const count = () => colsFor(box.clientWidth || innerWidth);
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

  // Home: intro line, then an endless wall of random photos that runs in every direction.
  // Drag it, or scroll with two fingers; left alone it drifts slowly. New photos are drawn as you go.
  let leaveWall = () => {};
  async function renderHome() {
    const pool = await getJSON('data/pool.json');
    if (!isHome()) return;                       // moved to another page while loading
    const years = Object.keys(index.years).length;
    showWall(el('h1', { class: 'intro' }, `${index.total.toLocaleString()} photographs from ${years} years of festivals, gigs and parties.`), 'Random photographs', pool);
  }
  const isHome = () => !here();

  // A title with an endless wall of photos under it. The homepage and Crowds use this.
  function showWall(title, label, photos, everyPhoto) {
    const wall = el('div', { class: 'wall', tabindex: '0', role: 'region', 'aria-label': `${label}. Drag, scroll or use the arrow keys to look around.` });
    leaveWall();
    document.body.classList.add('wall-page');
    view.replaceChildren(title, wall);
    current = [];
    leaveWall = startWall(wall, photos, everyPhoto);
  }

  // Colour patches: the wall is divided into irregular patches, each with its own colour. scripts/colours.mjs adds
  // [colour group, strength, brightness] to each photo. The purest photos go in the middle of a patch and
  // the mixed ones around its edge, so the patches melt into each other.
  //              red        amber      gold       green      teal       blue       violet     pink       dark       light
  const COLOURS = ['#a3171f', '#c0600f', '#b08a14', '#1d7048', '#137a9c', '#1f35b0', '#6a24b0', '#b81a7c', '#1d1b19', '#d9d4ca'];
  const DARK = 8, LIGHT = 9;
  // everyPhoto: show the whole list, not a sample. Common colours get more patches, and no photo comes back until the
  // rest of its colour has been shown.
  function colourPatches(pool, everyPhoto) {
    const full = Array.from({ length: 10 }, () => []);
    for (const p of pool) full[p[7] ?? DARK].push(p);
    const ORDER = [0, 1, 2, 3, DARK, 4, 5, 6, 7, LIGHT], FEW = everyPhoto ? 24 : 12;   // a patch holds up to about 20 photos
    // Too few photos to fill a patch would show twice in it, so they join the scarcest colour next to them on the colour wheel
    for (let g; everyPhoto && (g = full.findIndex(l => l.length && l.length <= FEW)) >= 0;) {
      const has = n => n !== g && full[n].length, size = (m, n) => full[m].length - full[n].length;
      const to = [(g + 1) % 8, (g + 7) % 8].filter(n => g < DARK && has(n)).sort(size)[0] ?? ORDER.filter(has).sort(size).at(-1);
      if (to === undefined) break;
      full[to].push(...full[g].splice(0));
    }
    full.forEach((l, g) => l.sort((a, b) => g === DARK ? a[8] - b[8] || a[9] - b[9] : g === LIGHT ? b[9] - a[9] : b[8] - a[8]));
    const kinds = ORDER.filter(g => full[g].length > (everyPhoto ? 0 : FEW));
    const groups = everyPhoto ? shares(kinds, kinds.map(g => full[g].length)) : kinds, left = full.map(l => l.slice());
    const seed = Math.random() * 1e4 | 0, SIZE = 3.4, recent = [];
    const rnd = (i, j, k) => { const v = Math.sin(i * 127.1 + j * 311.7 + k * 74.7 + seed) * 43758.5453; return v - Math.floor(v); };
    // Stepping 1 across and 3 down the list of colours keeps touching patches different
    const groupAt = (i, j) => groups[(((i + j * 3 + seed) % groups.length) + groups.length) % groups.length];
    return (x, y) => {
      const ci = Math.floor(x / SIZE), cj = Math.floor(y / SIZE);
      let best = 1e9, second = 1e9, g = groups[0];
      for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
        const d = Math.hypot(x - (i + 0.2 + 0.6 * rnd(i, j, 1)) * SIZE, y - (j + 0.2 + 0.6 * rnd(i, j, 2)) * SIZE);
        if (d < best) { second = best; best = d; g = groupAt(i, j); } else if (d < second) second = d;
      }
      const edge = best / second;                          // 0 in the middle of a patch, 1 on its border
      if (!left[g].length) left[g] = full[g].slice();
      // Skip photos from a shoot that has just been used, so near-identical frames don't sit together
      let at = 0;
      for (let tries = 0; tries < 12; tries++) {
        at = Math.min(left[g].length - 1, Math.floor((edge * 0.55 + Math.random() * 0.25) * left[g].length));
        if (!recent.includes(shoot(left[g][at]))) break;
      }
      const p = left[g].splice(at, 1)[0];
      recent.push(shoot(p)); if (recent.length > 60) recent.shift();
      return { p, hex: COLOURS[g] };
    };
  }

  // Photos from one shoot share a date and a title, apart from the number at the end
  const shoot = p => p[3] + (p[4] || '').replace(/[\s\d#()-]+$/, '');

  // Repeats each colour by its share of the photos (at most 3 times), spread out: red dark blue dark amber dark ...
  function shares(kinds, sizes) {
    const total = sizes.reduce((a, b) => a + b, 0);
    return kinds.flatMap((g, k) => {
      const n = Math.max(1, Math.min(3, Math.round(sizes[k] / total * 20)));
      return Array.from({ length: n }, (_, i) => [(i + (k + 0.5) / kinds.length) / n, g]);
    }).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  }

  function startWall(wall, pool, everyPhoto) {
    const GAP = 3, calm = matchMedia('(prefers-reduced-motion: reduce)');
    let W, H, colW, cols = [], ox = 0, oy = 0, vx = 0, vy = 0, from = null, moved = 0, idle = 90, last = performance.now(), raf = 0;
    const patches = colourPatches(pool, everyPhoto);
    // x, y: where the tile sits on the endless wall, which decides its colour
    const tile = (x, y) => {
      const { p, hex } = patches(x / colW, y / colW), i = current.push(p) - 1, h = Math.round((colW - GAP) * (p[6] || 0.667));
      const n = el('div', { class: 'tile', style: `width:${colW - GAP}px;height:${h}px;background:${hex}`, onclick: () => { if (moved < 6) { openLb(i); keepToSet(p, everyPhoto && pool); } } }, img(p, p[6] > 1 ? THUMB : SMALL, true), el('div', { class: 'cap' }, caption(p)));
      wall.append(n);
      return { n, h, y };
    };
    const fill = col => {
      for (const t of col.tiles) t.n.remove();
      col.tiles = [];
      for (let y = -oy - colW * (0.6 + Math.random()); y < H - oy + colW;) { const t = tile(col.x, y); y += t.h + GAP; col.tiles.push(t); }
    };
    const build = () => {
      if (wall.clientWidth === W && Math.abs(wall.clientHeight - H) < 120) { H = wall.clientHeight; return; }   // ignore phone address bars sliding away
      wall.replaceChildren(); current = [];
      W = wall.clientWidth; H = wall.clientHeight;
      colW = Math.round(Math.max(118, Math.min(250, W * 0.13)));
      ox = oy = vx = vy = 0;
      cols = Array.from({ length: Math.ceil(W / colW) + 2 }, (_, c) => {
        const col = { x: (c - 1) * colW, tiles: [] };
        fill(col);
        return col;
      });
    };
    const frame = now => {
      const dt = Math.min(40, now - last) / 16.7; last = now;
      if (!from) {
        ox += vx * dt; oy += vy * dt; vx *= 0.95 ** dt; vy *= 0.95 ** dt; idle += dt;
        if (idle > 90 && !calm.matches && lb.hidden) { ox -= 0.35 * dt; oy -= 0.55 * dt; }
      }
      const span = cols.length * colW;
      for (const c of cols) {
        // A column that leaves one side comes back on the other as new wall, with new photos
        const x = c.x;
        while (c.x + ox < -colW * 1.5) c.x += span;
        while (c.x + ox > span - colW * 1.5) c.x -= span;
        const t0 = c.tiles;
        if (c.x !== x || t0.at(-1).y + oy < -H * 2 || t0[0].y + oy > H * 3) fill(c);
        const t = c.tiles;
        while (t.at(-1).y + oy + t.at(-1).h < H + colW * 0.5) { const z = t.at(-1); t.push(tile(c.x, z.y + z.h + GAP)); }
        while (t[0].y + oy > -colW * 0.5) { const n = tile(c.x, t[0].y - colW * 0.7); n.y = t[0].y - n.h - GAP; t.unshift(n); }
        while (t[0].y + oy + t[0].h < -H) t.shift().n.remove();
        while (t.at(-1).y + oy > H * 2) t.pop().n.remove();
        for (const n of t) n.n.style.transform = `translate3d(${c.x + ox}px,${n.y + oy}px,0)`;
      }
      raf = requestAnimationFrame(frame);
    };
    const down = e => { if (e.button) return; from = [e.clientX, e.clientY]; moved = 0; vx = vy = 0; };
    const move = e => {
      if (!from) return;
      const dx = e.clientX - from[0], dy = e.clientY - from[1];
      from = [e.clientX, e.clientY]; moved += Math.abs(dx) + Math.abs(dy);
      ox += dx; oy += dy; vx = vx * 0.4 + dx * 0.6; vy = vy * 0.4 + dy * 0.6;
      if (moved > 6) wall.classList.add('dragging');
    };
    const up = () => { from = null; idle = 0; wall.classList.remove('dragging'); };
    wall.addEventListener('pointerdown', down);
    wall.addEventListener('wheel', e => { if (e.ctrlKey) return; e.preventDefault(); const k = e.deltaMode ? 30 : 1; ox -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k; if (!e.shiftKey) oy -= e.deltaY * k; vx = vy = 0; idle = 0; }, { passive: false });
    wall.addEventListener('keydown', e => {
      const d = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (!d || !lb.hidden) return;
      e.preventDefault(); vx = d[0] * 14; vy = d[1] * 14; idle = 0;
    });
    const events = { pointermove: move, pointerup: up, pointercancel: up };
    for (const k in events) addEventListener(k, events[k]);
    const ro = new ResizeObserver(build);
    build(); ro.observe(wall);
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); for (const k in events) removeEventListener(k, events[k]); document.body.classList.remove('wall-page'); view.replaceChildren(); leaveWall = () => {}; };
  }

  // Festivals & series: covers
  // Festivals: big covers in a masonry layout, each at its photo's own shape, name and years underneath
  function renderSections() {
    const list = index.sections.filter(s => !['crowds', 'portraits', 'gigs', 'parties'].includes(s.slug));
    const grid = masonry(w => w >= 1100 ? 3 : w >= 640 ? 2 : 1);
    grid.el.classList.add('fest-wall');
    view.replaceChildren(head('Festivals'), grid.el);
    grid.add(list.map(s => {
      const p = coverOf(s);
      const c = el('a', { class: 'cell fest', href: `/${s.slug}/` },
        el('div', { class: 'frame', style: `aspect-ratio:1/${p[6] || 0.667}` }, img(p, ['c', 'z', 'b', ''])),
        el('div', { class: 'cap strong' }, s.name),
        el('div', { class: 'cap' }, `${span(s.years)} · ${s.count.toLocaleString()} photographs`));
      c.ratio = (p[6] || 0.667) + 0.12;
      return c;
    }));
  }
  const coverOf = s => s.covers?.length ? s.covers[Math.random() * s.covers.length | 0] : s.cover;
  const span = ys => ys.length > 1 ? `${ys[0]}–${ys[ys.length - 1]}` : (ys[0] || '');

  // One section, grouped by year
  // Long pages (over 800 photos): groups stay open until about 800 photos are showing; the rest are headings with a count.
  // A group's photos are built the first time it opens. Jump links open the group they point to.
  const LONG_PAGE = 800;
  function grouped(groups, big) {
    const parts = [];
    let shown = 0;
    groups.forEach((g, n) => {
      const box = el('div', {});
      let built = false;
      const build = () => { if (!built) { built = true; box.append(masonryOf(g.list)); } };
      const h = el('h2', { class: 'sub', id: g.id }, g.label);
      if (big) {
        const btn = el('button', { class: 'fold', 'aria-expanded': 'false' }, g.label, el('span', { class: 'mute' }, ` · ${g.list.length.toLocaleString()} photographs`));
        const open = show => { btn.setAttribute('aria-expanded', String(show)); if (show) build(); box.hidden = !show; };
        btn.addEventListener('click', () => open(btn.getAttribute('aria-expanded') !== 'true'));
        h.replaceChildren(btn);
        h.open = () => open(true);
        const first = n === 0 || shown + g.list.length <= LONG_PAGE;
        if (first) shown += g.list.length;
        open(first);
      } else build();
      parts.push(h, box);
    });
    return parts;
  }
  const jumpTo = id => { const h = document.getElementById(id); h?.open?.(); h?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };

  async function renderSection(slug) {
    const s = index.sections.find(x => x.slug === slug);
    setTitle(`${s.title}, ${span(s.years)}`);
    let list = await getJSON(`data/sections/${slug}.json`);
    if (here() !== slug) return;                 // moved to another page while loading
    const years = s.newest ? s.years.slice().reverse() : s.years;
    if (s.newest) list = list.slice().reverse();
    current = [];
    const name = s.subtitle ? el('span', {}, s.name, el('span', { class: 'subtitle' }, s.subtitle)) : s.name;
    const title = head(name, el('span', { class: 'mute' }, `${span(s.years)} · ${s.count.toLocaleString()} photographs`));
    if (s.wall) return showWall(title, `${s.name} photographs`, list, true);
    const parts = [title];
    const jump = el('nav', { class: 'jump' }, ...years.map(y => el('a', { href: `#y${slug}-${y}`, onclick: e => { e.preventDefault(); jumpTo(`y${slug}-${y}`); } }, y)));
    if (s.years.length > 1) parts.push(jump);
    parts.push(...grouped(years.map(y => ({ id: `y${slug}-${y}`, label: y, list: list.filter(p => p[3].startsWith(y)) })), list.length > LONG_PAGE && years.length > 1));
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
          el('a', { class: 'yr', href: `/${y}/` }, y),
          el('div', { class: 'bar' }, el('i', { style: `width:${index.years[y] / max * 100}%` })),
          el('span', { class: 'mute' }, index.years[y].toLocaleString()),
          el('div', { class: 'months' }, ...months.map(m => el('a', { href: monthPath(m) }, MONTHS[+m.slice(5) - 1].slice(0, 3)))));
      })));
  }

  async function renderYear(key) {
    const y = key.slice(0, 4);
    if (!index.years[y]) return renderArchive();
    setTitle(`Festival and gig photos from ${key.length > 4 ? monthName(key) : key}`);
    const list = (await getJSON(`data/years/${y}.json`)).filter(p => p[3].startsWith(key));
    const years = Object.keys(index.years).sort(), i = years.indexOf(y);
    const nav = el('span', { class: 'mute' },
      years[i - 1] ? el('a', { href: `/${years[i - 1]}/` }, `← ${years[i - 1]}`) : '', '   ',
      years[i + 1] ? el('a', { href: `/${years[i + 1]}/` }, `${years[i + 1]} →`) : '');
    current = [];
    const parts = [head(key.length > 4 ? monthName(key) : y, nav)];
    const months = [...new Set(list.map(p => p[3].slice(0, 7)))];
    if (key.length === 4 && months.length > 1) parts.push(el('nav', { class: 'jump' }, ...months.map(m => el('a', { href: `#m${m}`, onclick: e => { e.preventDefault(); jumpTo(`m${m}`); } }, MONTHS[+m.slice(5) - 1].slice(0, 3)))));
    if (key.length === 4) {
      const big = list.length > LONG_PAGE && months.length > 1;
      const groups = grouped(months.map(m => ({ id: `m${m}`, label: big ? MONTHS[+m.slice(5) - 1] : el('a', { href: monthPath(m) }, MONTHS[+m.slice(5) - 1]), list: list.filter(p => p[3].startsWith(m)) })), big);
      parts.push(...groups);
    } else {
      // One month: load in batches so a very busy month stays quick
      const grid = masonry(), more = el('button', { class: 'more' }, 'More');
      let pos = 0;
      const add = () => { grid.add(cells(list.slice(pos, pos + BATCH * 4))); pos += BATCH * 4; if (pos >= list.length) more.remove(); };
      more.addEventListener('click', add); add();
      parts.push(grid.el, el('div', { class: 'more-wrap' }, more));
    }
    view.replaceChildren(...parts);
  }

  // Tags: an index of every tag, and a page per tag (newest first, loaded in batches)
  async function renderTags() {
    const tags = await getJSON('data/tags.json');
    const byName = tags.slice().sort((a, b) => a[0].localeCompare(b[0]));
    view.replaceChildren(head('Tags', el('span', { class: 'mute' }, `${tags.length.toLocaleString()} tags`)),
      el('div', { class: 'taglist' }, ...byName.map(([t, n]) => el('a', { href: `/tag/${t}/` }, t, el('span', { class: 'mute' }, ` ${n}`)))));
  }
  async function renderTag(t) {
    const [list, tags] = await Promise.all([getJSON(`data/tag/${encodeURIComponent(t)}.json`).catch(() => null), getJSON('data/tags.json')]);
    if (!list) return renderTags();
    const name = tags.find(x => x[0] === t)?.[2] || t;   // "Kings of Leon" rather than "kingsofleon", when known
    setTitle(`${name} photos`);
    const order = list.slice().reverse();
    current = [];
    let pos = 0;
    const grid = masonry();
    const more = el('button', { class: 'more' }, 'More');
    const add = () => { grid.add(cells(order.slice(pos, pos + BATCH * 2))); pos += BATCH * 2; if (pos >= order.length) more.remove(); };
    more.addEventListener('click', add);
    add();
    view.replaceChildren(head(name, el('span', { class: 'mute' }, `${list.length.toLocaleString()} photographs  ·  `, el('a', { href: '/tags/' }, 'All tags'))),
      grid.el, el('div', { class: 'more-wrap' }, more));
  }

  // Search: runs in the browser. The index (data/search.json) and MiniSearch load the first time Search opens.
  // Search row: [id, server, secret, date, title, sectionIndex, ratio, "tags · caption"]
  let searchReady = null;
  const loadSearch = () => searchReady ||= Promise.all([
    new Promise((ok, fail) => { const sc = el('script', { src: '/vendor/minisearch.min.js' }); sc.addEventListener('load', ok); sc.addEventListener('error', fail); document.head.append(sc); }),
    getJSON('data/search.json')
  ]).then(([, rows]) => {
    const ms = new MiniSearch({
      idField: 'i', fields: ['title', 'sec', 'text', 'when'],
      searchOptions: { prefix: true, fuzzy: 0.2, combineWith: 'AND', boost: { title: 3, sec: 2 } }
    });
    ms.addAll(rows.map((p, i) => ({ i, title: p[4], sec: sectionName(p), text: p[7] || '', when: `${p[3].slice(0, 4)} ${MONTHS[+p[3].slice(5, 7) - 1]}` })));
    return { ms, rows };
  });

  async function renderSearch(q0) {
    current = [];
    const input = el('input', { type: 'search', class: 'search-box', placeholder: 'Search artists, festivals, places, years…', 'aria-label': 'Search', autocomplete: 'off', spellcheck: 'false' });
    input.value = q0;
    const years = Object.keys(index.years).sort().reverse();
    const fest = el('select', { 'aria-label': 'Festival' }, el('option', { value: '' }, 'All festivals'), ...index.sections.map((s, i) => el('option', { value: String(i) }, s.name)));
    const year = el('select', { 'aria-label': 'Year' }, el('option', { value: '' }, 'All years'), ...years.map(y => el('option', { value: y }, y)));
    const status = el('p', { class: 'mute search-status' }, 'Loading the archive…');
    const results = el('div', {});
    view.replaceChildren(head('Search'), el('div', { class: 'search-bar' }, input, fest, year), status, results);
    input.focus();
    const { ms, rows } = await loadSearch();
    let timer = 0;
    const run = () => {
      const q = input.value.trim(), f = fest.value, y = year.value;
      if (here() !== 'search') return;             // moved to another page while loading
      history.replaceState(null, '', `/search/${q ? '?q=' + encodeURIComponent(q) : ''}`);
      const keep = p => (f === '' || String(p[5]) === f) && (y === '' || p[3].startsWith(y));
      let list;
      if (q) list = ms.search(q).map(r => rows[r.id]).filter(keep);
      else if (f || y) list = rows.filter(keep).reverse();
      else { status.textContent = `Search ${rows.length.toLocaleString()} photographs by artist, festival, place, tag or year.`; results.replaceChildren(); return; }
      status.textContent = list.length ? `${list.length.toLocaleString()} photograph${list.length === 1 ? '' : 's'}` : 'Nothing found. Try fewer words, or a different spelling.';
      current = [];
      let pos = 0;
      const grid = masonry();
      const more = el('button', { class: 'more' }, 'More');
      const add = () => { grid.add(cells(list.slice(pos, pos + BATCH * 2))); pos += BATCH * 2; if (pos >= list.length) more.remove(); };
      more.addEventListener('click', add);
      add();
      results.replaceChildren(grid.el, list.length > BATCH * 2 ? el('div', { class: 'more-wrap' }, more) : '');
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 180); });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(timer); run(); input.blur(); } });
    fest.addEventListener('change', run);
    year.addEventListener('change', run);
    run();
  }

  // Private tick-list (not in the menu): 2012–2016 photos not yet in Portraits, likely portraits first.
  // Tap to select; selections are kept in this browser; "Copy list" copies the photo ids.
  async function renderPick() {
    const KEY = 'pick-people';
    const sel = new Set(JSON.parse(localStorage[KEY] || '[]'));
    const ppl = new Set((await getJSON('data/sections/portraits.json')).map(p => p[0]));
    const rx = /portrait|studio|backstage|interview|headshot|promo|press|offstage|band ?shot|posed/i;
    const likely = [], rest = [];
    for (const y of ['2012', '2013', '2014', '2015', '2016']) {
      if (!index.years[y]) continue;
      const [list, tags, caps] = await Promise.all(['years', 'tags', 'captions'].map(d => getJSON(`data/${d}/${y}.json`).catch(() => ({}))));
      for (const p of list) {
        if (ppl.has(p[0])) continue;
        (rx.test(`${p[4]} ${(tags[p[0]] || []).join(' ')} ${caps[p[0]] || ''}`) ? likely : rest).push(p);
      }
    }
    const count = el('span', {});
    const save = () => { localStorage[KEY] = JSON.stringify([...sel]); count.textContent = `${sel.size} selected`; };
    const copy = el('button', { class: 'more', onclick: async () => {
      await navigator.clipboard.writeText([...sel].join(','));
      copy.textContent = 'Copied'; setTimeout(() => copy.textContent = 'Copy list', 1500);
    } }, 'Copy list');
    const clear = el('button', { class: 'mute', onclick: () => { if (sel.size) { sel.clear(); save(); view.querySelectorAll('.pick .on').forEach(n => n.classList.remove('on')); } } }, 'Clear');
    const tile = p => {
      const t = el('button', { class: 'tile' + (sel.has(p[0]) ? ' on' : ''), title: `${p[4] || ''} ${niceDate(p[3])}`.trim() }, img(p, ['q', 'n', '']));
      t.addEventListener('click', () => { sel.has(p[0]) ? sel.delete(p[0]) : sel.add(p[0]); t.classList.toggle('on'); save(); });
      return t;
    };
    const groups = list => {
      const out = [], byM = {};
      for (const p of list) (byM[p[3].slice(0, 7)] ||= []).push(p);
      for (const m of Object.keys(byM).sort().reverse()) out.push(el('h2', { class: 'sub' }, `${monthName(m)} · ${byM[m].length}`), el('div', { class: 'pick' }, ...byM[m].map(tile)));
      return out;
    };
    save();
    view.replaceChildren(
      head('Portraits shortlist, 2012–2016', el('span', { class: 'mute' }, `${likely.length + rest.length} photos not yet in Portraits`)),
      el('p', { class: 'pick-help' }, 'Tap every photo that should be in Portraits. Your picks are saved in this browser. When you are done, press Copy list and paste it to Claude.'),
      el('h2', { class: 'sub' }, `Most likely (${likely.length})`), el('div', { class: 'pick' }, ...likely.map(tile)),
      el('h2', { class: 'sub' }, `Everything else (${rest.length})`), ...groups(rest),
      el('div', { class: 'pick-bar' }, count, clear, copy));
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
  function openLb(i) { lbList = current; lbIndex = i; showLb(); lb.hidden = false; document.body.style.overflow = 'hidden'; }
  // Neighbours on a wall have nothing to do with each other, so from there the arrows go through the photo's own set
  // (or its day, if it is the only one). A section's wall stays within that section. The set of a homepage photo comes from
  // its year's list, which takes a moment to load the first time.
  async function keepToSet(p, pool) {
    const all = pool || await getJSON(`data/years/${p[3].slice(0, 4)}.json`).catch(() => []);
    if (lb.hidden || lbList[lbIndex] !== p) return;         // closed or moved on while loading
    const set = [q => shoot(q) === shoot(p), q => q[3] === p[3]].map(same => all.filter(same)).find(l => l.length > 1);
    const at = set ? set.findIndex(q => q[0] === p[0]) : -1;
    if (at < 0) return;
    lbList = set; lbIndex = at; showCount();
  }
  const showCount = () => { const n = lbFig.querySelector('.count'); if (n && lbList !== current) n.textContent = `${lbIndex + 1} of ${lbList.length}`; };
  function closeLb() { lb.hidden = true; document.body.style.overflow = ''; }
  // Camera details load per year, only when someone opens the full-screen view
  const exifLine = async p => {
    const all = await getJSON(`data/exif/${p[3].slice(0, 4)}.json`).catch(() => ({}));
    const [camera, lens, focal, f, shutter, iso] = (all[p[0]] || '').split('|');
    return [camera, lens, focal, f && (f.startsWith('f/') ? f : `f/${f}`), shutter && `${(shutter.match(/\((1\/[\d.]+)\)/) || [, shutter.replace(/\s*sec.*$/, '')])[1]}s`, iso && `ISO ${iso}`].filter(Boolean).join('  ·  ');
  };
  function showLb() {
    const p = lbList[lbIndex];
    const sec = sectionName(p);
    const meta = el('div', { class: 'meta' });
    const capt = el('div', { class: 'caption' });
    const tagRow = el('div', { class: 'tags' });
    lbFig.replaceChildren(img(p, BIG, true), el('figcaption', { class: 'cap' },
      p[4] ? el('div', { class: 'title' }, p[4]) : '',
      capt,
      el('div', {},
        sec ? el('a', { href: `/${index.sections[p[5]].slug}/` }, sec) : '', sec ? '  ·  ' : '',
        el('a', { href: monthPath(p[3]) }, niceDate(p[3])), '  ·  ',
        el('a', { href: flickrLink(p), target: '_blank', rel: 'noopener' }, 'View on Flickr')),
      meta, tagRow, el('div', { class: 'count' })));
    showCount();
    exifLine(p).then(t => { if (lbList[lbIndex] === p) meta.textContent = t; });
    getJSON(`data/captions/${p[3].slice(0, 4)}.json`).catch(() => ({})).then(all => { if (lbList[lbIndex] === p) capt.textContent = all[p[0]] || ''; });
    getJSON(`data/tags/${p[3].slice(0, 4)}.json`).catch(() => ({})).then(all => {
      if (lbList[lbIndex] === p) tagRow.replaceChildren(...(all[p[0]] || []).map(t => el('a', { href: `/tag/${t}/` }, t)));
    });
  }
  const step = d => { lbIndex = (lbIndex + d + lbList.length) % lbList.length; showLb(); };
  lb.querySelector('.lb-close').addEventListener('click', closeLb);
  lb.querySelector('.lb-prev').addEventListener('click', () => step(-1));
  lb.querySelector('.lb-next').addEventListener('click', () => step(1));
  lbFig.addEventListener('click', e => { if (e.target.tagName === 'A') closeLb(); });
  document.addEventListener('keydown', e => {
    if (lb.hidden) return;
    if (e.key === 'Escape') closeLb(); else if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1);
  });

  // Page titles match the ones build-pages.mjs writes
  const setTitle = t => { document.title = `${t} · Daniel Boud`; };
  // The current address without its slashes: '' for the homepage, 'laneway', '2008/02', 'tag/faker'
  const here = () => { try { return decodeURIComponent(location.pathname).replace(/^\/+|\/+$|index\.html$/g, ''); } catch { return ''; } };

  // Old addresses: /#/s/laneway, /#/y/2008-02, /#/t/faker, /#/search/pulp
  function newAddress(hash) {
    let h = hash.replace(/^#\/?/, '').replace(/\/$/, '');
    if (h.startsWith('search/')) return `/search/?q=${h.slice(7)}`;
    h = h.replace(/^s\//, '').replace(/^t\//, 'tag/').replace(/^y\/(\d{4})-?/, '$1/').replace(/\/$/, '');
    return h ? `/${h}/` : '/';
  }

  function route() {
    if (location.hash.startsWith('#/')) history.replaceState(null, '', newAddress(location.hash));
    const moved = index.sections.find(s => s.old?.includes(here()));      // a renamed section, e.g. /people/
    if (moved) history.replaceState(null, '', `/${moved.slug}/`);
    closeLb();
    leaveWall();
    const h = here(), slug = index.sections.some(s => s.slug === h) ? h : '';
    const top = slug ? (GENERAL.includes(slug) && slug !== 'more-festivals' ? slug : 'festivals') : /^\d/.test(h) ? 'archive' : h.startsWith('tag/') ? 'tags' : h;
    document.querySelectorAll('.top nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === (top ? `/${top}/` : '/')));
    window.scrollTo(0, 0);
    if (slug) renderSection(slug);
    else if (/^\d{4}(\/\d\d)?$/.test(h)) renderYear(h.replace('/', '-'));
    else if (h.startsWith('tag/')) renderTag(h.slice(4).toLowerCase());
    else if (h === 'festivals') { setTitle('Music festival photos'); renderSections(); }
    else if (h === 'archive') { const ys = Object.keys(index.years).sort(); setTitle(`Archive by date, ${ys[0]} to ${ys.at(-1)}`); renderArchive(); }
    else if (h === 'info') { setTitle('About the archive'); renderInfo(); }
    else if (h === 'tags') { setTitle('Artists, places and tags'); renderTags(); }
    else if (h === 'pick') renderPick();
    else if (h === 'search') { setTitle('Search the archive'); renderSearch(new URLSearchParams(location.search).get('q') || ''); }
    else { if (h) history.replaceState(null, '', '/'); setTitle('Festival Photography'); renderHome(); }
  }

  // Links inside the site change the page without a reload; new-tab clicks and other sites work as normal
  document.addEventListener('click', e => {
    const a = e.target.closest?.('a[href^="/"]');
    if (!a || a.target || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (a.href !== location.href) history.pushState(null, '', a.getAttribute('href'));
    route();
  });

  // Keep the header height in a CSS variable so the year links can stick just below it
  const topBar = document.querySelector('.top');
  new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', topBar.offsetHeight + 'px')).observe(topBar);

  getJSON('data/index.json').then(d => { index = d; route(); window.addEventListener('popstate', route); })
    .catch(() => { view.textContent = 'Could not load photographs.'; });
})();
