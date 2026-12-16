# PicText

PicText turns photos, screenshots and documents into editable text. Open a sample receipt, note or boarding pass to try the complete scan flow without saving a picture.

## Scan and edit

- Choose a language, then drop files, paste a screenshot or use **Take photo** on a phone. Multiple pictures are processed in order.
- Scan JPEG, PNG, HEIC/HEIF, WebP, AVIF, BMP, TIFF, GIF, SVG or ICO images. Browsers render SVG files into PNG before upload. The file limit is 20 MB per image, or 4 MB when `VERCEL=1`. The server accepts images up to 50 megapixels and resizes large previews for OCR.
- Use the rotation controls, page arrows and scan modes for sideways photos, multi-page files and faint text. Each saved document keeps the current page's text. Copy or download edited text before switching pages.
- Edit text directly, clean up spacing, filter **Lines** or click a highlighted box to copy the original line. Use **Copy text**, Ctrl+Shift+C or the download button for a UTF-8 text file.
- Search saved scans in **History**. **Clear** closes the workspace. **Delete** in History removes the stored scan.
- Adjust text size and contrast in display settings. Theme and display preferences stay in the browser when local storage is available.

## How scanning and storage work

Django receives the picture for preprocessing on every scan. On Windows the app uses Windows.Media.Ocr when available. The browser fallback uses the Tesseract.js worker and English data already bundled in `extension/vendor/tesseract`. Other browser OCR languages, including Hindi, Tamil and Telugu, require a language data download from jsDelivr on first use. Native languages depend on the installed Windows packs.

**Save to history** is on by default. Turn it off before adding files to skip persistence. Sample scans always skip persistence. If saving fails, copy or download the result before leaving the page.

New website scans are grouped by a signed browser cookie lasting one year. Clearing the cookie, switching browsers or changing the Django signing key can remove access to this history. Stored records remain in the database until deleted. This is browser-based history without user accounts. Administrators can access stored scans in Django admin.

## Upgrading an existing installation

Install the new dependencies, apply migration `0003_scan_library_and_frames` and refresh static assets before serving the updated website.

```sh
python -m pip install -r requirements.txt
python manage.py migrate
python manage.py collectstatic --noinput
```

The migration adds nullable fields for the browser library and original multi-page images. Older rows have no browser identifier. They remain available in Django admin and are excluded from visitors' history. The extension retains its own local history. Extension uploads without the website cookie are also available to administrators.

Keep `extension/vendor/tesseract` in the deployment package until static files are collected. The website uses a local copy of DM Sans from `@fontsource-variable/dm-sans` 5.3.1 under the [SIL Open Font License](static/fonts/OFL.txt).

## Local setup

Use Python 3.12 or newer and a virtual environment. On Windows, activate with `.venv\Scripts\Activate.ps1` in PowerShell.

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

For PostgreSQL, create a database named `pictext` and copy `.env.example` to `.env`. Set the database credentials and a stable, random `DJANGO_SECRET_KEY`. You can also provide `DATABASE_URL`. For a quick local trial with SQLite, set `DJANGO_TEST_SQLITE=1` in `.env`.

```sh
python manage.py migrate
python manage.py runserver 127.0.0.1:8000
```

Open [PicText](http://127.0.0.1:8000). On Windows, `start.bat` also launches the configured development server. For a hosted installation, configure the allowed host, turn off debug mode and use HTTPS for browser clipboard features.

## Tests

Use a separate test database. Run the API and image-processing suite with `python manage.py test`. The Windows tests replace just the PowerShell worker so both server paths can be exercised on Linux.

To also run the end-to-end Chromium tests with real English recognition and third-party requests blocked, install Playwright in your development environment.

```sh
python -m pip install playwright
python -m playwright install chromium
DJANGO_TEST_SQLITE=1 PICTEXT_BROWSER_TESTS=1 python manage.py test
```

Set `CHROMIUM_PATH` to use an existing Chromium executable. Leave `DJANGO_TEST_SQLITE` unset to test against PostgreSQL with a database user that can create the temporary test database.

## Chrome and Edge extension

1. Open `chrome://extensions` or `edge://extensions` and turn on developer mode.
2. Click **Load unpacked** and select the `extension` directory.
3. Click the PicText toolbar icon to open the side panel. Use **Snip Screen** to select part of a page, upload an image or paste a screenshot. You can also right-click an image to start extraction.
4. English recognition works locally. To sync results to the Django server, enter its URL in extension settings.
