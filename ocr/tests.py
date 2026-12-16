import base64
import io
import json
import os
import tempfile
from unittest.mock import patch
from uuid import uuid4

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, override_settings
from PIL import Image, ImageDraw, ImageFont

from .models import OcrDocument


def _make_sample_png(text: str = "Django PostgreSQL OCR 2026") -> bytes:
    font_path = r"C:\Windows\Fonts\segoeui.ttf"
    font = (
        ImageFont.truetype(font_path, 34)
        if os.path.exists(font_path)
        else ImageFont.load_default(size=34)
    )
    img = Image.new("RGB", (800, 180), "white")
    draw = ImageDraw.Draw(img)
    draw.text((30, 50), text, font=font, fill="black")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class OcrApiTests(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="pictext_test_media_")
        self.addCleanup(temp.cleanup)
        self.enterContext(override_settings(MEDIA_ROOT=temp.name))

    def windows_worker(self, text):
        # Exercise the real native upload, preprocessing, box scaling and history
        # code without requiring PowerShell or a particular Windows language pack.
        self.enterContext(patch("ocr.views.is_windows_ocr_available", return_value=True))
        self.enterContext(patch("ocr.views.WORKER.ensure_started", return_value={"max_dimension": 2600}))
        self.enterContext(
            patch(
                "ocr.views.WORKER.recognize_file",
                return_value={
                    "ok": True,
                    "language": "en-US",
                    "lines": [{"text": text, "bbox": {"x": 60, "y": 100, "w": 200, "h": 80}}],
                },
            )
        )

    def test_index_and_health(self):
        resp = self.client.get("/")
        self.assertEqual(resp.status_code, 200)
        self.assertContains(resp, "PicText")

        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        data = health.json()
        self.assertTrue(data["worker_ready"])
        self.assertTrue(data["db_connected"])

    def test_ocr_extract_history_edit_rescan_delete(self):
        self.windows_worker("Invoice Total 420")
        png_bytes = _make_sample_png("Invoice Total 420")
        b64 = "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")

        # 1. Extract via JSON
        resp = self.client.post(
            "/api/ocr",
            data=json.dumps({"image_base64": b64, "filename": "invoice.png", "mode": "auto"}),
            content_type="application/json",
        )
        self.assertEqual(resp.status_code, 201)
        created = resp.json()
        self.assertTrue(created["ok"])
        self.assertIn("Invoice", created["text"])
        self.assertEqual(created["lines"][0]["bbox"]["x"], 30)
        doc_id = created["id"]
        self.assertEqual(OcrDocument.objects.count(), 1)

        # 2. List & search history
        hist = self.client.get("/api/history?q=Invoice")
        self.assertEqual(hist.status_code, 200)
        self.assertEqual(hist.json()["count"], 1)

        # 3. Edit extracted text via PATCH
        patch = self.client.patch(
            f"/api/history/{doc_id}",
            data=json.dumps({"edited_text": "Edited Invoice 420"}),
            content_type="application/json",
        )
        self.assertEqual(patch.status_code, 200)
        self.assertEqual(patch.json()["edited_text"], "Edited Invoice 420")

        # 4. Rescan stored image with another mode
        rescan = self.client.post(
            f"/api/history/{doc_id}/rescan",
            data=json.dumps({"mode": "enhance", "rotate": 0}),
            content_type="application/json",
        )
        self.assertEqual(rescan.status_code, 200)
        self.assertEqual(rescan.json()["mode"], "enhance")

        # 5. Delete document
        delete_resp = self.client.delete(f"/api/history/{doc_id}")
        self.assertEqual(delete_resp.status_code, 200)
        self.assertEqual(OcrDocument.objects.count(), 0)

    def test_multipart_upload(self):
        self.windows_worker("Multipart Upload Works")
        png_bytes = _make_sample_png("Multipart Upload Works")
        upload = SimpleUploadedFile("snap.png", png_bytes, content_type="image/png")
        resp = self.client.post("/api/ocr", {"file": upload, "mode": "auto"})
        self.assertEqual(resp.status_code, 201)
        self.assertIn("Multipart", resp.json()["text"])

    def test_vercel_client_ocr_fallback_and_save(self):
        png_bytes = _make_sample_png("Vercel Linux Fallback")
        b64 = "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")

        with patch("ocr.views.is_windows_ocr_available", return_value=False):
            prep_resp = self.client.post(
                "/api/ocr",
                data=json.dumps({"image_base64": b64, "filename": "vercel.png", "mode": "auto"}),
                content_type="application/json",
            )
            self.assertEqual(prep_resp.status_code, 200)
            prep = prep_resp.json()
            self.assertTrue(prep["needs_client_ocr"])
            self.assertTrue(prep["ocr_data_url"].startswith("data:image/png;base64,"))

        save_resp = self.client.post(
            "/api/ocr/save",
            data=json.dumps(
                {
                    "filename": "vercel.png",
                    "format": "PNG",
                    "width": prep["width"],
                    "height": prep["height"],
                    "mode": "auto",
                    "rotate": 0,
                    "language": "eng",
                    "text": "Vercel Linux Fallback",
                    "lines": [
                        {
                            "text": "Vercel Linux Fallback",
                            "bbox": {"x": 10, "y": 10, "w": 200, "h": 30},
                            "words": [],
                        }
                    ],
                    "preview_data_url": prep["preview_data_url"],
                }
            ),
            content_type="application/json",
        )
        self.assertEqual(save_resp.status_code, 201)
        saved = save_resp.json()
        self.assertTrue(saved["saved"])
        self.assertEqual(saved["text"], "Vercel Linux Fallback")

    def test_skip_history_and_worker_fallback(self):
        self.windows_worker("Sample")
        response = self.client.post(
            "/api/ocr",
            {
                "file": SimpleUploadedFile("sample.png", _make_sample_png()),
                "save": "false",
            },
        )
        self.assertEqual(response.json()["text"], "Sample")
        self.assertFalse(response.json()["saved"])
        self.assertFalse(OcrDocument.objects.exists())
        with (
            patch("ocr.views.WORKER.ensure_started", side_effect=RuntimeError("Unavailable")),
            self.assertLogs("ocr.views", level="WARNING"),
        ):
            response = self.client.post(
                "/api/ocr",
                {"file": SimpleUploadedFile("sample.png", _make_sample_png())},
            )
        self.assertTrue(response.json()["needs_client_ocr"])


class BrowserOcrApiTests(TestCase):
    def setUp(self):
        self.enterContext(patch("ocr.views.is_windows_ocr_available", return_value=False))
        self.client.get("/")
        self.png = _make_sample_png("Client picture")
        self.data = {
            "filename": "bill.png",
            "width": 800,
            "height": 180,
            "text": "Client picture",
            "lines": [],
            "preview_data_url": "data:image/png;base64," + base64.b64encode(self.png).decode(),
        }

    def save(self, data=None):
        response = self.client.post("/api/ocr/save", data or self.data, content_type="application/json")
        self.assertIn(response.status_code, (200, 201))
        self.assertTrue(response.json()["saved"])
        return response.json()

    def test_history_follows_browser_and_old_scans_remain_in_admin(self):
        old = OcrDocument.objects.create(filename="legacy.png")
        saved = self.save()
        other = Client()
        other.get("/")
        self.assertEqual(other.get("/api/history").json()["count"], 0)
        path = "/api/history/" + saved["id"]
        self.assertEqual(other.get(path).status_code, 404)
        self.assertEqual(
            other.patch(path, {"edited_text": "note"}, content_type="application/json").status_code, 404
        )
        self.assertEqual(other.delete(path).status_code, 404)
        self.assertEqual(other.post(path + "/rescan").status_code, 404)
        self.assertEqual(
            other.post(
                "/api/ocr/save", {**self.data, "doc_id": saved["id"]}, content_type="application/json"
            ).status_code,
            404,
        )
        self.assertEqual(self.client.get(f"/api/history/{old.pk}").status_code, 404)
        self.assertEqual(OcrDocument.objects.count(), 2)
        self.assertEqual(self.client.get(path).json()["edited_text"], self.data["text"])
        self.assertEqual(self.client.get("/api/history").json()["count"], 1)

    def test_search_and_compact_edits(self):
        saved = self.save()
        path = "/api/history/" + saved["id"]
        text = "Django test " * 50
        edited = self.client.patch(
            path + "?compact=1", {"edited_text": text}, content_type="application/json"
        )
        self.assertEqual(edited.json(), {"saved": True, "ok": True})
        item = self.client.get("/api/history?compact=1&q=django").json()["items"][0]
        self.assertEqual(item["edited_text"], text[:160])
        self.assertNotIn("preview_url", item)
        self.assertEqual(self.client.get(path).json()["edited_text"], text)
        self.assertEqual(self.client.get("/api/history?q=absent").json()["count"], 0)

    def test_rotations_use_the_current_preview_as_the_reference(self):
        saved = self.save({**self.data, "format": "JPEG"})
        for angle, mode in [(90, "auto"), (90, "enhance"), (180, "standard"), (0, "auto")]:
            prep = self.client.post(
                "/api/history/" + saved["id"] + "/rescan",
                {"rotate": angle, "mode": mode},
                content_type="application/json",
            ).json()
            self.assertEqual(prep["rotate"], angle)
            self.assertEqual(prep["format"], "JPEG")
            self.assertEqual((prep["width"], prep["height"]), (180, 800) if angle == 90 else (800, 180))
            saved = self.save({**prep, "doc_id": saved["id"], "text": "New scan"})
        self.assertEqual(OcrDocument.objects.count(), 1)

    def test_multi_page_save_and_rescan(self):
        buf = io.BytesIO()
        with Image.open(io.BytesIO(self.png)) as src:
            src.save(
                buf, format="TIFF", save_all=True, append_images=[Image.new("RGB", (300, 160), "red")]
            )
        source = SimpleUploadedFile("scan.tiff", buf.getvalue(), "image/tiff")
        prep = self.client.post("/api/ocr", {"file": source}).json()
        self.assertEqual(prep["page_count"], 2)
        source.seek(0)
        data = self.client.post(
            "/api/ocr/save",
            {
                "result": json.dumps({**prep, "text": "First page"}),
                "source": source,
            },
        ).json()
        second = self.client.post(
            "/api/history/" + data["id"] + "/rescan", {"page": 1}, content_type="application/json"
        ).json()
        self.assertEqual((second["page"], second["page_count"]), (1, 2))
        self.assertEqual((second["width"], second["height"]), (300, 160))
        self.assertEqual(second["format"], "TIFF")

    def test_heic_phone_picture(self):
        buf = io.BytesIO()
        with Image.open(io.BytesIO(self.png)) as src:
            src.save(buf, format="HEIF")
        prep = self.client.post(
            "/api/ocr",
            {
                "file": SimpleUploadedFile("photo.heic", buf.getvalue(), "image/heic"),
            },
        ).json()
        self.assertTrue(prep["needs_client_ocr"])
        self.assertEqual(prep["format"], "HEIF")

    def test_unreadable_input_and_invalid_rescan(self):
        for data in [{"file": SimpleUploadedFile("bad.jpg", b"broken")}, {}]:
            response = self.client.post("/api/ocr", data)
            self.assertEqual(response.status_code, 400)
            self.assertTrue(response.json()["error"])
        for data in [[], {"doc_id": "wrong"}, {"lines": ["bad"]}, {"width": -1}, {"rotate": 42}]:
            body = {**self.data, **data} if isinstance(data, dict) else data
            response = self.client.post("/api/ocr/save", body, content_type="application/json")
            self.assertEqual(response.status_code, 400)
        saved = self.save()
        path = "/api/history/" + saved["id"]
        for bad in [{"rotate": "right"}, {"page": -1}, {"mode": "missing"}]:
            self.assertEqual(
                self.client.post(path + "/rescan", bad, content_type="application/json").status_code, 400
            )
        self.assertEqual(
            self.client.post(
                "/api/ocr/save", {**self.data, "doc_id": str(uuid4())}, content_type="application/json"
            ).status_code,
            404,
        )
        self.assertEqual(OcrDocument.objects.count(), 1)

    def test_exif_orientation_and_bounded_photo_response(self):
        image = Image.effect_noise((3000, 1500), 55).convert("RGB")
        exif = Image.Exif()
        exif[274] = 6  # Phone held in portrait orientation
        buf = io.BytesIO()
        image.save(buf, format="JPEG", exif=exif)
        response = self.client.post(
            "/api/ocr",
            {
                "file": SimpleUploadedFile("photo.jpg", buf.getvalue(), "image/jpeg"),
            },
        )
        data = response.json()
        self.assertEqual((data["width"], data["height"]), (1300, 2600))
        self.assertTrue(data["preview_data_url"].startswith("data:image/jpeg;base64,"))
        self.assertLess(len(response.content), 4 * 1024 * 1024)

    def test_compact_save_skips_duplicate_preview(self):
        response = self.client.post(
            "/api/ocr/save?compact=1", self.data, content_type="application/json"
        )
        data = response.json()
        self.assertTrue(data["saved"])
        self.assertNotIn("preview_url", data)
        detail = self.client.get("/api/history/" + data["id"])
        self.assertEqual(detail.json()["preview_url"], self.data["preview_data_url"])
