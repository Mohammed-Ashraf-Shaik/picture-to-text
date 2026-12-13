from django.contrib import admin
from .models import OcrDocument


@admin.register(OcrDocument)
class OcrDocumentAdmin(admin.ModelAdmin):
    list_display = (
        "filename",
        "image_format",
        "width",
        "height",
        "mode",
        "language",
        "line_count",
        "created_at",
    )
    list_filter = ("image_format", "mode", "language", "created_at")
    search_fields = ("filename", "raw_text", "edited_text")
    readonly_fields = ("id", "created_at", "updated_at", "duration_ms", "lines_json")
    ordering = ("-created_at",)
