import uuid

from django.db import models


class OcrDocument(models.Model):
    """Stores an uploaded picture, its OCR metadata, bounding boxes, and copyable text."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    library_id = models.UUIDField(null=True, editable=False, db_index=True)
    # A single PNG preview cannot reproduce the other frames on a rescan.
    original_frames = models.BinaryField(null=True, editable=False)
    filename = models.CharField(max_length=255)
    image_file = models.FileField(upload_to="uploads/%Y/%m/%d/", blank=True)
    preview_image = models.FileField(upload_to="previews/%Y/%m/%d/", blank=True)
    preview_data_url = models.TextField(blank=True)

    image_format = models.CharField(max_length=32, default="PNG")
    width = models.PositiveIntegerField(default=0)
    height = models.PositiveIntegerField(default=0)
    page = models.PositiveIntegerField(default=0)
    page_count = models.PositiveIntegerField(default=1)

    mode = models.CharField(max_length=24, default="auto")
    rotate = models.PositiveSmallIntegerField(default=0)
    language = models.CharField(max_length=32, default="auto")
    text_angle = models.FloatField(default=0.0)
    duration_ms = models.FloatField(default=0.0)

    raw_text = models.TextField(blank=True)
    edited_text = models.TextField(blank=True)
    lines_json = models.JSONField(default=list, blank=True)

    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "OCR Document"
        verbose_name_plural = "OCR Documents"

    def __str__(self) -> str:
        return f"{self.filename} ({self.image_format})"

    @property
    def line_count(self) -> int:
        return len(self.lines_json or [])

    def _preview_src(self) -> str:
        if self.preview_data_url:
            return self.preview_data_url
        return self.preview_image.url if self.preview_image else ""

    def to_summary_dict(self) -> dict:
        return {
            "id": str(self.id),
            "filename": self.filename,
            "format": self.image_format,
            "width": self.width,
            "height": self.height,
            "mode": self.mode,
            "rotate": self.rotate,
            "language": self.language,
            "line_count": self.line_count,
            "edited_text": self.edited_text,
            "preview_url": self._preview_src(),
            "created_at": self.created_at.isoformat(),
        }

    def to_detail_dict(self) -> dict:
        return {
            "ok": True,
            "id": str(self.id),
            "filename": self.filename,
            "format": self.image_format,
            "width": self.width,
            "height": self.height,
            "page": self.page,
            "page_count": self.page_count,
            "mode": self.mode,
            "rotate": self.rotate,
            "language": self.language,
            "text_angle": self.text_angle,
            "text": self.raw_text,
            "edited_text": self.edited_text,
            "lines": self.lines_json or [],
            "duration_ms": self.duration_ms,
            "preview_url": self._preview_src(),
            "created_at": self.created_at.isoformat(),
            "updated_at": self.updated_at.isoformat(),
        }
