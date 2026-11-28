import argparse
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageCms

from src.functions.static.family_media import (
    build_album_index_entry,
    command_process,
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

    def test_process_skips_duplicates_and_orders_by_capture_time(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            source_dir = root / "source"
            source_dir.mkdir()
            for name, colour, taken_at, offset in (
                ("a.jpg", "red", "2015:06:05 18:00:00", "+03:00"),
                ("b.jpg", "blue", "2015:06:05 16:00:00", "+00:00"),
            ):
                exif = Image.Exif()
                exif.get_ifd(0x8769).update({36867: taken_at, 36881: offset})
                Image.new("RGB", (40, 20), colour).save(source_dir / name, exif=exif)
            shutil.copy(source_dir / "a.jpg", source_dir / "c.jpg")

            command_process(
                argparse.Namespace(
                    source_dir=source_dir,
                    output_dir=root / "out",
                    album_id="album",
                    title="Album",
                    date=None,
                    place=None,
                    zip=False,
                )
            )

            manifest = json.loads((root / "out/album/manifest.json").read_text(encoding="utf-8"))
            # a.jpg is 15:00 UTC, so it comes before b.jpg at 16:00 UTC; c.jpg duplicates a.jpg
            self.assertEqual(
                [item["takenAt"] for item in manifest["items"]],
                ["2015-06-05T18:00:00+03:00", "2015-06-05T16:00:00+00:00"],
            )
            self.assertEqual(manifest["cover"], manifest["items"][0]["variants"]["thumb"]["url"])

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
            self.assertEqual(build_album_index_entry(manifest_path, valid)["cover"], "thumb.webp")
            with self.assertRaisesRegex(ValueError, "safe relative path"):
                build_album_index_entry(manifest_path, {**valid, "cover": "../secret.webp"})


if __name__ == "__main__":
    unittest.main()
