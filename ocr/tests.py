import base64
import io
import json
import os
import shutil
import tempfile

from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from PIL import Image, ImageDraw, ImageFont

from .models import OcrDocument

TEMP_MEDIA = tempfile.mkdtemp(prefix="pictext_test_media_")


def _make_sample_png(text: str = "Django PostgreSQL OCR 2026") -> bytes:
    font_path = r"C:\Windows\Fonts\segoeui.ttf"
    font = ImageFont.truetype(font_path, 34) if os.path.exists(font_path) else ImageFont.load_default()
    img = Image.new("RGB", (800, 180), "white")
    draw = ImageDraw.Draw(img)
    draw.text((30, 50), text, font=font, fill="black")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


@override_settings(MEDIA_ROOT=TEMP_MEDIA)
class OcrApiTests(TestCase):
    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(TEMP_MEDIA, ignore_errors=True)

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
            data=json.dumps({
                "filename": "vercel.png",
                "format": "PNG",
                "width": prep["width"],
                "height": prep["height"],
                "mode": "auto",
                "rotate": 0,
                "language": "eng",
                "text": "Vercel Linux Fallback",
                "lines": [{"text": "Vercel Linux Fallback", "bbox": {"x": 10, "y": 10, "w": 200, "h": 30}, "words": []}],
                "preview_data_url": prep["preview_data_url"],
            }),
            content_type="application/json",
        )
        self.assertEqual(save_resp.status_code, 201)
        saved = save_resp.json()
        self.assertTrue(saved["saved"])
        self.assertEqual(saved["text"], "Vercel Linux Fallback")
