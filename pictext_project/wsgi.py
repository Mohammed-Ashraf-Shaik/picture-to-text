"""
WSGI config for pictext_project project.
"""

import os

from django.core.wsgi import get_wsgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "pictext_project.settings")

application = get_wsgi_application()
app = application
