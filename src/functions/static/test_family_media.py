import argparse
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageCms

from src.functions.static.family_media import (
    build_album_index_entry,
    command_sync,
    make_image_item,
    manifest_from_processed,
    validate_album_date,
)


class FamilyMediaTests(unittest.TestCase):
    def test_processing_records_rotated_dimensions_and_strips_exif(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            source = root / "photo.jpg"
            image = Image.new("RGB", (40, 20), "red")
            exif = Image.Exif()
            exif[274] = 6
            image.save(source, exif=exif)

            item = make_image_item(source, root / "album", "Crete")

            self.assertEqual((item["width"], item["height"]), (20, 40))
            self.assertEqual(item["place"], "Crete")
            original = root / "album" / item["variants"]["original"]["url"]
            with Image.open(original) as cleaned:
                self.assertEqual(cleaned.getexif(), {})

    def test_processing_keeps_colour_profiles(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            source = root / "photo.jpg"
            icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
            Image.new("RGB", (40, 20), "red").save(source, icc_profile=icc)

            item = make_image_item(source, root / "album", None)

            for name in ("thumb", "display", "original"):
                with Image.open(root / "album" / item["variants"][name]["url"]) as output:
                    self.assertEqual(output.info.get("icc_profile"), icc, name)

    def test_manifest_includes_web_photo_dimensions(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            album_dir = Path(temp_dir)
            (album_dir / "thumbs").mkdir()
            (album_dir / "web").mkdir()
            Image.new("RGB", (20, 30), "blue").save(album_dir / "thumbs/photo.webp", "WEBP")
            Image.new("RGB", (200, 300), "blue").save(album_dir / "web/photo.webp", "WEBP")
            (album_dir / "test-album.zip").write_bytes(b"zip")
            manifest = manifest_from_processed(
                album_dir, "test-album", "Test album", "2015-06-05", None
            )

            self.assertEqual(manifest["archive"], {"url": "test-album.zip", "bytes": 3})
            self.assertEqual(manifest["count"], 1)
            self.assertEqual(manifest["items"][0]["type"], "photo")
            self.assertEqual(
                (manifest["items"][0]["width"], manifest["items"][0]["height"]),
                (200, 300),
            )
            self.assertEqual(manifest["items"][0]["variants"]["display"]["url"], "web/photo.webp")

    def test_sync_defaults_to_dry_run_and_keeps_credentials_out_of_args(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            album_dir = root / "album"
            album_dir.mkdir()
            binary_dir = root / "bin"
            binary_dir.mkdir()
            capture = root / "rclone-capture.json"
            rclone = binary_dir / "rclone"
            rclone.write_text(
                "#!/usr/bin/env python3\n"
                "import json, os, sys\n"
                "config = sys.argv[sys.argv.index('--config') + 1]\n"
                "with open(os.environ['RCLONE_CAPTURE'], 'a') as capture:\n"
                "    capture.write(json.dumps({'args': sys.argv[1:], 'config': open(config).read()}) + '\\n')\n",
                encoding="utf-8",
            )
            rclone.chmod(0o755)
            with patch.dict(
                os.environ,
                {
                    "PATH": f"{binary_dir}:{os.environ['PATH']}",
                    "RCLONE_CAPTURE": str(capture),
                    "R2_ACCESS_KEY_ID": "test-access",
                    "R2_SECRET_ACCESS_KEY": "test-secret",
                    "R2_ENDPOINT": "https://example.r2.cloudflarestorage.com",
                    "R2_BUCKET": "family-media",
                },
            ):
                command_sync(
                    argparse.Namespace(
                        album_dir=album_dir,
                        albums_index=None,
                        execute=False,
                        prune=False,
                    )
                )

            calls = [json.loads(line) for line in capture.read_text(encoding="utf-8").splitlines()]
            self.assertEqual(len(calls), 2)
            for call in calls:
                self.assertIn("--dry-run", call["args"])
                self.assertIn("family-media:family-media/album", call["args"])
                self.assertNotIn("test-secret", " ".join(call["args"]))
                self.assertIn("secret_access_key = test-secret", call["config"])
            self.assertNotIn("Content-Disposition: attachment", calls[0]["args"])
            self.assertIn("Content-Disposition: attachment", calls[1]["args"])

    def test_album_dates_must_be_valid_iso_dates(self) -> None:
        self.assertEqual(validate_album_date("2015-06-05"), "2015-06-05")
        for invalid in ("2015-2-05", "2015-02-29", "yesterday"):
            with self.subTest(invalid=invalid), self.assertRaises(argparse.ArgumentTypeError):
                validate_album_date(invalid)

    def test_index_entry_rejects_missing_fields_and_unsafe_cover(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            album_dir = Path(temp_dir) / "album"
            album_dir.mkdir()
            manifest_path = album_dir / "manifest.json"
            with self.assertRaisesRegex(ValueError, "missing required field 'cover'"):
                build_album_index_entry(
                    manifest_path,
                    {"id": "album", "title": "Album", "count": 1},
                )
            (album_dir / "thumb.webp").write_bytes(b"thumb")
            valid = {"id": "album", "title": "Album", "count": 1, "cover": "thumb.webp"}
            self.assertEqual(build_album_index_entry(manifest_path, valid)["cover"], "album/thumb.webp")
            with self.assertRaisesRegex(ValueError, "safe relative path"):
                build_album_index_entry(manifest_path, {**valid, "cover": "../secret.webp"})


if __name__ == "__main__":
    unittest.main()
