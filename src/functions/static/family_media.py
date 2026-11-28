#!/usr/bin/env python3
"""Process family media albums, generate manifests, and safely sync them to R2.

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
import shutil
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
THUMB_SIZE = (400, 400)
DISPLAY_LONG_EDGE = 2048
VIDEO_LONG_EDGE = 1920
PIPELINE_VERSION = 1
ALBUM_ID_PATTERN = r"[a-z0-9][a-z0-9-]*"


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
    raw = exif.get(36867) or exif.get(306)
    if not raw:
        return None
    try:
        return datetime.strptime(str(raw), "%Y:%m:%d %H:%M:%S").isoformat()
    except ValueError:
        return None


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
) -> dict[str, Any]:
    item_id = media_id(source)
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


def make_video_item(source: Path, album_dir: Path, place: str | None) -> dict[str, Any]:
    item_id = media_id(source)
    original_path = album_dir / "original" / f"{item_id}.mp4"
    display_path = album_dir / "display" / f"{item_id}.mp4"
    poster_path = album_dir / "thumbs" / f"{item_id}.webp"
    original_path.parent.mkdir(parents=True, exist_ok=True)
    display_path.parent.mkdir(parents=True, exist_ok=True)
    poster_path.parent.mkdir(parents=True, exist_ok=True)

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
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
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
            "scale='if(gte(iw,ih),min(400,iw),-2)':'if(gte(iw,ih),-2,min(400,ih))'",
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
    taken_at = video_taken_at(info.get("created_at"))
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
        for source in files:
            print(f"Processing {source.name}")
            if source.suffix.lower() in IMAGE_EXTENSIONS:
                items.append(make_image_item(source, staging_dir, args.place))
            else:
                items.append(make_video_item(source, staging_dir, args.place))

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
    if args.zip:
        print(f"Wrote store-only archive {album_dir / f'{args.album_id}.zip'}")
    print(f"Wrote {album_dir / 'manifest.json'} ({len(items)} items)")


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


def load_env_file(path: Path) -> None:
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        key = key.strip()
        value = value.strip().strip("\"'")
        if key and key not in os.environ:
            os.environ[key] = value


def command_sync(args: argparse.Namespace) -> None:
    source = args.album_dir.resolve() if args.album_dir else None
    index = args.albums_index.resolve() if args.albums_index else None
    if source and not source.is_dir():
        fail(f"Album directory does not exist: {source}")
    if index and not index.is_file():
        fail(f"Albums index does not exist: {index}")
    if not source and not index:
        fail("Provide --album-dir, --albums-index, or both")
    if args.prune and not args.execute:
        fail("--prune requires --execute; otherwise the sync is a dry run")
    if args.prune and not source:
        fail("--prune applies to an album directory; pass --album-dir")

    repo_root = Path(__file__).resolve().parents[3]
    load_env_file(repo_root / ".env")
    required = ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_ENDPOINT", "R2_BUCKET")
    missing = [key for key in required if not os.environ.get(key)]
    if missing:
        fail(f"Missing R2 settings in environment or .env: {', '.join(missing)}")
    for key in required:
        if any(character in os.environ[key] for character in "\r\n"):
            fail(f"{key} must not contain newline characters")
    if not os.environ["R2_ENDPOINT"].startswith("https://"):
        fail("R2_ENDPOINT must be an HTTPS URL")
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]*", os.environ["R2_BUCKET"]):
        fail("R2_BUCKET contains unsupported characters")
    if shutil.which("rclone") is None:
        fail("rclone is required for R2 sync; install it and retry")

    with tempfile.TemporaryDirectory(prefix="family-media-rclone-") as temp_dir:
        config_path = Path(temp_dir) / "rclone.conf"
        config_path.write_text(
            "[family-media]\n"
            "type = s3\n"
            "provider = Cloudflare\n"
            "region = auto\n"
            f"access_key_id = {os.environ['R2_ACCESS_KEY_ID']}\n"
            f"secret_access_key = {os.environ['R2_SECRET_ACCESS_KEY']}\n"
            f"endpoint = {os.environ['R2_ENDPOINT']}\n"
            "no_check_bucket = true\n",
            encoding="utf-8",
        )
        config_path.chmod(0o600)
        base_command = ["rclone", "--config", str(config_path)]
        if not args.execute:
            print("Dry run only. Pass --execute to upload; --prune additionally deletes remote-only files.")
        if args.prune:
            print("WARNING: prune mode deletes remote files absent from the local album.")
        if source:
            mode = "sync" if args.prune else "copy"
            # Cross-origin links ignore `download`, so downloads need the header to save instead of open
            downloads = ["--include", "/original/**", "--include", f"/{source.name}.zip"]
            passes = [
                ["--exclude", "/original/**", "--exclude", f"/{source.name}.zip"],
                [*downloads, "--header-upload", "Content-Disposition: attachment"],
            ]
            for filters in passes:
                command = base_command + [
                    mode,
                    str(source),
                    f"family-media:{os.environ['R2_BUCKET']}/{source.name}",
                    *filters,
                    "--progress",
                ]
                if not args.execute:
                    command.append("--dry-run")
                subprocess.run(command, check=True)
        if index:
            command = base_command + [
                "copyto",
                str(index),
                f"family-media:{os.environ['R2_BUCKET']}/albums.json",
                "--progress",
            ]
            if not args.execute:
                command.append("--dry-run")
            subprocess.run(command, check=True)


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

    sync = commands.add_parser("sync", help="Copy an album to R2 (dry-run unless --execute)")
    sync.add_argument("--album-dir", type=Path, help="Local album directory to upload to its R2 prefix")
    sync.add_argument("--albums-index", type=Path, help="Local albums.json to upload to the bucket root")
    sync.add_argument("--execute", action="store_true", help="Perform the remote operation")
    sync.add_argument("--prune", action="store_true", help="Use rclone sync; requires --execute")
    sync.set_defaults(func=command_sync)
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
        "cover": f"{album_id}/{cover_path.as_posix()}",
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
