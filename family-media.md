# Host Family Photos & Videos on Cloudflare R2

## Current State & Constraints

- `yonisimian.com` is hosted via Netlify (free tier) via GitHub; domain managed via Hostinger (DNS now active on Cloudflare).
- I want to add many GBs of family photos and videos to my site, keeping this media out of Git and without using Git LFS.
- Privacy is not a priority right now (public URLs on custom domain are fine; see Decisions).

## Infrastructure Ready (Set Up in Cloudflare)

- R2 Bucket Name: `family-media`
- Public Custom Domain: `https://family-media.yonisimian.com`
- S3 API Endpoint: `https://1ade1915ced28451696e416dc8ed1776.r2.cloudflarestorage.com`

## Desired Architecture & UX

1. **Albums + Lazy Masonry + On-Demand Downloads:**
   - Group media into albums (e.g., by event/trip/year) with an optional "All / Latest" view.
   - Render a responsive masonry grid using compressed thumbnails/posters and `loading="lazy"` (plus precomputed dimensions in a manifest to prevent layout shift).
   - Open full-resolution photos or stream videos only inside a lightbox when clicked.
   - Provide per-item original download and per-album download (prefer pre-built album `.zip` files over client-side or serverless on-the-fly zipping).
2. **Build / Sync Pipeline:**
   - Add a repeatable script/workflow (local or CI) that takes source media outside the repo, generates thumbnails/video posters (and web-friendly video if needed), builds per-album `manifest.json` files (and optional `.zip` archives), and syncs assets to R2 via S3-compatible tooling (`rclone`, AWS CLI, or SDK).
   - Remove the old in-repo photo bloat once migrated.

## Tasks

1. Design the album data schema (`manifest.json` per album) and gallery UI (albums view, lazy-loaded masonry grid, lightbox, individual & album download actions).
2. Create an automated media-processing and R2 upload/sync script (with `.env.example` / secret handling and `.gitignore` rules so local media/secrets never enter Git).
3. Update site config/env references to point media URLs to `https://family-media.yonisimian.com` and document the workflow for adding future albums.

## Decisions (2026-11-20)

### Privacy

- **No auth.** Anyone with a link may view; `albums.json` is public. Cloudflare Access can be added on the subdomain later without URL changes.
- **Strip all location/GPS metadata** from every served file, including downloadable originals. Add a coarse `place` field. Untouched originals stay local as the archive.
- **Keep out of search engines:** `X-Robots-Tag: noindex` on the media subdomain (Cloudflare Transform Rule), `noindex` meta on gallery routes, and exclude them from the sitemap.

### Data

- Root `albums.json` index (id, title, date, cover, count) + per-album `manifest.json`.
- Manifest item fields: `id`, `type`, `takenAt`, `width`/`height` (post-EXIF-rotation), per-variant URL + bytes, optional `blurhash`/dominant colour, optional `caption`. Manifest carries `version` + `generatedAt`.
- Three image variants: `thumb` (480px tall, WebP), `display` (~2048px long edge, lightbox), `original` (download only).
- Videos: H.264/AAC MP4 ~1080p with `+faststart` for streaming, ffmpeg-generated poster, original kept for download (stream copy with metadata removed). Convert HEIC input.
- Items are ordered by capture time; byte-identical duplicates are skipped.
- Content-hashed filenames with `Cache-Control: immutable`; manifests short TTL (~5 min).
- Album `.zip`: store-only (`zip -0`), rebuilt only when album content hash changes, optional per album.

### Delivery

- Originals and zips uploaded with `Content-Disposition: attachment` (cross-origin `download` attribute is ignored).
- R2 CORS policy allowing GET from `yonisimian.com`.
- Separate `VITE_MEDIA_BASE_URL` for trip/site media and `VITE_FAMILY_MEDIA_BASE_URL` for family albums.
- Netlify `[images] remote_images` entry if remote media goes through `/cdnimg/`.

### Pipeline & secrets

- Python (reuse existing Pillow tooling in `src/functions/static/`).
- The script only writes local files and prints what to upload where; uploads are done by hand in the Cloudflare dashboard. R2 is not a backup.
- No R2 credentials are needed by the site or the script. `.env` is git-ignored, `.env.example` committed.

### UI

- **Lightbox:** grow the existing `YCarousel` (PhotoSwipe rejected).
- **Grid:** justified rows (Google Photos / Flickr style). Row-major left-to-right order, no cropping, rows scaled to fill the width using manifest aspect ratios, so there is no layout shift. Not true column masonry.
- i18n strings and dark-theme support like the rest of the site.

## Phases (one PR each)

- **A. Cleanup:** merge `TripView`/`IcelandTripView` and their data configs; replace hand-rolled `useAOS`/`useSizeObserver` with VueUse; make `YCarousel` generic (no `any[]`); add `mediaUrl()` + `VITE_MEDIA_BASE_URL`; resolve stale TODOs.
- **B. Shared media primitives:** media item (image/video, variants, lazy, aspect-ratio placeholder), justified-rows grid, `YCarousel` lightbox mode; rebuild `TripMasonry` on them (+ skeleton).
- **C. Family media pipeline:** processing script, manifests, upload checklist.
- **D. Family gallery UI:** albums view, grid, lightbox, item/album downloads.
- **E. Trip media → R2, then history purge:** migrate `public/media/trips/`, update references, then `git filter-repo` + force-push (approved). The purge also replaces the Cloudflare account ID that was committed in `.env.example` (`R2_ENDPOINT`) with a placeholder, using `--replace-text`.

## Phase C Workflow

The family-media pipeline is in `src/functions/static/family_media.py`; its tests are alongside
it in `src/functions/static/test_family_media.py`. It requires Python 3, Pillow, and
FFmpeg (`ffmpeg`/`ffprobe`). Install Python dependencies with
`python3 -m pip install -r src/functions/static/requirements-family-media.txt` to enable HEIC conversion.
Keep untouched source media outside the repository.

Process a source folder into a generated album directory outside the repository:

```sh
pnpm family-media process \
  --source-dir /path/to/untouched/crete \
  --output-dir /path/to/family-media-work \
  --album-id crete-2015 \
  --title "Crete 2015" \
  --date 2015-06-05 \
  --place Crete \
  --zip
```

The script writes sanitized downloadable originals, WebP thumbnails, display photos, H.264/AAC
MP4s, `manifest.json`, and an optional store-only ZIP. Image EXIF is not copied to served image
variants; video outputs have container/stream metadata removed. Untouched inputs remain local.
Use `manifest` to describe an already-processed `thumbs/` plus `web/` or `display/` folder, and
`index` to build `albums.json` from an albums directory:

```sh
pnpm family-media manifest --album-dir /path/to/family-media-work/crete-2015 \
  --album-id crete-2015 --title "Crete 2015"
pnpm family-media index --albums-root /path/to/family-media-work
```

`process` and `manifest` print the upload steps when they finish:

1. In the Cloudflare dashboard (R2 > `family-media` > Objects), drag the album folder into the
   bucket root so its files land under `<album-id>/`.
2. Run `index` and upload `albums.json` last, so an album only appears once its files are in place.

The dashboard rejects files over 300 MB; the script lists any such file so it can be uploaded
another way or left out. Albums generated before the cover became album-relative (and before the
`archive` entry) need `manifest`, `index`, and a re-upload of both JSON files.

### Cloudflare configuration

Dashboard uploads cannot set per-object headers, so they come from response header transform
rules on `family-media.yonisimian.com`:

| Match                                                       | Header                                               |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| All requests                                                | `X-Robots-Tag: noindex`                              |
| Path matches `/*/original/*` or ends with `.zip`            | `Content-Disposition: attachment`                    |
| Path matches `/*/thumbs/*`, `/*/display/*`, `/*/original/*` | `Cache-Control: public, max-age=31536000, immutable` |
| Path ends with `.json` or `.zip`                            | `Cache-Control: public, max-age=300`                 |

The bucket's CORS policy must allow `GET` from `https://yonisimian.com` and the local
development origin.

## Phase D Gallery

The site serves the album list at `/family-media` and an album at `/family-media/<album-id>`.
The album page fetches its own `manifest.json`; the list page requires the generated root
`albums.json`. Set `VITE_FAMILY_MEDIA_BASE_URL=https://family-media.yonisimian.com` in local
`.env` and the Netlify build environment; production builds fail without it. Keep
`VITE_MEDIA_BASE_URL=/media` until trip media is migrated in Phase E.

Gallery routes set `noindex,nofollow` and are excluded from the generated sitemap. Original and
ZIP downloads rely on the `Content-Disposition` rule above, since browsers ignore the link's
`download` attribute for a cross-origin URL.
