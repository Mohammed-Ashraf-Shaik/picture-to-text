import atexit
import base64
import binascii
import json
from pathlib import Path
from typing import Any

from django.contrib.postgres.search import SearchQuery, SearchVector
from django.core.files.base import ContentFile
from django.db import connection
from django.db.models import Q
from django.http import HttpRequest, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from ocr_engine import OcrWorker, process_image_bytes

from .models import OcrDocument

WORKER = OcrWorker()
atexit.register(WORKER.close)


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


@require_GET
def index(request: HttpRequest):
    return render(request, "index.html")


@require_GET
def health(request: HttpRequest) -> JsonResponse:
    worker_info: dict[str, Any] = {}
    worker_error = None
    try:
        worker_info = WORKER.ensure_started()
    except Exception as exc:
        worker_error = str(exc)

    db_connected = False
    db_error = None
    try:
        connection.ensure_connection()
        db_connected = True
    except Exception as exc:
        db_error = str(exc)

    ok = worker_error is None and db_connected
    status = 200 if worker_error is None else 500
    return JsonResponse(
        {
            "ok": ok,
            "worker_ready": worker_error is None,
            "worker_error": worker_error,
            "db_connected": db_connected,
            "db_engine": connection.vendor,
            "db_error": db_error,
            "max_dimension": worker_info.get("max_dimension", 2600),
            "languages": worker_info.get("languages", []),
        },
        status=status,
    )


@csrf_exempt
@require_POST
def ocr_extract(request: HttpRequest) -> JsonResponse:
    try:
        content_type = request.content_type or ""
        if "multipart/form-data" in content_type.lower():
            uploaded = request.FILES.get("file")
            if not uploaded:
                return JsonResponse({"ok": False, "error": "Missing file upload"}, status=400)
            raw_bytes = uploaded.read()
            filename = _safe_filename(uploaded.name)
            mode = str(request.POST.get("mode") or "auto")
            rotate = int(request.POST.get("rotate") or 0)
            language = str(request.POST.get("language") or "auto")
            page = int(request.POST.get("page") or 0)
        else:
            payload = json.loads(request.body.decode("utf-8"))
            image_b64 = payload.get("image_base64") or ""
            if not image_b64:
                return JsonResponse({"ok": False, "error": "Missing image_base64 payload"}, status=400)
            raw_bytes = _parse_data_url(image_b64)
            filename = _safe_filename(payload.get("filename") or "image.png")
            mode = str(payload.get("mode") or "auto")
            rotate = int(payload.get("rotate") or 0)
            language = str(payload.get("language") or "auto")
            page = int(payload.get("page") or 0)

        res = process_image_bytes(
            WORKER,
            raw_bytes=raw_bytes,
            filename=filename,
            mode=mode,
            rotate=rotate,
            language=language,
            page=page,
            include_data_url=False,
        )
    except Exception as exc:
        return JsonResponse({"ok": False, "error": f"Could not extract text: {exc}"}, status=400)

    try:
        doc = OcrDocument(
            filename=filename,
            image_format=res["format"],
            width=res["width"],
            height=res["height"],
            page=res["page"],
            page_count=res["page_count"],
            mode=res["mode"],
            rotate=res["rotate"],
            language=res["language"],
            text_angle=res["text_angle"],
            duration_ms=res["duration_ms"],
            raw_text=res["text"],
            edited_text=res["text"],
            lines_json=res["lines"],
        )
        doc.image_file.save(filename, ContentFile(raw_bytes), save=False)
        stem = Path(filename).stem or "preview"
        doc.preview_image.save(f"{stem}.png", ContentFile(res["preview_png_bytes"]), save=False)
        doc.save()
    except Exception as exc:
        return JsonResponse(
            {
                "ok": False,
                "error": f"OCR succeeded, but saving to PostgreSQL failed: {exc}",
            },
            status=500,
        )

    return JsonResponse(doc.to_detail_dict(), status=201)


@require_GET
def history_list(request: HttpRequest) -> JsonResponse:
    query = (request.GET.get("q") or "").strip()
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
    return JsonResponse({"ok": True, "items": items, "count": len(items)})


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

    # DELETE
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
    if not doc.image_file:
        return JsonResponse({"ok": False, "error": "Original image file is missing"}, status=400)

    try:
        payload = json.loads(request.body.decode("utf-8")) if request.body else {}
    except Exception:
        return JsonResponse({"ok": False, "error": "Invalid JSON body"}, status=400)

    mode = str(payload.get("mode") or doc.mode)
    rotate = int(payload["rotate"]) if "rotate" in payload else doc.rotate
    language = str(payload.get("language") or doc.language)
    page = int(payload["page"]) if "page" in payload else doc.page

    try:
        with doc.image_file.open("rb") as f:
            raw_bytes = f.read()

        res = process_image_bytes(
            WORKER,
            raw_bytes=raw_bytes,
            filename=doc.filename,
            mode=mode,
            rotate=rotate,
            language=language,
            page=page,
            include_data_url=False,
        )
    except Exception as exc:
        return JsonResponse({"ok": False, "error": f"Could not re-scan image: {exc}"}, status=400)

    if doc.preview_image:
        doc.preview_image.delete(save=False)

    stem = Path(doc.filename).stem or "preview"
    doc.preview_image.save(f"{stem}.png", ContentFile(res["preview_png_bytes"]), save=False)
    doc.image_format = res["format"]
    doc.width = res["width"]
    doc.height = res["height"]
    doc.page = res["page"]
    doc.page_count = res["page_count"]
    doc.mode = res["mode"]
    doc.rotate = res["rotate"]
    doc.language = res["language"]
    doc.text_angle = res["text_angle"]
    doc.duration_ms = res["duration_ms"]
    doc.raw_text = res["text"]
    doc.edited_text = res["text"]
    doc.lines_json = res["lines"]
    doc.save()

    return JsonResponse(doc.to_detail_dict())
