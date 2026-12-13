# PicText — Picture to Copy-Ready Text (Django + PostgreSQL)

A Django + PostgreSQL web application for extracting, editing, searching, and copying text from any picture format (`JPG`, `PNG`, `WEBP`, `AVIF`, `BMP`, `TIFF`, `GIF`, `SVG`, `ICO`, and more).

## Features
- **Any Image Input**: Drag & drop, browse files, or paste screenshots directly with `Ctrl + V`.
- **PostgreSQL Persistence & Search**: Every scanned picture, PNG preview, bounding-box JSON (`JSONB`), and edited text is stored in PostgreSQL and searchable from the **History** drawer or Django Admin (`/admin/`).
- **Interactive Text Boxes**: Hover or click highlighted text boxes directly on the image to copy individual lines.
- **Copy-Ready Text Studio**: One-click **Copy All Text** (`Ctrl + Shift + C`), **Line Cards** view, text cleanup tools (*Join Paragraph*, *Clean Spaces*, *Remove Blank Lines*), search/filter, and `.txt` export.
- **Image Preprocessing & Rotation**: Rotate (`90°`/`180°`/`270°`) and switch between `Auto`, `Standard`, `Enhance Contrast`, `Dark / Invert`, and `Scan (B&W)` modes (re-scans directly from the stored image).

## Setup (Windows + PostgreSQL)

1. **Create virtual environment and install dependencies** (if not already set up):
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\pip install -r requirements.txt
   ```

2. **Create the PostgreSQL database** (e.g. `pictext`):
   ```sql
   CREATE DATABASE pictext;
   ```

3. **Configure `.env`** (copy `.env.example` to `.env` and fill in your PostgreSQL password):
   ```powershell
   Copy-Item .env.example .env
   ```

4. **Run Django migrations & start server**:
   ```powershell
   .\.venv\Scripts\python.exe manage.py migrate
   .\.venv\Scripts\python.exe manage.py runserver 127.0.0.1:8000
   ```
   Or double-click `start.bat` and open `http://127.0.0.1:8000`.
