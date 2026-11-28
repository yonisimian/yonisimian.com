#!/usr/bin/env python3
"""Process family media albums, generate manifests, and print R2 upload steps.

Run via `pnpm family-media` or directly as `src/functions/static/family_media.py`.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, NoReturn

from PIL import Image, ImageOps

try:
    importlib.import_module("pillow_heif").register_heif_opener()
    HEIF_AVAILABLE = True
except ImportError:
    HEIF_AVAILABLE = False

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi"}
THUMB_SIZE = (1440, 480)  # 2x the tallest grid row (240px); the width cap only binds for panoramas
DISPLAY_LONG_EDGE = 2048
VIDEO_LONG_EDGE = 1920
PIPELINE_VERSION = 1
ALBUM_ID_PATTERN = r"[a-z0-9][a-z0-9-]*"
DASHBOARD_UPLOAD_LIMIT = 300 * 1024 * 1024


def fail(message: str) -> NoReturn:
    raise ValueError(message)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def content_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as media_file:
        for chunk in iter(lambda: media_file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def media_id(path: Path) -> str:
    source_hash = content_hash(path)
    versioned_hash = hashlib.sha256(f"{source_hash}:pipeline-{PIPELINE_VERSION}".encode()).hexdigest()
    return versioned_hash[:16]


def run(command: list[str]) -> str:
    try:
        result = subprocess.run(command, check=True, capture_output=True, text=True)
    except FileNotFoundError:
        fail(f"Required command not found: {command[0]}")
    except subprocess.CalledProcessError as error:
        detail = error.stderr.strip() or error.stdout.strip()
        fail(f"Command failed ({shlex.join(command[:3])} ...): {detail}")
    return result.stdout


def video_info(path: Path) -> dict[str, Any]:
    result = json.loads(
        run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_streams",
                "-show_format",
                "-of",
                "json",
                str(path),
            ]
        )
    )
    stream = next((item for item in result.get("streams", []) if item.get("codec_type") == "video"), None)
    if not stream or not stream.get("width") or not stream.get("height"):
        fail(f"{path}: no video stream dimensions found")
    width, height = int(stream["width"]), int(stream["height"])
    rotation = 0
    for side_data in stream.get("side_data_list", []):
        if "rotation" in side_data:
            rotation = round(float(side_data["rotation"])) % 360
    if rotation in (90, 270):
        width, height = height, width
    return {
        "width": width,
        "height": height,
        "created_at": result.get("format", {}).get("tags", {}).get("creation_time"),
    }


def image_taken_at(image: Image.Image) -> str | None:
    exif = image.getexif()
    # DateTimeOriginal and its offset live in the Exif sub-IFD; IFD0 only has the edit time
    details = exif.get_ifd(0x8769)
    raw = details.get(36867) or exif.get(306)
    if not raw:
        return None
    try:
        taken_at = datetime.strptime(str(raw).strip("\0 "), "%Y:%m:%d %H:%M:%S")
    except ValueError:
        return None
    offset = details.get(36881)
    if offset:
        try:
            taken_at = datetime.fromisoformat(f"{taken_at.isoformat()}{str(offset).strip()}")
        except ValueError:
            pass
    return taken_at.isoformat()


def video_taken_at(value: str | None) -> str | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc).isoformat()
    except ValueError:
        return None


# Pillow drops colour profiles unless passed explicitly; Display P3 photos would look dull
def icc_options(image: Image.Image) -> dict[str, Any]:
    icc_profile = image.info.get("icc_profile")
    return {"icc_profile": icc_profile} if icc_profile else {}


def save_webp(image: Image.Image, target: Path, size: tuple[int, int], quality: int) -> None:
    rendered = image.copy()
    rendered.thumbnail(size, Image.Resampling.LANCZOS)
    rendered.save(target, "WEBP", quality=quality, method=6, **icc_options(image))


def clean_original_image(image: Image.Image, target: Path, suffix: str) -> None:
    image_format = {".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG", ".webp": "WEBP"}[suffix]
    clean = image.copy()
    options: dict[str, Any] = {}
    if image_format == "JPEG":
        if clean.mode not in ("RGB", "L"):
            clean = clean.convert("RGB")
        options = {"quality": 95, "optimize": True}
    elif image_format == "PNG":
        options = {"optimize": True}
    else:
        options = {"quality": 95, "method": 6}
    clean.save(target, image_format, **options, **icc_options(image))


def make_image_item(
    source: Path,
    album_dir: Path,
    place: str | None,
    item_id: str | None = None,
) -> dict[str, Any]:
    item_id = item_id or media_id(source)
    suffix = source.suffix.lower()
    original_suffix = ".jpg" if suffix in {".heic", ".heif"} else suffix
    with Image.open(source) as source_image:
        taken_at = image_taken_at(source_image)
        image = ImageOps.exif_transpose(source_image)
        width, height = image.size
        if width <= 0 or height <= 0:
            fail(f"{source}: invalid image dimensions")

        original_path = album_dir / "original" / f"{item_id}{original_suffix}"
        thumb_path = album_dir / "thumbs" / f"{item_id}.webp"
        display_path = album_dir / "display" / f"{item_id}.webp"
        original_path.parent.mkdir(parents=True, exist_ok=True)
        thumb_path.parent.mkdir(parents=True, exist_ok=True)
        display_path.parent.mkdir(parents=True, exist_ok=True)
        clean_original_image(image, original_path, original_suffix)
        save_webp(image, thumb_path, THUMB_SIZE, 78)
        save_webp(image, display_path, (DISPLAY_LONG_EDGE, DISPLAY_LONG_EDGE), 84)

    item: dict[str, Any] = {
        "id": item_id,
        "type": "photo",
        "width": width,
        "height": height,
        "variants": {
            "thumb": variant(album_dir, thumb_path),
            "display": variant(album_dir, display_path),
            "original": variant(album_dir, original_path),
        },
    }
    if taken_at:
        item["takenAt"] = taken_at
    if place:
        item["place"] = place
    return item


def make_video_item(
    source: Path, album_dir: Path, place: str | None, item_id: str | None = None
) -> dict[str, Any]:
    item_id = item_id or media_id(source)
    suffix = source.suffix.lower()
    original_path = album_dir / "original" / f"{item_id}{suffix}"
    display_path = album_dir / "display" / f"{item_id}.mp4"
    poster_path = album_dir / "thumbs" / f"{item_id}.webp"
    original_path.parent.mkdir(parents=True, exist_ok=True)
    display_path.parent.mkdir(parents=True, exist_ok=True)
    poster_path.parent.mkdir(parents=True, exist_ok=True)

    # Stream copy keeps the original quality (and HDR); dropping data tracks removes location tracks
    run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(source),
            "-map",
            "0:v",
            "-map",
            "0:a?",
            "-map_metadata",
            "-1",
            "-map_metadata:s",
            "-1",
            "-map_chapters",
            "-1",
            "-c",
            "copy",
            *(["-movflags", "+faststart"] if suffix in {".mp4", ".mov", ".m4v"} else []),
            str(original_path),
        ]
    )
    scale = (
        f"scale='if(gte(iw,ih),min({VIDEO_LONG_EDGE},iw),-2)':"
        f"'if(gte(iw,ih),-2,min({VIDEO_LONG_EDGE},ih))'"
    )
    run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(source),
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-map_metadata",
            "-1",
            "-map_metadata:s",
            "-1",
            "-map_chapters",
            "-1",
            "-vf",
            scale,
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            str(display_path),
        ]
    )
    run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(display_path),
            "-frames:v",
            "1",
            "-vf",
            # `thumbnail` picks a representative frame instead of the often-black first one
            f"thumbnail,scale=-2:'min({THUMB_SIZE[1]},ih)'",
            str(poster_path),
        ]
    )
    info = video_info(display_path)
    item: dict[str, Any] = {
        "id": item_id,
        "type": "video",
        "width": info["width"],
        "height": info["height"],
        "variants": {
            "thumb": variant(album_dir, poster_path),
            "display": variant(album_dir, display_path),
            "original": variant(album_dir, original_path),
        },
    }
    # The display copy has its metadata stripped, so the capture time comes from the source
    taken_at = video_taken_at(video_info(source).get("created_at"))
    if taken_at:
        item["takenAt"] = taken_at
    if place:
        item["place"] = place
    return item


def variant(album_dir: Path, path: Path) -> dict[str, Any]:
    return {
        "url": path.relative_to(album_dir).as_posix(),
        "bytes": path.stat().st_size,
    }


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def manifest_from_processed(
    album_dir: Path,
    album_id: str,
    title: str,
    date: str | None,
    place: str | None,
) -> dict[str, Any]:
    display_dir = next(
        (album_dir / name for name in ("display", "web") if (album_dir / name).is_dir()),
        None,
    )
    if display_dir is None:
        fail(f"{album_dir}: expected a display/ or web/ directory")
    thumb_dir = album_dir / "thumbs"
    if not thumb_dir.is_dir():
        fail(f"{album_dir}: expected a thumbs/ directory")

    items = []
    for asset in sorted(display_dir.iterdir(), key=lambda path: path.name.casefold()):
        if not asset.is_file() or asset.suffix.lower() not in {".webp", ".mp4"}:
            continue
        item_id = asset.stem
        thumbnail = thumb_dir / f"{item_id}.webp"
        if not thumbnail.is_file():
            fail(f"{asset}: missing matching thumbnail {thumbnail}")
        if asset.suffix.lower() == ".webp":
            with Image.open(asset) as image:
                image = ImageOps.exif_transpose(image)
                width, height = image.size
            item_type = "photo"
        else:
            info = video_info(asset)
            width, height = info["width"], info["height"]
            item_type = "video"

        variants = {
            "thumb": variant(album_dir, thumbnail),
            "display": variant(album_dir, asset),
        }
        original_dir = album_dir / "original"
        if original_dir.is_dir():
            originals = sorted(original_dir.glob(f"{item_id}.*"))
            if originals:
                variants["original"] = variant(album_dir, originals[0])
        item: dict[str, Any] = {
            "id": item_id,
            "type": item_type,
            "width": width,
            "height": height,
            "variants": variants,
        }
        if place:
            item["place"] = place
        items.append(item)

    archive = album_dir / f"{album_id}.zip"

    known_ids = {Path(item["variants"]["thumb"]["url"]).stem for item in items}
    dangling = sorted(
        path.name for path in thumb_dir.glob("*.webp") if path.stem not in known_ids
    )
    if dangling:
        fail(f"{thumb_dir}: thumbnails without display assets: {', '.join(dangling)}")
    if not items:
        fail(f"{display_dir}: no supported display media found")

    result: dict[str, Any] = {
        "version": 1,
        "generatedAt": utc_now(),
        "id": album_id,
        "title": title,
        "count": len(items),
        "cover": items[0]["variants"]["thumb"]["url"],
        "items": items,
    }
    if date:
        result["date"] = date
    if place:
        result["place"] = place
    if archive.is_file():
        result["archive"] = variant(album_dir, archive)
    return result


def command_manifest(args: argparse.Namespace) -> None:
    album_dir = args.album_dir.resolve()
    manifest = manifest_from_processed(album_dir, args.album_id, args.title, args.date, args.place)
    write_json(album_dir / "manifest.json", manifest)
    print(f"Wrote {album_dir / 'manifest.json'} ({len(manifest['items'])} items)")
    print_album_upload_steps(album_dir)


def command_process(args: argparse.Namespace) -> None:
    source_dir = args.source_dir.resolve()
    output_root = args.output_dir.resolve()
    if not source_dir.is_dir():
        fail(f"Source directory does not exist: {source_dir}")
    album_dir = output_root / args.album_id
    if album_dir.exists():
        fail(f"Album output already exists: {album_dir}; choose a new output directory")
    output_root.mkdir(parents=True, exist_ok=True)
    files = sorted(
        (
            path
            for path in source_dir.iterdir()
            if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS | VIDEO_EXTENSIONS
        ),
        key=lambda path: path.name.casefold(),
    )
    if not files:
        fail(f"{source_dir}: no supported media files found")
    if not HEIF_AVAILABLE and any(path.suffix.lower() in {".heic", ".heif"} for path in files):
        fail(
            "HEIC/HEIF input requires pillow-heif; install "
            "src/functions/static/requirements-family-media.txt"
        )

    with tempfile.TemporaryDirectory(prefix=f".{args.album_id}-", dir=output_root) as temp_dir:
        staging_dir = Path(temp_dir) / args.album_id
        staging_dir.mkdir()
        items = []
        seen: dict[str, str] = {}
        for source in files:
            item_id = media_id(source)
            if item_id in seen:
                print(f"Skipping {source.name}: same content as {seen[item_id]}")
                continue
            seen[item_id] = source.name
            print(f"Processing {source.name}")
            if source.suffix.lower() in IMAGE_EXTENSIONS:
                items.append(make_image_item(source, staging_dir, args.place, item_id))
            else:
                items.append(make_video_item(source, staging_dir, args.place, item_id))
        # Stable sort: undated items keep their filename order at the end
        items.sort(key=capture_sort_key)

        manifest: dict[str, Any] = {
            "version": 1,
            "generatedAt": utc_now(),
            "id": args.album_id,
            "title": args.title,
            "count": len(items),
            "cover": items[0]["variants"]["thumb"]["url"],
            "items": items,
        }
        if args.date:
            manifest["date"] = args.date
        if args.place:
            manifest["place"] = args.place
        if args.zip:
            archive = staging_dir / f"{args.album_id}.zip"
            with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_STORED) as zipped:
                for path in sorted((staging_dir / "original").iterdir()):
                    if path.is_file():
                        zipped.write(path, path.name)
            manifest["archive"] = variant(staging_dir, archive)
        write_json(staging_dir / "manifest.json", manifest)
        os.replace(staging_dir, album_dir)
    print(f"Wrote {album_dir} ({len(items)} items)")
    print_album_upload_steps(album_dir)


def capture_sort_key(item: dict[str, Any]) -> tuple[bool, datetime]:
    try:
        taken_at = datetime.fromisoformat(item["takenAt"])
    except (KeyError, ValueError):
        return (True, datetime.max)
    # Videos record UTC; photos without an EXIF offset are local time and compared as-is
    if taken_at.tzinfo:
        taken_at = taken_at.astimezone(timezone.utc).replace(tzinfo=None)
    return (False, taken_at)


def print_album_upload_steps(album_dir: Path) -> None:
    print(
        "\nUpload via the Cloudflare dashboard (R2 > family-media > Objects):\n"
        f"  1. Drag the folder {album_dir} into the bucket root, so its files land under {album_dir.name}/.\n"
        f"  2. Run `pnpm family-media index --albums-root {album_dir.parent}` and upload albums.json last,\n"
        "     so the album only appears once its files are in place."
    )
    too_large = [
        path for path in album_dir.rglob("*") if path.is_file() and path.stat().st_size > DASHBOARD_UPLOAD_LIMIT
    ]
    for path in too_large:
        print(
            f"WARNING: {path.relative_to(album_dir)} is over the dashboard's 300 MB limit; "
            "upload it with a different tool or leave it out."
        )


def command_index(args: argparse.Namespace) -> None:
    albums_root = args.albums_root.resolve()
    albums = []
    for manifest_path in sorted(albums_root.glob("*/manifest.json")):
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        albums.append(build_album_index_entry(manifest_path, manifest))
    if not albums:
        fail(f"{albums_root}: no album manifests found")
    write_json(albums_root / "albums.json", {"version": 1, "generatedAt": utc_now(), "albums": albums})
    print(f"Wrote {albums_root / 'albums.json'} ({len(albums)} albums)")
    print("Upload it to the bucket root via the Cloudflare dashboard, replacing the existing albums.json.")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    process = commands.add_parser("process", help="Process source media into an album directory")
    process.add_argument("--source-dir", type=Path, required=True)
    process.add_argument("--output-dir", type=Path, required=True, help="Parent directory for albums")
    process.add_argument("--album-id", required=True, type=validate_album_id)
    process.add_argument("--title", required=True)
    process.add_argument("--date", type=validate_album_date, help="Album date in YYYY-MM-DD format")
    process.add_argument("--place", help="Coarse location; never use precise GPS")
    process.add_argument("--zip", action="store_true", help="Create a store-only ZIP of sanitized originals")
    process.set_defaults(func=command_process)

    manifest = commands.add_parser("manifest", help="Build a manifest from existing thumbs/ plus web/ or display/")
    manifest.add_argument("--album-dir", type=Path, required=True)
    manifest.add_argument("--album-id", required=True, type=validate_album_id)
    manifest.add_argument("--title", required=True)
    manifest.add_argument("--date", type=validate_album_date, help="Album date in YYYY-MM-DD format")
    manifest.add_argument("--place", help="Coarse location; never use precise GPS")
    manifest.set_defaults(func=command_manifest)

    index = commands.add_parser("index", help="Build albums.json from per-album manifests")
    index.add_argument("--albums-root", type=Path, required=True)
    index.set_defaults(func=command_index)
    return parser


def validate_album_id(value: str) -> str:
    if not re.fullmatch(ALBUM_ID_PATTERN, value):
        raise argparse.ArgumentTypeError("album ID must contain lowercase letters, digits, or hyphens")
    return value


def validate_album_date(value: str) -> str:
    try:
        parsed = datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError as error:
        raise argparse.ArgumentTypeError(
            "date must be a real calendar date in YYYY-MM-DD format"
        ) from error
    if parsed.isoformat() != value:
        raise argparse.ArgumentTypeError("date must be in YYYY-MM-DD format")
    return value


def build_album_index_entry(manifest_path: Path, manifest: Any) -> dict[str, Any]:
    if not isinstance(manifest, dict):
        fail(f"{manifest_path}: manifest root must be a JSON object")
    for field in ("id", "title", "cover", "count"):
        if field not in manifest:
            fail(f"{manifest_path}: missing required field {field!r}")

    album_id = manifest["id"]
    title = manifest["title"]
    cover = manifest["cover"]
    count = manifest["count"]
    if not isinstance(album_id, str) or not re.fullmatch(ALBUM_ID_PATTERN, album_id):
        fail(f"{manifest_path}: id must contain lowercase letters, digits, or hyphens")
    if album_id != manifest_path.parent.name:
        fail(f"{manifest_path}: id {album_id!r} does not match album directory")
    if not isinstance(title, str) or not title.strip():
        fail(f"{manifest_path}: title must be a non-empty string")
    if isinstance(count, bool) or not isinstance(count, int) or count <= 0:
        fail(f"{manifest_path}: count must be a positive integer")
    if not isinstance(cover, str) or not cover:
        fail(f"{manifest_path}: cover must be a non-empty relative path")
    cover_path = PurePosixPath(cover)
    if cover_path.is_absolute() or any(part in {"", ".", ".."} for part in cover_path.parts):
        fail(f"{manifest_path}: cover must be a safe relative path")
    if not (manifest_path.parent / Path(*cover_path.parts)).is_file():
        fail(f"{manifest_path}: cover asset does not exist: {cover!r}")

    entry: dict[str, Any] = {
        "id": album_id,
        "title": title,
        "date": None,
        "cover": cover_path.as_posix(),
        "count": count,
    }
    if "date" in manifest:
        value = manifest["date"]
        if not isinstance(value, str):
            fail(f"{manifest_path}: date must be a YYYY-MM-DD string")
        try:
            parsed = datetime.strptime(value, "%Y-%m-%d").date()
        except ValueError:
            fail(f"{manifest_path}: date must be a real calendar date in YYYY-MM-DD format")
        if parsed.isoformat() != value:
            fail(f"{manifest_path}: date must be in YYYY-MM-DD format")
        entry["date"] = value
    return entry


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        args.func(args)
    except (OSError, ValueError, json.JSONDecodeError, subprocess.CalledProcessError) as error:
        print(f"family_media: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
