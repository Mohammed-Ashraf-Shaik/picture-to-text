# PicText — Picture to Copy-Ready Text

A fast, local web interface for extracting and copying text from any picture format (`JPG`, `PNG`, `WEBP`, `AVIF`, `BMP`, `TIFF`, `GIF`, `SVG`, `ICO`, and more).

## Features
- **Any Image Input**: Drag & drop, browse files, or paste screenshots directly with `Ctrl + V`.
- **Interactive Text Boxes**: Hover or click highlighted text boxes directly on the image to copy individual lines.
- **Copy-Ready Text Studio**: One-click **Copy All Text** (`Ctrl + Shift + C`), **Line Cards** view, text cleanup tools (*Join Paragraph*, *Clean Spaces*, *Remove Blank Lines*), search/filter, and `.txt` export.
- **Image Preprocessing & Rotation**: Rotate (`90°`/`180°`/`270°`) and switch between `Auto`, `Standard`, `Enhance Contrast`, `Dark / Invert`, and `Scan (B&W)` modes.
- **Multi-Image Queue**: Drop multiple pictures at once and switch between them or copy all extracted text combined.

## Requirements
- Windows 10/11 (uses built-in `Windows.Media.Ocr` engine)
- Python 3.10+ with `pillow`, `pillow-avif-plugin`, `opencv-python`, `numpy`

## Run
Double-click `start.bat` or run:

```powershell
python app.py
```

Then open `http://127.0.0.1:8765` in your browser.
