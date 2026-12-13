import argparse
import base64
import binascii
import json
import mimetypes
import signal
import sys
import threading
import webbrowser
from email.parser import BytesParser
from email.policy import default as email_default_policy
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from ocr_engine import OcrWorker, process_image_bytes

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
MAX_UPLOAD_BYTES = 60 * 1024 * 1024  # 60 MB

WORKER = OcrWorker()


def _parse_data_url(value: str) -> bytes:
    if "," in value and value.lstrip().startswith("data:"):
        _, b64_part = value.split(",", 1)
    else:
        b64_part = value
    try:
        return base64.b64decode(b64_part, validate=False)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid base64 image payload") from exc


def _parse_multipart(content_type: str, body: bytes) -> tuple[bytes, str, dict[str, str]]:
    header_bytes = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8")
    msg = BytesParser(policy=email_default_policy).parsebytes(header_bytes + body)
    if not msg.is_multipart():
        raise ValueError("Invalid multipart/form-data body")

    file_bytes: bytes | None = None
    filename = "upload.png"
    fields: dict[str, str] = {}

    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            continue
        part_filename = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        if part_filename is not None or name == "file":
            file_bytes = payload
            if part_filename:
                filename = Path(part_filename).name
        else:
            fields[name] = payload.decode("utf-8", errors="replace").strip()

    if file_bytes is None:
        raise ValueError("No file field found in multipart upload")
    return file_bytes, filename, fields


class AppHandler(BaseHTTPRequestHandler):
    server_version = "PictureToText/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        # Concise request logging
        sys.stdout.write(f"[{self.address_string()}] {format % args}\n")

    def _send_json(self, status: int, data: dict[str, Any]) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, file_path: Path) -> None:
        if not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        try:
            file_path.resolve().relative_to(STATIC_DIR.resolve())
        except ValueError:
            self.send_error(HTTPStatus.FORBIDDEN, "Forbidden")
            return

        content = file_path.read_bytes()
        mime_type, _ = mimetypes.guess_type(str(file_path))
        if not mime_type:
            mime_type = "application/octet-stream"
        if mime_type.startswith("text/") or mime_type in ("application/javascript", "application/json"):
            mime_type = f"{mime_type}; charset=utf-8"

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/" or path == "/index.html":
            self._send_file(STATIC_DIR / "index.html")
            return

        if path.startswith("/static/"):
            rel = path[len("/static/"):]
            self._send_file(STATIC_DIR / rel)
            return

        if path == "/api/health":
            try:
                info = WORKER.ensure_started()
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "max_dimension": info.get("max_dimension", 2600),
                        "languages": info.get("languages", []),
                    },
                )
            except Exception as exc:
                self._send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"ok": False, "error": str(exc)},
                )
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/ocr":
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return

        try:
            length_str = self.headers.get("Content-Length", "0")
            content_length = int(length_str)
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid Content-Length"})
            return

        if content_length <= 0:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Empty request body"})
            return
        if content_length > MAX_UPLOAD_BYTES:
            self._send_json(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                {"ok": False, "error": "Image is larger than 60 MB limit."},
            )
            return

        body = self.rfile.read(content_length)
        content_type = self.headers.get("Content-Type", "")

        try:
            if "multipart/form-data" in content_type.lower():
                raw_bytes, filename, fields = _parse_multipart(content_type, body)
                mode = fields.get("mode", "auto")
                rotate = int(fields.get("rotate", "0") or 0)
                language = fields.get("language", "auto")
                page = int(fields.get("page", "0") or 0)
            else:
                payload = json.loads(body.decode("utf-8"))
                image_b64 = payload.get("image_base64") or ""
                if not image_b64:
                    raise ValueError("Missing image_base64 payload")
                raw_bytes = _parse_data_url(image_b64)
                filename = Path(str(payload.get("filename") or "image.png")).name
                mode = str(payload.get("mode") or "auto")
                rotate = int(payload.get("rotate") or 0)
                language = str(payload.get("language") or "auto")
                page = int(payload.get("page") or 0)

            result = process_image_bytes(
                WORKER,
                raw_bytes=raw_bytes,
                filename=filename,
                mode=mode,
                rotate=rotate,
                language=language,
                page=page,
            )
            self._send_json(HTTPStatus.OK, result)
        except Exception as exc:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {
                    "ok": False,
                    "error": f"Could not extract text: {exc}",
                },
            )


def find_server(host: str, preferred_port: int) -> ThreadingHTTPServer:
    for offset in range(15):
        port = preferred_port + offset
        try:
            return ThreadingHTTPServer((host, port), AppHandler)
        except OSError:
            continue
    return ThreadingHTTPServer((host, 0), AppHandler)


def main() -> None:
    parser = argparse.ArgumentParser(description="Picture-to-Text OCR Web Interface")
    parser.add_argument("--host", default="127.0.0.1", help="Host to bind (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Preferred port (default: 8765)")
    parser.add_argument("--no-browser", action="store_true", help="Do not open browser automatically")
    args = parser.parse_args()

    # Pre-warm OCR worker in background
    threading.Thread(target=WORKER.ensure_started, daemon=True).start()

    server = find_server(args.host, args.port)
    bound_host, bound_port = server.server_address
    url = f"http://{bound_host}:{bound_port}"
    print(f"Picture-to-Text running at {url}")
    print("Press Ctrl+C to stop.")

    if not args.no_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()

    def _shutdown(signum: int, frame: Any) -> None:
        print("\nShutting down...")
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    try:
        server.serve_forever()
    finally:
        server.server_close()
        WORKER.close()


if __name__ == "__main__":
    main()
