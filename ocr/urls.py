from django.urls import path

from . import views

urlpatterns = [
    path("", views.index, name="index"),
    path("api/health", views.health, name="api-health"),
    path("api/health/", views.health, name="api-health-slash"),
    path("api/ocr", views.ocr_extract, name="api-ocr"),
    path("api/ocr/", views.ocr_extract, name="api-ocr-slash"),
    path("api/ocr/save", views.ocr_save, name="api-ocr-save"),
    path("api/ocr/save/", views.ocr_save, name="api-ocr-save-slash"),
    path("api/history", views.history_list, name="api-history"),
    path("api/history/", views.history_list, name="api-history-slash"),
    path("api/history/<uuid:doc_id>", views.history_detail, name="api-history-detail"),
    path("api/history/<uuid:doc_id>/", views.history_detail, name="api-history-detail-slash"),
    path("api/history/<uuid:doc_id>/rescan", views.history_rescan, name="api-history-rescan"),
    path("api/history/<uuid:doc_id>/rescan/", views.history_rescan, name="api-history-rescan-slash"),
]
