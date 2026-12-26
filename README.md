# festival-photography.com

A quiet, Noah Kalina-style archive site that pulls everything from Flickr (dreadfuldan).
No database, no CMS, no server. You keep uploading and tagging on Flickr; the site refreshes itself weekly.

## What's on the site

| Page | What it shows | Where the photos come from |
|---|---|---|
| **Random** (home) | An endless wall of photos that runs in every direction, in patches of colour that land differently on every visit. | About 2,500 photos drawn from the whole site with a fair share of each colour, re-drawn every week (`scripts/colours.mjs`) |
| **Festivals** | Cover tiles: Splendour, Laneway, Big Day Out, Purple Sneakers | Flickr tags and/or albums (see `sections.json`) |
| **Parties** | Parties and awards nights, as the same kind of wall as Crowds | Tags, albums and hand-picked photos (see `sections.json`) |
| **Crowds** | An endless wall like the homepage, in patches of colour, holding candid crowd photos (`"wall": true` in `sections.json`) | Tags `crowd`, `crowds`, `crowdsurfing`, `audience`, `punters`, minus posed shots and portraits |
| **Portraits** | Artists backstage, as the same kind of wall | Tags `backstage`, `portrait`, `splendourstudio` |
| **Archive** | Every year with a count bar and month links. Year and month pages show the photos. | Date taken on every public photo |
| **Info** | Short bio, link to danielboud.com | Edit text in `site/app.js` (`renderInfo`) |

Click any photo for a full-screen white lightbox (arrow keys, Esc, "View on Flickr").

Every festival, year, month and tag has its own address, such as `/laneway/`, `/2008/02/` or `/tag/faker/`, with its own title, description and preview photo for shared links. `scripts/build-pages.mjs` makes these after each refresh, along with `sitemap.xml` for search engines. Old addresses with a `#` still work.

## Cost

| Item | Cost |
|---|---|
| Hosting: GitHub Pages | Free |
| Weekly refresh: GitHub Actions | Free |
| Images: served straight from Flickr | Free (needs your existing Flickr Pro, which you need for 23k photos anyway) |
| Domain | Your existing renewal only |

## Setup (about 1 hour, in 10-minute chunks)

1. **Get a Flickr API key (10 min).** flickr.com/services/apps/create → *Apply for a non-commercial key*. Describe it as "personal portfolio site showing my own photos". Copy the **Key** (you don't need the Secret).
2. **Make a GitHub repo (10 min).** Create a free account if needed. New repository → name `festival-photography` → **Public** (free Pages needs public; your API key stays hidden in Secrets). Upload everything in this folder, including the hidden `.github` folder.
3. **Add the key (5 min).** Repo → Settings → Secrets and variables → Actions → New repository secret. Name `FLICKR_API_KEY`, value = your key.
4. **Turn on Pages (5 min).** Settings → Pages → Source: **GitHub Actions**.
5. **First run (10 min).** Actions tab → *Refresh photos from Flickr and deploy* → **Run workflow**. Wait for the green tick. Check the log shows sensible counts for each section.
6. **Point the domain (10 min).** At your domain registrar, set:
   - `A` records for `@`: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`
   - `CNAME` for `www`: `<your-github-username>.github.io`
   Then Settings → Pages → Custom domain: `festival-photography.com` → tick **Enforce HTTPS** once it's offered (can take up to 24 hours).

## Ongoing maintenance

- **Nothing**, unless you want it. Every Monday ~5am Sydney the site re-pulls from Flickr.
- **To add a photo to a section:** tag it on Flickr (e.g. `splendour`, `crowd`). It appears after the next weekly run (or click *Run workflow* to do it now).
- **To add a new section** (e.g. Falls, Golden Plains, Vivid): copy a block in `sections.json`, change `slug`, `name`, `tags`. Sections appear on the Festivals page automatically.
- **To rename a section's address:** change its `slug` and add the old one to `old_slugs`, so old links still work.
- **To pick the photo shown when a section's link is shared:** add `"cover": "<flickr photo id>"` to that block.
- **To change how a section is titled in Google:** set `"page_title"` in that block.
- **To hide a photo everywhere:** add its ID to `"exclude"`. Or simply make it private on Flickr.
- **Festival filter:** see FILTER.md for exactly which tags and albums put a photo on the site.

## Files

- `site/` — the website (plain HTML, CSS, JS). `site/share.jpg` is the preview picture for the homepage
- `scripts/build-pages.mjs` — copies `site/` to `dist/` and adds a page for every festival, year, month and tag. `dist/` is what goes live
- `site/data/` — generated photo lists. The copy here is a small demo sample; the weekly job replaces it.
- `sections.json` — your sections, tags and exclusions
- `scripts/fetch-flickr.mjs` — the refresh script
- `.github/workflows/refresh-and-deploy.yml` — the weekly schedule
- `preview.html` — double-click to see the demo locally
