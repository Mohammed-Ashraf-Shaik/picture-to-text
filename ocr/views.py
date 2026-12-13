import atexit
import base64
import binascii
import json
from pathlib import Path
from typing import Any

from django.conf import settings
from django.contrib.postgres.search import SearchQuery, SearchVector
from django.core.files.base import ContentFile
from django.db import connection
from django.db.models import Q
from django.http import HttpRequest, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from ocr_engine import (
    OcrWorker,
    is_windows_ocr_available,
    preprocess_image_bytes,
    process_image_bytes,
)

from .models import OcrDocument

WORKER = OcrWorker()
atexit.register(WORKER.close)

DEFAULT_LANGUAGES = [
    {"tag": "eng", "name": "English"},
    {"tag": "spa", "name": "Spanish"},
    {"tag": "fra", "name": "French"},
    {"tag": "deu", "name": "German"},
    {"tag": "ita", "name": "Italian"},
    {"tag": "por", "name": "Portuguese"},
    {"tag": "hin", "name": "Hindi"},
    {"tag": "ara", "name": "Arabic"},
    {"tag": "jpn", "name": "Japanese"},
    {"tag": "kor", "name": "Korean"},
    {"tag": "chi_sim", "name": "Chinese (Simplified)"},
]


def _parse_data_url(value: str) -> bytes:
    if "," in value and value.lstrip().startswith("data:"):
        _, b64_part = value.split(",", 1)
    else:
        b64_part = value
    try:
        return base64.b64decode(b64_part, validate=False)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid base64 image payload") from exc


def _safe_filename(name: str, default: str = "upload.png") -> str:
    cleaned = Path(str(name or default)).name.strip()
    return cleaned or default


def _save_ocr_document(
    *,
    filename: str,
    raw_bytes: bytes | None,
    preview_png_bytes: bytes | None,
    preview_data_url: str,
    meta: dict[str, Any],
    raw_text: str,
    lines: list[dict[str, Any]],
    doc: OcrDocument | None = None,
) -> tuple[OcrDocument | None, str | None]:
    try:
        target = doc or OcrDocument()
        target.filename = filename
        target.image_format = str(meta.get("format") or "PNG")
        target.width = int(meta.get("width") or 0)
        target.height = int(meta.get("height") or 0)
        target.page = int(meta.get("page") or 0)
        target.page_count = int(meta.get("page_count") or 1)
        target.mode = str(meta.get("mode") or "auto")
        target.rotate = int(meta.get("rotate") or 0)
        target.language = str(meta.get("language") or "auto")
        target.text_angle = float(meta.get("text_angle") or 0.0)
        target.duration_ms = float(meta.get("duration_ms") or 0.0)
        target.raw_text = raw_text
        target.edited_text = raw_text
        target.lines_json = lines

        # Store preview_data_url when running on ephemeral serverless (Vercel) or when no local media URL is kept
        if settings.IS_VERCEL or preview_data_url:
            target.preview_data_url = preview_data_url

        if not settings.IS_VERCEL:
            if raw_bytes is not None and doc is None:
                target.image_file.save(filename, ContentFile(raw_bytes), save=False)
            if preview_png_bytes is not None:
                if target.preview_image:
                    target.preview_image.delete(save=False)
                stem = Path(filename).stem or "preview"
                target.preview_image.save(f"{stem}.png", ContentFile(preview_png_bytes), save=False)

        target.save()
        return target, None
    except Exception as exc:
        return None, str(exc)


@require_GET
def index(request: HttpRequest):
    return render(request, "index.html")


@require_GET
def health(request: HttpRequest) -> JsonResponse:
    worker_info: dict[str, Any] = {}
    worker_error = None
    backend = "windows-ocr" if is_windows_ocr_available() else "tesseract.js"

    if is_windows_ocr_available():
        try:
            worker_info = WORKER.ensure_started()
        except Exception as exc:
            worker_error = str(exc)
    else:
        worker_info = {"max_dimension": 2600, "languages": DEFAULT_LANGUAGES}

    db_connected = False
    db_error = None
    try:
        connection.ensure_connection()
        db_connected = True
    except Exception as exc:
        db_error = str(exc)

    return JsonResponse(
        {
            "ok": worker_error is None,
            "ocr_backend": backend,
            "worker_ready": worker_error is None,
            "worker_error": worker_error,
            "db_connected": db_connected,
            "db_engine": connection.vendor,
            "db_error": db_error,
            "max_dimension": worker_info.get("max_dimension", 2600),
            "languages": worker_info.get("languages", DEFAULT_LANGUAGES),
        },
        status=200 if worker_error is None else 500,
    )


def _extract_request_image(request: HttpRequest) -> tuple[bytes, str, str, int, str, int]:
    content_type = request.content_type or ""
    if "multipart/form-data" in content_type.lower():
        uploaded = request.FILES.get("file")
        if not uploaded:
            raise ValueError("Missing file upload")
        return (
            uploaded.read(),
            _safe_filename(uploaded.name),
            str(request.POST.get("mode") or "auto"),
            int(request.POST.get("rotate") or 0),
            str(request.POST.get("language") or "auto"),
            int(request.POST.get("page") or 0),
        )

    payload = json.loads(request.body.decode("utf-8"))
    image_b64 = payload.get("image_base64") or ""
    if not image_b64:
        raise ValueError("Missing image_base64 payload")
    return (
        _parse_data_url(image_b64),
        _safe_filename(payload.get("filename") or "image.png"),
        str(payload.get("mode") or "auto"),
        int(payload.get("rotate") or 0),
        str(payload.get("language") or "auto"),
        int(payload.get("page") or 0),
    )


@csrf_exempt
@require_POST
def ocr_extract(request: HttpRequest) -> JsonResponse:
    try:
        raw_bytes, filename, mode, rotate, language, page = _extract_request_image(request)
    except Exception as exc:
        return JsonResponse({"ok": False, "error": f"Invalid upload: {exc}"}, status=400)

    # Linux / Vercel path: preprocess any image format into PNG and return for client Tesseract.js OCR
    if not is_windows_ocr_available():
        try:
            prep = preprocess_image_bytes(
                raw_bytes=raw_bytes,
                filename=filename,
                mode=mode,
                rotate=rotate,
                page=page,
                max_dimension=2600,
                include_data_url=True,
                include_ocr_data_url=True,
            )
        except Exception as exc:
            return JsonResponse({"ok": False, "error": f"Could not decode picture: {exc}"}, status=400)

        return JsonResponse(
            {
                "ok": True,
                "needs_client_ocr": True,
                "filename": filename,
                "format": prep["format"],
                "width": prep["width"],
                "height": prep["height"],
                "page": prep["page"],
                "page_count": prep["page_count"],
                "mode": prep["mode"],
                "rotate": prep["rotate"],
                "language": language,
                "scale_x": prep["scale_x"],
                "scale_y": prep["scale_y"],
                "preview_data_url": prep["preview_data_url"],
                "ocr_data_url": prep["ocr_data_url"],
            }
        )

    # Windows native OCR path
    try:
        res = process_image_bytes(
            WORKER,
            raw_bytes=raw_bytes,
            filename=filename,
            mode=mode,
            rotate=rotate,
            language=language,
            page=page,
            include_data_url=True,
        )
    except Exception as exc:
        return JsonResponse({"ok": False, "error": f"Could not extract text: {exc}"}, status=400)

    doc, db_err = _save_ocr_document(
        filename=filename,
        raw_bytes=raw_bytes,
        preview_png_bytes=res["preview_png_bytes"],
        preview_data_url=res["preview_data_url"],
        meta=res,
        raw_text=res["text"],
        lines=res["lines"],
    )

    if doc is not None:
        data = doc.to_detail_dict()
        data["saved"] = True
        return JsonResponse(data, status=201)

    return JsonResponse(
        {
            "ok": True,
            "saved": False,
            "db_warning": db_err,
            "filename": filename,
            "format": res["format"],
            "width": res["width"],
            "height": res["height"],
            "page": res["page"],
            "page_count": res["page_count"],
            "mode": res["mode"],
            "rotate": res["rotate"],
            "language": res["language"],
            "text_angle": res["text_angle"],
            "text": res["text"],
            "edited_text": res["text"],
            "lines": res["lines"],
            "duration_ms": res["duration_ms"],
            "preview_data_url": res["preview_data_url"],
        }
    )


@csrf_exempt
@require_POST
def ocr_save(request: HttpRequest) -> JsonResponse:
    """Persist client-side OCR results (used on Linux/Vercel) into PostgreSQL."""
    try:
        payload = json.loads(request.body.decode("utf-8"))
    except Exception:
        return JsonResponse({"ok": False, "error": "Invalid JSON body"}, status=400)

    doc_id = payload.get("doc_id")
    existing_doc = None
    if doc_id:
        existing_doc = OcrDocument.objects.filter(id=doc_id).first()

    filename = _safe_filename(payload.get("filename") or "image.png")
    preview_data_url = str(payload.get("preview_data_url") or "")
    raw_text = str(payload.get("text") or "")
    lines = payload.get("lines") or []

    doc, db_err = _save_ocr_document(
        filename=filename,
        raw_bytes=None,
        preview_png_bytes=None,
        preview_data_url=preview_data_url,
        meta=payload,
        raw_text=raw_text,
        lines=lines,
        doc=existing_doc,
    )

    if doc is not None:
        data = doc.to_detail_dict()
        data["saved"] = True
        return JsonResponse(data, status=201)

    return JsonResponse({"ok": True, "saved": False, "db_warning": db_err})


@require_GET
def history_list(request: HttpRequest) -> JsonResponse:
    query = (request.GET.get("q") or "").strip()
    try:
        qs = OcrDocument.objects.all()
        if query:
            text_filter = Q(filename__icontains=query) | Q(edited_text__icontains=query)
            if connection.vendor == "postgresql":
                qs = qs.annotate(
                    search=SearchVector("filename", "edited_text")
                ).filter(Q(search=SearchQuery(query)) | text_filter)
            else:
                qs = qs.filter(text_filter)

        items = [doc.to_summary_dict() for doc in qs[:100]]
        return JsonResponse({"ok": True, "items": items, "count": len(items), "db_connected": True})
    except Exception as exc:
        return JsonResponse({"ok": True, "items": [], "count": 0, "db_connected": False, "db_error": str(exc)})


@csrf_exempt
@require_http_methods(["GET", "PATCH", "DELETE"])
def history_detail(request: HttpRequest, doc_id) -> JsonResponse:
    doc = get_object_or_404(OcrDocument, id=doc_id)

    if request.method == "GET":
        return JsonResponse(doc.to_detail_dict())

    if request.method == "PATCH":
        try:
            payload = json.loads(request.body.decode("utf-8"))
        except Exception:
            return JsonResponse({"ok": False, "error": "Invalid JSON body"}, status=400)
        if "edited_text" in payload:
            doc.edited_text = str(payload["edited_text"] or "")
            doc.save(update_fields=["edited_text", "updated_at"])
        return JsonResponse(doc.to_detail_dict())

    if doc.image_file:
        doc.image_file.delete(save=False)
    if doc.preview_image:
        doc.preview_image.delete(save=False)
    doc.delete()
    return JsonResponse({"ok": True, "deleted": str(doc_id)})


@csrf_exempt
@require_POST
def history_rescan(request: HttpRequest, doc_id) -> JsonResponse:
    doc = get_object_or_404(OcrDocument, id=doc_id)

    try:
        payload = json.loads(request.body.decode("utf-8")) if request.body else {}
    except Exception:
        return JsonResponse({"ok": False, "error": "Invalid JSON body"}, status=400)

    mode = str(payload.get("mode") or doc.mode)
    rotate = int(payload["rotate"]) if "rotate" in payload else doc.rotate
    language = str(payload.get("language") or doc.language)
    page = int(payload["page"]) if "page" in payload else doc.page

    raw_bytes: bytes | None = None
    if doc.image_file:
        try:
            with doc.image_file.open("rb") as f:
                raw_bytes = f.read()
        except OSError:
            raw_bytes = None
    if raw_bytes is None and doc.preview_data_url:
        raw_bytes = _parse_data_url(doc.preview_data_url)

    if raw_bytes is None:
        return JsonResponse({"ok": False, "error": "Original image file is missing"}, status=400)

    if not is_windows_ocr_available():
        prep = preprocess_image_bytes(
            raw_bytes=raw_bytes,
            filename=doc.filename,
            mode=mode,
            rotate=rotate,
            page=page,
            max_dimension=2600,
            include_data_url=True,
            include_ocr_data_url=True,
        )
        return JsonResponse(
            {
                "ok": True,
                "id": str(doc.id),
                "needs_client_ocr": True,
                "filename": doc.filename,
                "format": prep["format"],
                "width": prep["width"],
                "height": prep["height"],
                "page": prep["page"],
                "page_count": prep["page_count"],
                "mode": prep["mode"],
                "rotate": prep["rotate"],
                "language": language,
                "scale_x": prep["scale_x"],
                "scale_y": prep["scale_y"],
                "preview_data_url": prep["preview_data_url"],
                "ocr_data_url": prep["ocr_data_url"],
            }
        )

    try:
        res = process_image_bytes(
            WORKER,
            raw_bytes=raw_bytes,
            filename=doc.filename,
            mode=mode,
            rotate=rotate,
            language=language,
            page=page,
            include_data_url=True,
        )
    except Exception as exc:
        return JsonResponse({"ok": False, "error": f"Could not re-scan image: {exc}"}, status=400)

    updated, db_err = _save_ocr_document(
        filename=doc.filename,
        raw_bytes=None,
        preview_png_bytes=res["preview_png_bytes"],
        preview_data_url=res["preview_data_url"],
        meta=res,
        raw_text=res["text"],
        lines=res["lines"],
        doc=doc,
    )
    if updated is None:
        return JsonResponse({"ok": False, "error": f"Could not save to database: {db_err}"}, status=500)
    return JsonResponse(updated.to_detail_dict())
