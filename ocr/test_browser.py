"""Opt-in tests for the full Django and browser OCR flow, including the real worker."""

import os
from unittest import skipUnless
from unittest.mock import patch

from django.contrib.staticfiles.testing import StaticLiveServerTestCase

from .tests import _make_sample_png


@skipUnless(os.getenv("PICTEXT_BROWSER_TESTS") == "1", "Set PICTEXT_BROWSER_TESTS=1 to run Chromium")
class ScannerBrowserTests(StaticLiveServerTestCase):
    host = "127.0.0.1"

    def setUp(self):
        from playwright.sync_api import sync_playwright

        self.enterContext(patch("ocr.views.is_windows_ocr_available", return_value=False))
        playwright = self.enterContext(sync_playwright())
        self.browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        self.addCleanup(self.browser.close)
        self.errors = []
        self.page = self.browser.new_page(permissions=["clipboard-read", "clipboard-write"])
        self.addCleanup(self.page.close)
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        # English scanning and typography must work with third-party requests blocked.
        self.page.route("https://**", lambda route: route.abort())
        self.page.goto(self.live_server_url)
        self.page.locator('#languageSelect option[value="eng"]').wait_for(state="attached")

    def tearDown(self):
        self.assertEqual(self.errors, [])
        super().tearDown()

    def saved_scans(self):
        return self.page.request.get(self.live_server_url + "/api/history").json()["items"]

    def test_mobile_sample_copy_and_download(self):
        p = self.page
        for width in (320, 390, 768, 1366):
            p.set_viewport_size({"width": width, "height": 844})
            self.assertTrue(p.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            self.assertTrue(
                p.evaluate("""() => {
                const bar = document.querySelector('header').getBoundingClientRect();
                return [...document.querySelectorAll('header button')].every(b => {
                    const rect = b.getBoundingClientRect();
                    return rect.top >= bar.top && rect.bottom <= bar.bottom && rect.right <= bar.right;
                });
            }""")
            )
        p.set_viewport_size({"width": 390, "height": 844})
        self.assertTrue(p.locator("#dropzone [data-camera]").is_visible())
        p.click('[data-sample="receipt"]')
        p.wait_for_function("document.querySelector('#textEditor').value.includes('9.50')")
        self.assertGreater(p.locator(".ocr-box").count(), 2)
        self.assertEqual(len(self.saved_scans()), 0)
        p.click("#copyAllBtn")
        p.wait_for_function("document.querySelector('#copyAllLabel').innerText.includes('Copied')")
        self.assertIn("9.50", p.evaluate("navigator.clipboard.readText()"))
        p.fill("#textEditor", "Tea   2.00\n\nTotal   2.00")
        p.select_option("#cleanup", "spaces")
        p.click("#viewLinesBtn")
        p.fill("#searchInput", "tea")
        self.assertEqual(p.locator(".line-card").count(), 1)
        with p.expect_download() as download:
            p.click("#downloadTxtBtn")
        self.assertEqual(download.value.path().read_text(), "Tea 2.00\n\nTotal 2.00")
        self.assertTrue(p.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_batch_persists_both_edits_and_restores_history(self):
        p = self.page
        p.set_input_files(
            "#fileInput",
            [
                {
                    "name": f"{word}.png",
                    "mimeType": "image/png",
                    "buffer": _make_sample_png(f"{word} 123"),
                }
                for word in ("Invoice", "Receipt")
            ],
        )
        p.wait_for_function(
            "document.querySelectorAll('.queue-item').length === 2 && !document.querySelector('#copyAllQueueBtn').disabled"
        )
        self.assertIn("Invoice", p.input_value("#textEditor"))
        p.fill("#textEditor", "Red flowers")
        p.locator(".queue-item").nth(1).locator("button").first.click()
        self.assertIn("Receipt", p.input_value("#textEditor"))
        p.fill("#textEditor", "Blue flowers")
        p.click("#clearQueueBtn")
        p.wait_for_selector("#emptyState")
        self.assertEqual(
            {scan["edited_text"] for scan in self.saved_scans()}, {"Red flowers", "Blue flowers"}
        )
        p.reload()
        p.click("#historyBtn")
        p.fill("#historySearchInput", "Blue")
        p.wait_for_function("document.querySelectorAll('.history-item').length === 1")
        p.locator(".history-item button").first.click()
        p.wait_for_selector("#workspace")
        self.assertEqual(p.input_value("#textEditor"), "Blue flowers")
        p.once("dialog", lambda dialog: dialog.dismiss())
        p.click("#rotateRightBtn")
        self.assertEqual(p.input_value("#textEditor"), "Blue flowers")
        p.once("dialog", lambda dialog: dialog.accept())
        p.click("#rotateRightBtn")
        p.wait_for_function("document.querySelector('#imageMeta').textContent.includes('180 × 800')")
        p.click("#rotateLeftBtn")
        p.wait_for_function("document.querySelector('#imageMeta').textContent.includes('800 × 180')")
        self.assertIn("Receipt", p.input_value("#textEditor"))
        self.assertEqual(len(self.saved_scans()), 2)

    def test_invalid_file_and_retry_after_connection_failure(self):
        p = self.page
        p.set_input_files("#fileInput", {"name": "bad.txt", "mimeType": "text/plain", "buffer": b"test"})
        p.wait_for_selector("#toast.show")
        self.assertTrue(p.is_visible("#emptyState"))
        p.route("**/api/ocr", lambda route: route.abort(), times=1)
        p.click("#saveToggle")
        p.set_input_files(
            "#cameraInput",
            {
                "name": "phone.png",
                "mimeType": "image/png",
                "buffer": _make_sample_png("Picture 123"),
            },
        )
        p.wait_for_selector("#retryBtn")
        p.click("#retryBtn")
        p.wait_for_function("document.querySelector('#textEditor').value.includes('Picture')")
        self.assertFalse(self.saved_scans())
