# How the site decides what's a festival photo

Everything is driven by your **Flickr tags** (plus a few album names). Fix a tag on Flickr and the site follows at the next refresh (every Monday morning, or press *Run workflow* on GitHub's Actions tab).

Tags match **from the start of the word**: `laneway` also catches `laneway2018` and `lanewayfestival2011`. Capitals and spaces don't matter.

## A photo appears on the site if it has ANY of these

1. **A festival tag**: `festival`, `musicfestival`, `homebake`, `vfestival`, `leedsfestival`, `greatescape`, `soundrelief`, `sxswmusic`, `goodvibrations`, `cometogether`, `summersoundsinthedomain`, `essentialfestival`, `liveearth`, `alltomorrowsparties`, `vividlive`, `sydneyfestival`, `sydfest`, `tropfest`, `sydneywritersfestival`, `livemusic`, `concert`
2. **A section tag** (it also goes into that section):
   - Splendour in the Grass: `splendour`, `sitg`
   - Laneway Festival: `laneway`
   - Big Day Out: `bigdayout`, `bdo`
   - Purple Sneakers: `purplesneakers`
   - Sydney Festival: `sydneyfestival`, `sydfest` (+ the Sydfest and Sydney Festival albums)
   - Homebake: `homebake` (+ Homebake albums)
   - Vivid Live: `vividlive`
   - SXSW: `sxsw` (+ SXSW music albums; anything tagged `sxswinteractive` stays off)
   - Leeds Festival: `leedsfestival` (+ Leeds album)
   - Crowds: `crowd`, `crowds`, `crowdsurfing`, `audience`, `punters`. Whole tags only, so `crowdedhouse` doesn't count. This section is for candid shots of a crowd: anything also tagged `portrait` is left out, and posed shots, single people and small groups are left out one by one (`exclude_photos` in sections.json). They stay everywhere else on the site.
   - **Portraits** (was People): `backstage`, `portrait`, `splendourstudio`. This one is *festival-only*: a portrait only shows if the photo also passes the filter some other way (e.g. it's tagged `festival` or `laneway`). That keeps wedding and studio portraits off. Live stage shots and crowd scenes that carry one of these tags are left out one by one (`exclude_photos` in sections.json, a list of Flickr photo ids). They stay everywhere else on the site.
3. **It's in a festival album**: album title contains festival, Laneway, Big Day Out, BDO, Splendour, Homebake, SXSW Music, Great Escape, Good Vibrations, Sound Relief, Crowd, Come Together, All Tomorrow's, Days Like This, Summer Sounds, Live Earth, Sydney Festival, Sydfest, Tropfest or Writers Festival

## …unless it has one of these (always wins)

`notfestival`, `biennale`, `graphicfestival`, `rafw`, `fashionweek`, `australianfashionweek`, `sxswinteractive`
(and albums with Biennale, Interactive or Fashion Week in the title)
- **It's in the album "USA UK tour 2008"** (travel photos). The whole album is kept off the site except The Drones gig at Union Hall, Brooklyn (12 Sep 2008), which stays in Gigs (`exclude_albums` in sections.json).

## Your two magic tags

- **`onfestivalsite`**: force a photo onto the site
- **`notfestival`**: keep a photo off the site

## Titles

The site shows your Flickr title under each photo. Camera filenames (`IMG_1234`, `DSC_0001`, `Untitled`) are hidden automatically, so a photo with no real title just shows its date. File-style titles like `presets-loveboat-052` show as words (Presets loveboat).

## Camera details

Camera, lens, focal length, aperture, shutter and ISO come from each photo's EXIF on Flickr. Fetching them is slow (one request per photo), so they fill in about 2,500 photos per refresh, newest first.

## Changing the rules

All of the lists above are in `sections.json`. Ask Claude, or edit it on GitHub (pencil icon) and commit.

## Captions
- Captions come from each photo's Flickr description.
- Lines are hidden if they look like promo: "for more of my…", "see more", "check out", "prints available", licensing, "contact me".
- Copyright notes (© Daniel Boud…) and web addresses are trimmed off the end of otherwise good lines.
- A caption that just repeats the title is hidden, and so is a first line that repeats it.

## Tags
- Each photo's Flickr tags show in the full-screen view, linking to a page of every photo with that tag (site.com/#/t/tagname). All tags: #/tags.
- Only tags on 3 or more festival photos get a page.
- Hidden: machine tags (geo:…), plain numbers, camera gear (canon, 5dmarkii, 70200mm…), and admin tags like notfestival or autotagged.

## Gigs and Parties (added 2026-12-22)
- These two sections bring in non-festival photos. Anything in them is shown on the site, unless it has an exclude tag.
- Single photos can also be added to any section by Flickr id: `photos` under that section in sections.json. The photo must be public. Added on 2026-12-24 with 299 photos from 17 events.
- **Gigs**: albums such as Live Music and Bands, MTV The Lair, Live at the Chapel, The Annandale; venue tags `metrotheatre`, `enmoretheatre`, `lunaparkbigtop`, `liveatthechapel`; titles containing "live at", "concert" or listed artist names.
- **Parties** (was Parties & Awards): Modular Christmas Party, MTV and ARIA awards, SMAC Awards, Party Shots.
  - Every photo with the Flickr tag `party` (exactly that word) goes in too, even if a rule above would hide it (`exact_tags` in sections.json). To take one out, remove the tag on Flickr.
  - Media wall photos (posed or interviewed in front of a sponsor backdrop) are left out of Parties one by one: 212 Flickr ids in `exclude_photos`. Those that were on the site stay on the rest of it.
- To add more: tag photos `livemusic` or `concert` and they go into Gigs (unless they're already in a festival section), or put "live at" in the title.

## More festival sections (added 2026-12-23)
- **V Festival** (`vfestival`, `vfest`), **Sound Relief** (`soundrelief` tag only: the Flickr album also holds a 1 March rooftop shoot and an EMI meeting), **Come Together** (`cometogether`), **The Great Escape** (`greatescape`, `thegreatescape`, `tge07`), each also from albums with that name in the title.
- **More festivals**: Good Vibrations, Sydney Writers Festival, Days Like This, Essential, Live Earth, Summer Sounds in the Domain, Tropfest.
- Titles containing "Yoga in the Concert Hall" are always left out.
