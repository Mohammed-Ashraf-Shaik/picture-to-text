import base64
import io
import json
import os
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageFilter, ImageOps
from pillow_heif import register_heif_opener

register_heif_opener()

# Ensure AVIF plugin is registered if available
try:
    import pillow_avif  # noqa: F401
except ImportError:
    pass


WORKER_SCRIPT = Path(__file__).with_name("ocr_worker.ps1")


def is_windows_ocr_available() -> bool:
    """Return True when running on Windows with the PowerShell WinRT OCR worker."""
    return os.name == "nt" and WORKER_SCRIPT.is_file()


class OcrWorker:
    """Thread-safe persistent PowerShell Windows.Media.Ocr worker."""

    def __init__(self, script_path: Path = WORKER_SCRIPT) -> None:
        self.script_path = script_path
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None
        self.max_dimension: int = 2600
        self.languages: list[dict[str, str]] = []

    def _start_locked(self) -> None:
        self._stop_locked()
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        self._proc = subprocess.Popen(
            [
                "powershell",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(self.script_path),
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=creationflags,
        )
        ready_line = self._proc.stdout.readline() if self._proc.stdout else ""
        if not ready_line:
            err = self._proc.stderr.read() if self._proc.stderr else "Unknown error"
            self._stop_locked()
            raise RuntimeError(f"OCR worker failed to start: {err.strip()}")
        info = json.loads(ready_line)
        self.max_dimension = int(info.get("max_dimension") or 2600)
        self.languages = info.get("languages") or []

    def _stop_locked(self) -> None:
        if self._proc is not None:
            try:
                if self._proc.stdin:
                    self._proc.stdin.close()
            except OSError:
                pass
            try:
                self._proc.terminate()
                self._proc.wait(timeout=2)
            except Exception:
                try:
                    self._proc.kill()
                except Exception:
                    pass
            self._proc = None

    def ensure_started(self) -> dict[str, Any]:
        with self._lock:
            if self._proc is None or self._proc.poll() is not None:
                self._start_locked()
            return {
                "max_dimension": self.max_dimension,
                "languages": self.languages,
            }

    def recognize_file(self, image_path: str, language: str = "auto") -> dict[str, Any]:
        with self._lock:
            for attempt in range(2):
                if self._proc is None or self._proc.poll() is not None:
                    self._start_locked()
                assert self._proc is not None
                assert self._proc.stdin is not None
                assert self._proc.stdout is not None
                payload = json.dumps(
                    {"cmd": "ocr", "path": image_path, "language": language},
                    ensure_ascii=False,
                )
                try:
                    self._proc.stdin.write(payload + "\n")
                    self._proc.stdin.flush()
                    resp_line = self._proc.stdout.readline()
                    if not resp_line:
                        raise RuntimeError("OCR worker closed stdout unexpectedly")
                    return json.loads(resp_line)
                except Exception:
                    self._stop_locked()
                    if attempt == 1:
                        raise
            raise RuntimeError("OCR worker failed after retry")

    def close(self) -> None:
        with self._lock:
            self._stop_locked()


def _flatten_alpha(img: Image.Image) -> Image.Image:
    """Flatten images with alpha onto a contrasting solid background."""
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        arr = np.array(rgba)
        alpha = arr[:, :, 3]
        opaque_mask = alpha > 32
        bg_color = (255, 255, 255)
        if np.any(opaque_mask):
            rgb_opaque = arr[:, :, :3][opaque_mask]
            mean_lum = float(np.mean(rgb_opaque))
            if mean_lum > 185:
                # Light/white text on transparent background -> use dark backdrop
                bg_color = (18, 22, 30)
        bg = Image.new("RGB", rgba.size, bg_color)
        bg.paste(rgba, mask=rgba.split()[3])
        return bg
    if img.mode != "RGB":
        return img.convert("RGB")
    return img


def _prepare_ocr_image(
    rgb_img: Image.Image,
    mode: str,
    max_dimension: int,
) -> tuple[Image.Image, float, float]:
    """
    Preprocess an RGB image for OCR and return (processed_image, scale_x, scale_y)
    where display_coord = ocr_coord / scale.
    """
    w, h = rgb_img.size
    safe_max = max(512, min(max_dimension, 4000))
    max_side = max(w, h)

    scale = 1.0
    if mode in ("auto", "enhance", "invert", "binarize"):
        if max_side < 1400:
            scale = min(2.0, safe_max / max_side)
        elif max_side > safe_max:
            scale = safe_max / max_side
    else:
        if max_side > safe_max:
            scale = safe_max / max_side
        elif max_side < 200:
            scale = min(2.0, safe_max / max_side)

    if abs(scale - 1.0) > 1e-3:
        new_w = max(1, int(round(w * scale)))
        new_h = max(1, int(round(h * scale)))
        work = rgb_img.resize((new_w, new_h), Image.Resampling.LANCZOS)
        scale_x = new_w / w
        scale_y = new_h / h
    else:
        work = rgb_img
        scale_x = 1.0
        scale_y = 1.0

    if mode == "auto":
        if scale > 1.05:
            work = work.filter(ImageFilter.UnsharpMask(radius=1.0, percent=110, threshold=2))
        return work, scale_x, scale_y

    if mode == "standard":
        return work, scale_x, scale_y

    np_rgb = np.array(work)

    if mode == "invert":
        inv = 255 - np_rgb
        return Image.fromarray(inv), scale_x, scale_y

    if mode == "enhance":
        gray = cv2.cvtColor(np_rgb, cv2.COLOR_RGB2GRAY)
        clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8))
        enhanced = clahe.apply(gray)
        blurred = cv2.GaussianBlur(enhanced, (0, 0), sigmaX=1.0)
        sharpened = cv2.addWeighted(enhanced, 1.4, blurred, -0.4, 0)
        return Image.fromarray(sharpened).convert("RGB"), scale_x, scale_y

    if mode == "binarize":
        gray = cv2.cvtColor(np_rgb, cv2.COLOR_RGB2GRAY)
        gray = cv2.GaussianBlur(gray, (3, 3), 0)
        block_size = max(15, (min(gray.shape[:2]) // 32) | 1)
        thresh = cv2.adaptiveThreshold(
            gray,
            255,
            cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
            cv2.THRESH_BINARY,
            block_size,
            10,
        )
        return Image.fromarray(thresh).convert("RGB"), scale_x, scale_y

    return work, scale_x, scale_y


def _scale_boxes(
    lines: list[dict[str, Any]],
    scale_x: float,
    scale_y: float,
) -> list[dict[str, Any]]:
    scaled: list[dict[str, Any]] = []
    for line in lines:
        bbox = line.get("bbox") or {}
        words = []
        for w in line.get("words") or []:
            words.append(
                {
                    "text": w.get("text", ""),
                    "x": round(float(w.get("x", 0)) / scale_x, 2),
                    "y": round(float(w.get("y", 0)) / scale_y, 2),
                    "w": round(float(w.get("w", 0)) / scale_x, 2),
                    "h": round(float(w.get("h", 0)) / scale_y, 2),
                }
            )
        scaled.append(
            {
                "text": line.get("text", ""),
                "bbox": {
                    "x": round(float(bbox.get("x", 0)) / scale_x, 2),
                    "y": round(float(bbox.get("y", 0)) / scale_y, 2),
                    "w": round(float(bbox.get("w", 0)) / scale_x, 2),
                    "h": round(float(bbox.get("h", 0)) / scale_y, 2),
                },
                "words": words,
            }
        )
    return scaled


def _browser_image(image: Image.Image, png: bytes | None = None) -> str:
    """Keep text graphics lossless and large camera photos small enough for JSON."""
    if png is None:
        buf = io.BytesIO()
        image.save(buf, format="PNG")
        png = buf.getvalue()
    if len(png) <= 1_400_000:
        return "data:image/png;base64," + base64.b64encode(png).decode("ascii")
    for quality in (92, 82, 70, 55, 40, 25, 12):
        buf = io.BytesIO()
        image.save(buf, format="JPEG", quality=quality)
        if buf.tell() <= 1_400_000:
            break
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def preprocess_image_bytes(
    raw_bytes: bytes,
    filename: str = "image.png",
    mode: str = "auto",
    rotate: int = 0,
    page: int = 0,
    max_dimension: int = 2600,
    include_data_url: bool = True,
    include_ocr_data_url: bool = False,
) -> dict[str, Any]:
    """Decode any supported image and return preview + preprocessed OCR image data."""
    with Image.open(io.BytesIO(raw_bytes)) as src:
        orig_format = (src.format or Path(filename).suffix.lstrip(".") or "IMAGE").upper()
        n_frames = getattr(src, "n_frames", 1)
        safe_page = max(0, min(int(page), max(0, n_frames - 1)))
        if n_frames > 1:
            src.seek(safe_page)

        if src.width * src.height > 50_000_000:
            raise ValueError("This image exceeds 50 megapixels. Resize it before scanning.")
        # Downsample before flattening transparent images or making full-size copies.
        src.thumbnail((max_dimension, max_dimension), Image.Resampling.LANCZOS)
        oriented = ImageOps.exif_transpose(src)
        rgb_img = _flatten_alpha(oriented)

    rot_norm = int(rotate) % 360
    if rot_norm == 90:
        rgb_img = rgb_img.transpose(Image.Transpose.ROTATE_270)
    elif rot_norm == 180:
        rgb_img = rgb_img.transpose(Image.Transpose.ROTATE_180)
    elif rot_norm == 270:
        rgb_img = rgb_img.transpose(Image.Transpose.ROTATE_90)

    disp_w, disp_h = rgb_img.size

    preview_buf = io.BytesIO()
    rgb_img.save(preview_buf, format="PNG", optimize=False)
    preview_png_bytes = preview_buf.getvalue()
    preview_data_url = (
        f"data:image/png;base64,{base64.b64encode(preview_png_bytes).decode('ascii')}"
        if include_data_url and not include_ocr_data_url
        else ""
    )

    if include_data_url and include_ocr_data_url:
        preview_data_url = _browser_image(rgb_img, preview_png_bytes)

    ocr_img, scale_x, scale_y = _prepare_ocr_image(
        rgb_img,
        mode=mode,
        max_dimension=max_dimension,
    )

    ocr_data_url = ""
    if include_ocr_data_url:
        ocr_data_url = (
            preview_data_url
            if ocr_img is rgb_img and preview_data_url
            else _browser_image(ocr_img)
        )

    return {
        "filename": filename,
        "format": orig_format,
        "width": disp_w,
        "height": disp_h,
        "page": safe_page,
        "page_count": n_frames,
        "mode": mode,
        "rotate": rot_norm,
        "scale_x": scale_x,
        "scale_y": scale_y,
        "ocr_img": ocr_img,
        "ocr_data_url": ocr_data_url,
        "preview_data_url": preview_data_url,
        "preview_png_bytes": preview_png_bytes,
    }


def process_image_bytes(
    worker: OcrWorker,
    raw_bytes: bytes,
    filename: str = "image.png",
    mode: str = "auto",
    rotate: int = 0,
    language: str = "auto",
    page: int = 0,
    include_data_url: bool = True,
) -> dict[str, Any]:
    """Decode any supported image, run Windows OCR, and return text + boxes + PNG preview."""
    t0 = time.perf_counter()
    worker_info = worker.ensure_started()
    prep = preprocess_image_bytes(
        raw_bytes=raw_bytes,
        filename=filename,
        mode=mode,
        rotate=rotate,
        page=page,
        max_dimension=int(worker_info.get("max_dimension") or 2600),
        include_data_url=include_data_url,
        include_ocr_data_url=False,
    )

    tmp_fd, tmp_path = tempfile.mkstemp(prefix="ocr_", suffix=".png")
    os.close(tmp_fd)
    try:
        prep["ocr_img"].save(tmp_path, format="PNG")
        res = worker.recognize_file(tmp_path, language=language)
    finally:
        try:
            os.remove(tmp_path)
        except OSError:
            pass

    if not res.get("ok"):
        raise RuntimeError(res.get("error") or "OCR failed")

    lines = _scale_boxes(res.get("lines") or [], prep["scale_x"], prep["scale_y"])
    text = "\n".join(line["text"] for line in lines if line.get("text"))
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)

    return {
        "ok": True,
        "filename": filename,
        "format": prep["format"],
        "width": prep["width"],
        "height": prep["height"],
        "page": prep["page"],
        "page_count": prep["page_count"],
        "mode": mode,
        "rotate": prep["rotate"],
        "language": res.get("language") or language,
        "text_angle": res.get("text_angle", 0.0),
        "text": text,
        "lines": lines,
        "duration_ms": elapsed_ms,
        "preview_data_url": prep["preview_data_url"],
        "preview_png_bytes": prep["preview_png_bytes"],
    }
