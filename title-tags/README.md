# Title tags

Copies each Flickr photo's title in as tags, so artist and event names become tags.
Script: `scripts/title-tags.mjs`. Runs on GitHub when `run.json` changes.

## How titles become tags

1. **Junk is skipped**: camera filenames (IMG_1234, DSC_0001), number-only titles, no title.
2. **Filename-style titles are cleaned**: `kings-of-leon-027.JPG` becomes `kings of leon`.
3. **Clean titles are split**: on " - ", "|" and " at ". `Flume - Fremantle Laneway Festival 2016` becomes `flume` and `fremantle laneway festival 2016`.
4. **Messy titles go to Claude Haiku** (`claude-haiku-5-5`), which keeps only artist, event, venue and city names. Results are cached in `haiku-cache.json`.
5. A tag the photo already has is skipped. Existing tags are never changed or removed.

## Steps (edit `step` in run.json)

| step | what it does |
| --- | --- |
| `preview` | Builds `preview.html`, `plan.json` and `summary.json`. Writes nothing to Flickr. |
| `auth-start` | Puts a Flickr sign-in link in `auth-url.txt`. |
| `auth-finish` | Add `"code": "123-456-789"` (the code Flickr shows). Saves the sign-in, encrypted, to `token.enc`. |
| `write` | Adds the tags to Flickr. `"limit": 300` for a test. Resumes where it stopped. Log of every tag added: `written.json`. |

`skip.txt`: any tag listed there is never written.

## Secrets needed (repo Settings > Secrets and variables > Actions)

- `FLICKR_API_KEY` (already there)
- `FLICKR_API_SECRET`: from your Flickr app page, next to the key
- `ANTHROPIC_API_KEY`: from console.anthropic.com (only for the preview's messy titles)

`token.enc` and `pending-auth.enc` are encrypted with a key made from `FLICKR_API_SECRET`, so they're safe in a public repo.
