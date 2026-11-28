# Family media: continue on the media machine

Code and tests are done and pushed. What's left is processing the real media, uploading it,
and one-time Cloudflare setup. Delete this file once the first album is live.

## 1. Setup

```sh
git clone git@github.com:yonisimian/yonisimian.com.git   # or: git pull
cd yonisimian.com
pnpm install
python3 -m pip install -r src/functions/static/requirements-family-media.txt
ffmpeg -version && ffprobe -version   # install ffmpeg if either is missing
```

No `.env` or R2 credentials are needed for the pipeline.

## 2. Process an album

Only files directly inside `--source-dir` are read (no subfolders). Sources are never modified.
Keep the output folder outside the repository and keep it around for later albums.

```sh
pnpm family-media process \
  --source-dir /path/to/crete-originals \
  --output-dir ~/family-media-work \
  --album-id crete-2015 \
  --title "Crete 2015" \
  --date 2015-06-05 \
  --place Crete \
  --zip
```

- `--album-id` becomes the URL (`/family-media/crete-2015`): lowercase letters, digits and `-`.
- `--date` is the album's date shown on the card (`YYYY-MM-DD`); `--place` is coarse, never GPS.
- Byte-identical files are skipped ("Skipping X: same content as Y"); items are ordered by
  capture time, undated ones last.
- If `~/family-media-work/crete-2015` already exists the command refuses; delete it to redo.

## 3. Files over 300 MB

The dashboard rejects files over 300 MB, and the script lists any it finds. The album ZIP is
the usual culprit. Drop it and rebuild the manifest (this removes the "Download all" button):

```sh
rm ~/family-media-work/crete-2015/crete-2015.zip
pnpm family-media manifest --album-dir ~/family-media-work/crete-2015 \
  --album-id crete-2015 --title "Crete 2015" --date 2015-06-05 --place Crete
```

A single video over 300 MB has to be left out of the source folder for now (then re-run
`process`).

## 4. Build the album list

```sh
pnpm family-media index --albums-root ~/family-media-work
```

## 5. Upload (Cloudflare dashboard → R2 → `family-media` → Objects)

1. Delete any earlier test uploads (e.g. `crete2015compressed/`, an old `albums.json`).
2. Drag the `crete-2015` folder into the bucket root, so files land under `crete-2015/…`.
3. Upload `~/family-media-work/albums.json` last, so the album only appears once its files exist.

## 6. One-time Cloudflare setup

**Bucket CORS** (R2 → `family-media` → Settings → CORS policy):

```json
[
  {
    "AllowedOrigins": ["https://yonisimian.com", "http://localhost:5173"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "MaxAgeSeconds": 3600
  }
]
```

**Response header transform rules** (yonisimian.com zone → Rules → Transform Rules →
Modify Response Header). Each rule uses "Set static":

| Rule        | Expression                                                                                                                                                                                | Header                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| No indexing | `http.host eq "family-media.yonisimian.com"`                                                                                                                                              | `X-Robots-Tag: noindex`                              |
| Downloads   | `http.host eq "family-media.yonisimian.com" and (http.request.uri.path contains "/original/" or ends_with(http.request.uri.path, ".zip"))`                                                | `Content-Disposition: attachment`                    |
| Long cache  | `http.host eq "family-media.yonisimian.com" and (http.request.uri.path contains "/thumbs/" or http.request.uri.path contains "/display/" or http.request.uri.path contains "/original/")` | `Cache-Control: public, max-age=31536000, immutable` |
| Short cache | `http.host eq "family-media.yonisimian.com" and (ends_with(http.request.uri.path, ".json") or ends_with(http.request.uri.path, ".zip"))`                                                  | `Cache-Control: public, max-age=300`                 |

If an updated `albums.json` doesn't show up, wait five minutes or purge it from the cache.

## 7. Check

Open `https://yonisimian.com/family-media`, open the album, try a single download, "Download
all", and the slideshow. A "Couldn't load… Retry" message usually means CORS isn't set; the
browser console has the details.

## Adding albums later

Run `process` with a new `--album-id` into the same `~/family-media-work`, then `index`.
Upload the new album folder, then `albums.json` last.

## Still open after this

- Phase E in [family-media.md](family-media.md): move trip media to R2, then purge it from
  history with `git filter-repo` (also replacing the Cloudflare account ID once committed in
  `.env.example`), then force-push.
