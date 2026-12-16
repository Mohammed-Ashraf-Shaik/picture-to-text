import atexit
import base64
import binascii
import json
import logging
import math
import uuid
from pathlib import Path

from django.conf import settings
from django.contrib.postgres.search import SearchQuery, SearchVector
from django.core.exceptions import RequestDataTooBig
from django.core.files.base import ContentFile
from django.db import DatabaseError, connection
from django.db.models import Q
from django.http import HttpRequest, JsonResponse
from django.shortcuts import render
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_http_methods, require_POST
from PIL import Image

from ocr_engine import (
    OcrWorker,
    is_windows_ocr_available,
    preprocess_image_bytes,
    process_image_bytes,
)

from .models import OcrDocument

logger = logging.getLogger(__name__)
WORKER = OcrWorker()
atexit.register(WORKER.close)
LIBRARY_COOKIE = "pictext_library"
UPLOAD_MB = 4 if settings.IS_VERCEL else 20
MODES = {"auto", "standard", "enhance", "invert", "binarize"}
DEFAULT_LANGUAGES = [
    {"tag": tag, "name": name}
    for tag, name in [
        ("eng", "English"),
        ("ara", "Arabic"),
        ("ben", "Bengali"),
        ("chi_sim", "Chinese (Simplified)"),
        ("fra", "French"),
        ("deu", "German"),
        ("guj", "Gujarati"),
        ("hin", "Hindi"),
        ("ita", "Italian"),
        ("jpn", "Japanese"),
        ("kan", "Kannada"),
        ("kor", "Korean"),
        ("mal", "Malayalam"),
        ("mar", "Marathi"),
        ("por", "Portuguese"),
        ("spa", "Spanish"),
        ("tam", "Tamil"),
        ("tel", "Telugu"),
        ("urd", "Urdu"),
    ]
]


def _error(message, status=400):
    return JsonResponse({"ok": False, "error": message}, status=status)


def _library(request):
    value = request.get_signed_cookie(LIBRARY_COOKIE, default=None)
    try:
        return uuid.UUID(value) if value else None
    except ValueError:
        return None


def _remember_library(request, response, library_id):
    if not _library(request):
        response.set_signed_cookie(
            LIBRARY_COOKIE,
            str(library_id),
            max_age=365 * 24 * 3600,
            httponly=True,
            secure=request.is_secure(),
            samesite="Lax",
        )
    return response


def _documents(request):
    library = _library(request)
    # Older records have no owner. They are still accessible in Django admin.
    if not library:
        return OcrDocument.objects.none()
    return OcrDocument.objects.filter(library_id=library)


def _parse_data_url(value):
    if not isinstance(value, str) or not value:
        raise ValueError("Choose a picture first.")
    if value.startswith("data:"):
        value = value.partition(",")[2]
    try:
        data = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid image data.") from exc
    if not data:
        raise ValueError("This picture is empty.")
    return data


def _safe_filename(name):
    return (Path(str(name or "").replace("\\", "/")).name.strip() or "image.png")[:255]


def _json(request):
    try:
        payload = json.loads(request.body or b"{}")
    except (ValueError, RequestDataTooBig) as exc:
        raise ValueError("Could not read the request. Check the data and file size.") from exc
    if not isinstance(payload, dict):
        raise TypeError("Expected a JSON object.")
    return payload


def _integer(value, label, minimum=0, maximum=2_147_483_647):
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        number = None
    if number is None or not minimum <= number <= maximum:
        raise ValueError(f"Invalid {label}.")
    return number


def _options(payload, doc=None):
    mode = payload.get("mode", doc.mode if doc else "auto")
    language = payload.get("language", doc.language if doc else "auto")
    rotate = _integer(payload.get("rotate", doc.rotate if doc else 0), "rotation", -360, 360)
    page = _integer(payload.get("page", doc.page if doc else 0), "page")
    if not isinstance(mode, str) or mode not in MODES:
        raise ValueError("Unknown scan mode.")
    if not isinstance(language, str) or not 0 < len(language) <= 32:
        raise ValueError("Invalid language.")
    if rotate % 90:
        raise ValueError("Use a rotation of 0, 90, 180 or 270 degrees.")
    return {"mode": mode, "rotate": rotate % 360, "language": language, "page": page}


def _save_result(request, result, doc=None, *, raw=None, frames=None):
    target = doc or OcrDocument(library_id=_library(request) or uuid.uuid4())
    target.filename = result["filename"]
    target.image_format = result["format"]
    for field in (
        "width",
        "height",
        "page",
        "page_count",
        "mode",
        "rotate",
        "language",
        "text_angle",
        "duration_ms",
        "preview_data_url",
    ):
        setattr(target, field, result[field])
    target.raw_text = target.edited_text = result["text"]
    target.lines_json = result["lines"]
    if frames and result["page_count"] > 1 and doc is None:
        target.original_frames = frames

    new_files = []
    old_preview = target.preview_image.name
    try:
        if not settings.IS_VERCEL:
            if raw is not None and doc is None:
                target.image_file.save(target.filename, ContentFile(raw), save=False)
                new_files.append(target.image_file)
            if result.get("preview_png_bytes"):
                preview = ContentFile(result["preview_png_bytes"])
                target.preview_image.save(f"{target.pk}.png", preview, save=False)
                new_files.append(target.preview_image)
        # A rescan must never recreate a scan that was deleted in another tab.
        target.save(force_update=doc is not None)
    except (DatabaseError, OSError, ValueError):
        logger.exception("Could not save scan")
        for field in new_files:
            field.delete(save=False)
        return _unsaved(result)

    if old_preview and old_preview != target.preview_image.name:
        target.preview_image.storage.delete(old_preview)
    if request.GET.get("compact") == "1":
        data = {"ok": True, "id": str(target.pk)}
    else:
        data = target.to_detail_dict()
    data["saved"] = True
    response = JsonResponse(data, status=201 if doc is None else 200)
    return _remember_library(request, response, target.library_id)


def _unsaved(result):
    data = {k: v for k, v in result.items() if k != "preview_png_bytes"}
    data.update(ok=True, saved=False, edited_text=result["text"])
    return JsonResponse(data)


@never_cache
@require_GET
def index(request: HttpRequest):
    response = render(request, "index.html", {"upload_mb": UPLOAD_MB})
    return _remember_library(request, response, _library(request) or uuid.uuid4())


@require_GET
def health(request: HttpRequest) -> JsonResponse:
    native = is_windows_ocr_available()
    worker_info = {}
    if native:
        try:
            worker_info = WORKER.ensure_started()
        except (OSError, RuntimeError, ValueError):
            logger.exception("Windows OCR is unavailable")
            native = False
    try:
        connection.ensure_connection()
        db_connected = True
    except DatabaseError:
        db_connected = False
    return JsonResponse(
        {
            "ok": True,
            "ocr_backend": "windows-ocr" if native else "tesseract.js",
            "worker_ready": True,
            "db_connected": db_connected,
            "db_engine": connection.vendor,
            "max_dimension": worker_info.get("max_dimension", 2600),
            "languages": worker_info.get("languages") or DEFAULT_LANGUAGES,
        }
    )


def _scan(request, raw, filename, payload, doc=None, *, from_preview=False):
    options = _options(payload, doc)
    rotation = options["rotate"]
    if from_preview:
        # Previews already include the previous rotation and contain one frame.
        if options["page"] != doc.page:
            return _error("This older scan only has one preview. Upload the original to change pages.")
        options["rotate"] = (rotation - doc.rotate) % 360
        options["page"] = 0

    save = str(payload.get("save", "true")).lower() not in ("false", "0")
    result = None
    if is_windows_ocr_available():
        try:
            result = process_image_bytes(WORKER, raw_bytes=raw, filename=filename, **options)
        except (RuntimeError, FileNotFoundError):
            logger.warning("Windows OCR failed. Using browser OCR.", exc_info=True)
    if result is None:
        language = options.pop("language")
        prep = preprocess_image_bytes(
            raw_bytes=raw,
            filename=filename,
            **options,
            include_ocr_data_url=True,
        )
        result = {k: v for k, v in prep.items() if k not in ("ocr_img", "preview_png_bytes")}
        result.update(ok=True, needs_client_ocr=True, language=language, save=save)
        if doc:
            result["id"] = str(doc.pk)
    if from_preview:
        result.update(rotate=rotation, format=doc.image_format, page=doc.page, page_count=doc.page_count)
    if result.get("needs_client_ocr"):
        return JsonResponse(result)
    if not save:
        return _unsaved(result)
    frames = raw if settings.IS_VERCEL and doc is None and result["page_count"] > 1 else None
    return _save_result(request, result, doc, raw=raw, frames=frames)


def _check_size(size):
    if not size or size > UPLOAD_MB * 1024 * 1024:
        raise ValueError(f"Choose a nonempty picture up to {UPLOAD_MB} MB.")


@csrf_exempt
@require_POST
def ocr_extract(request):
    try:
        if request.content_type == "multipart/form-data":
            upload = request.FILES.get("file")
            if not upload:
                return _error("Choose a picture first.")
            _check_size(upload.size)
            raw, filename, payload = upload.read(), upload.name, request.POST
        else:
            payload = _json(request)
            raw = _parse_data_url(payload.get("image_base64"))
            _check_size(len(raw))
            filename = payload.get("filename")
        return _scan(request, raw, _safe_filename(filename), payload)
    except (OSError, Image.DecompressionBombError, SyntaxError, EOFError):
        return _error("Cannot read this picture. Try a JPG, PNG or another supported image.")
    except (ValueError, TypeError) as exc:
        return _error(str(exc))


@csrf_exempt
@require_POST
def ocr_save(request):
    """Save browser OCR. Multi-page uploads include their source file once."""
    try:
        frames = None
        if request.content_type == "multipart/form-data":
            payload = json.loads(request.POST.get("result", "{}"))
            source = request.FILES.get("source")
            if source:
                _check_size(source.size)
                frames = source.read()
        else:
            payload = _json(request)
        if not isinstance(payload, dict):
            return _error("Expected a scan result.")
        doc = None
        if payload.get("doc_id"):
            doc = (
                _documents(request)
                .defer("original_frames")
                .filter(pk=uuid.UUID(str(payload["doc_id"])))
                .first()
            )
            if not doc:
                return _error("This scan is no longer available.", 404)

        preview = payload.get("preview_data_url")
        if not isinstance(preview, str) or not preview.startswith(
            ("data:image/png;base64,", "data:image/jpeg;base64,")
        ):
            return _error("A PNG or JPEG preview is required.")
        if not _parse_data_url(preview).startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")):
            return _error("Could not read the preview.")
        lines = payload.get("lines", [])
        if not isinstance(lines, list) or any(
            not isinstance(line, dict) or not isinstance(line.get("text"), str) for line in lines
        ):
            return _error("Invalid text lines.")
        result = _options(payload, doc)
        result.update(
            filename=_safe_filename(payload.get("filename")),
            format=str(payload.get("format") or "PNG")[:32],
            width=_integer(payload.get("width"), "width", 1),
            height=_integer(payload.get("height"), "height", 1),
            page_count=_integer(payload.get("page_count", 1), "page count", 1),
            text_angle=float(payload.get("text_angle") or 0),
            duration_ms=float(payload.get("duration_ms") or 0),
            text=str(payload.get("text") or ""),
            lines=lines,
            preview_data_url=preview,
        )
        if not math.isfinite(result["text_angle"]) or not math.isfinite(result["duration_ms"]):
            return _error("Invalid scan measurements.")
        if result["page"] >= result["page_count"]:
            return _error("Invalid page number.")
        return _save_result(request, result, doc, frames=frames)
    except (ValueError, TypeError, OverflowError, RequestDataTooBig):
        return _error("Invalid scan data.")
    except DatabaseError:
        return _error("History is unavailable.", 503)


@never_cache
@require_GET
def history_list(request):
    query = (request.GET.get("q") or "").strip()
    try:
        qs = _documents(request).defer("original_frames", "raw_text")
        if query:
            text_filter = Q(filename__icontains=query) | Q(edited_text__icontains=query)
            if connection.vendor == "postgresql":
                qs = qs.annotate(search=SearchVector("filename", "edited_text"))
                text_filter |= Q(search=SearchQuery(query))
            qs = qs.filter(text_filter)

        if request.GET.get("compact") == "1":
            # Avoid fetching up to 100 full-resolution previews and word boxes.
            items = list(qs.values("id", "filename", "created_at", "edited_text")[:100])
            for item in items:
                item["edited_text"] = item["edited_text"][:160]
        else:
            items = [doc.to_summary_dict() for doc in qs[:100]]
        return JsonResponse({"ok": True, "items": items, "count": len(items), "db_connected": True})
    except DatabaseError:
        return _error("History is unavailable. Try again later.", 503)


@never_cache
@csrf_exempt
@require_http_methods(["GET", "PATCH", "DELETE"])
def history_detail(request, doc_id):
    try:
        compact_edit = request.method == "PATCH" and request.GET.get("compact") == "1"
        scans = _documents(request).defer("original_frames")
        if compact_edit:
            scans = scans.only("id")
        doc = scans.filter(pk=doc_id).first()
        if not doc:
            return _error("This scan is no longer available.", 404)
        if request.method == "GET":
            return JsonResponse(doc.to_detail_dict())
        if request.method == "PATCH":
            payload = _json(request)
            if not isinstance(payload.get("edited_text"), str):
                return _error("Edited text is required.")
            doc.edited_text = payload["edited_text"]
            doc.save(update_fields=["edited_text", "updated_at"])
            if compact_edit:
                return JsonResponse({"ok": True, "saved": True})
            return JsonResponse(doc.to_detail_dict())

        doc.delete()
        for field in (doc.image_file, doc.preview_image):
            if field:
                field.delete(save=False)
        return JsonResponse({"ok": True, "deleted": str(doc_id)})
    except (ValueError, TypeError) as exc:
        return _error(str(exc))
    except DatabaseError:
        return _error("History is unavailable. Try again later.", 503)


@csrf_exempt
@require_POST
def history_rescan(request, doc_id):
    try:
        doc = _documents(request).filter(pk=doc_id).first()
        if not doc:
            return _error("This scan is no longer available.", 404)
        raw = doc.original_frames
        if not raw and doc.image_file:
            try:
                with doc.image_file.open("rb") as source:
                    raw = source.read()
            except OSError:
                pass
        from_preview = not raw
        if from_preview:
            raw = _parse_data_url(doc.preview_data_url)
        return _scan(request, raw, doc.filename, _json(request), doc, from_preview=from_preview)
    except (OSError, Image.DecompressionBombError, SyntaxError, EOFError):
        return _error("Could not read this saved picture. Upload the original again.")
    except (ValueError, TypeError) as exc:
        return _error(str(exc))
    except DatabaseError:
        return _error("History is unavailable. Try again later.", 503)
