"""Loopback-only portrait segmentation. Uploaded pixels never leave this process."""
import io
import gc
import json
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

from lifecycle import PageLifecycle

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps, UnidentifiedImageError

ROOT = Path(__file__).resolve().parent
PDF_ASSET_ROOT = ROOT / "vendor/pdfjs"
PDF_ASSETS = frozenset(json.loads((PDF_ASSET_ROOT / "manifest.json").read_text())["files"])
PORT = 18765
ORIGIN = f"http://127.0.0.1:{PORT}"
TOKEN = secrets.token_urlsafe(32)
MAX_BYTES = 80 * 1024 * 1024
MAX_PIXELS = 32_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
MODEL = ROOT / "models/birefnet-portrait.onnx"
model_session = None
last_inference = 0
inference_lock = threading.Lock()
lifecycle = PageLifecycle()
stream_interval = 2


def release_idle_model():
    global model_session
    while True:
        time.sleep(30)
        if inference_lock.acquire(blocking=False):
            try:
                if model_session is not None and time.monotonic() - last_inference > 180:
                    model_session = None
                    gc.collect()
                    print("Released idle model memory", flush=True)
            finally:
                inference_lock.release()


def decode_image(data):
    if not data or len(data) > MAX_BYTES:
        raise ValueError("图片为空或超过 80 MB。")
    image = Image.open(io.BytesIO(data))
    if image.width * image.height > MAX_PIXELS or max(image.size) > 16384:
        raise ValueError("图片超过 3200 万像素或单边超过 16384 像素，请缩小后再试。")
    return ImageOps.exif_transpose(image).convert("RGBA")


def get_session():
    global model_session
    if model_session is None:
        if not MODEL.is_file():
            raise ValueError("本地人像模型缺失，请重新安装工具。")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        # CPU keeps installation portable and avoids CoreML graph compilation.
        model_session = ort.InferenceSession(str(MODEL), sess_options=options, providers=["CPUExecutionProvider"])
    return model_session


def predict_mask(image, session=None):
    session = session or get_session()
    # White behind already-transparent pixels prevents arbitrary hidden RGB from biasing segmentation.
    rgb = Image.alpha_composite(Image.new("RGBA", image.size, "white"), image).convert("RGB")
    small = np.asarray(rgb.resize((1024, 1024), Image.Resampling.LANCZOS), dtype=np.float32)
    small /= max(float(small.max()), 1e-6)
    small = (small - np.array([.485, .456, .406], dtype=np.float32)) / np.array([.229, .224, .225], dtype=np.float32)
    batch = np.ascontiguousarray(small.transpose(2, 0, 1)[None])
    logits = session.run(None, {session.get_inputs()[0].name: batch})[0][0, 0]
    pred = 1.0 / (1.0 + np.exp(-np.clip(logits, -80, 80)))
    low, high = float(pred.min()), float(pred.max())
    if high - low > 1e-6:
        pred = (pred - low) / (high - low)
    mask = Image.fromarray(np.uint8(np.clip(pred * 255, 0, 255))).resize(image.size, Image.Resampling.LANCZOS)
    # The browser combines this mask with the original alpha exactly once.
    return mask


class Handler(BaseHTTPRequestHandler):
    server_version = "BackgroundTool/2"

    def log_message(self, fmt, *args):
        # Request paths and timing only; no image contents or original file names.
        print(fmt % args, flush=True)

    def log_request(self, code="-", size="-"):
        # Session URLs contain a per-process token: never log the query string.
        path = urlsplit(self.path).path
        if path not in ("/api/page-close", "/api/session"):
            print(f"{self.command} {path} {code}", flush=True)

    def allowed(self):
        return self.headers.get("Host") == f"127.0.0.1:{PORT}"

    def reply(self, code, data, content_type="application/json"):
        if isinstance(data, dict):
            data = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        if not self.allowed():
            return self.reply(403, {"error": "不允许的来源。"})
        parsed = urlsplit(self.path)
        path = parsed.path
        if path == "/":
            return self.reply(200, (ROOT / "index.html").read_bytes(), "text/html; charset=utf-8")
        if path.startswith("/assets/pdfjs/"):
            # Only the explicitly bundled renderer resources are public, never arbitrary paths.
            asset = path.removeprefix("/assets/pdfjs/")
            if asset not in PDF_ASSETS:
                return self.reply(404, {"error": "未找到资源。"})
            content_type = {".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".ttf": "font/ttf"}.get(Path(asset).suffix, "application/octet-stream")
            return self.reply(200, (PDF_ASSET_ROOT / asset).read_bytes(), content_type)
        if path == "/api/health":
            return self.reply(200, {"app": "portrait-background-tool", "model": MODEL.is_file(), "ready": model_session is not None, "token": TOKEN,
                                    "lifecycleVersion": 1, "busy": inference_lock.locked(), **lifecycle.snapshot()})
        if path == "/api/session":
            query = parse_qs(parsed.query)
            token = query.get("token", [""])[0]
            page_id = query.get("page", [""])[0]
            if not secrets.compare_digest(token, TOKEN) or not page_id or len(page_id) > 100:
                return self.reply(403, {"error": "页面连接无效。"})
            return self.page_stream(page_id)
        if path == "/favicon.ico":
            return self.reply(204, b"", "image/x-icon")
        return self.reply(404, {"error": "未找到页面。"})

    def page_stream(self, page_id):
        connection_id = lifecycle.open(page_id)
        if connection_id is None:
            return self.reply(503, {"error": "工具正在退出，请重新打开桌面应用。"})
        try:
            self.connection.settimeout(5)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
            self.end_headers()
            self.wfile.write(b"retry: 1000\nevent: ready\ndata: connected\n\n")
            self.wfile.flush()
            while lifecycle.connection_alive(connection_id):
                self.wfile.write(b": keepalive\n\n")
                self.wfile.flush()
                time.sleep(stream_interval)
            if lifecycle.snapshot()["stopping"]:
                self.wfile.write(b"event: stopping\ndata: exiting\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
            pass
        finally:
            lifecycle.close(connection_id)
            self.close_connection = True

    def do_POST(self):
        global last_inference
        if not self.allowed() or self.headers.get("Origin") != ORIGIN or self.headers.get("X-Tool-Token") != TOKEN:
            return self.reply(403, {"error": "来源校验失败，请从桌面应用重新打开。"})
        if self.path == "/api/launch":
            if lifecycle.keep_launch_alive():
                return self.reply(200, {"ok": True})
            return self.reply(503, {"error": "工具正在退出。"})
        if self.path == "/api/quit":
            lifecycle.request_quit()
            return self.reply(202, {"ok": True, "waitingForTask": inference_lock.locked()})
        if self.path == "/api/page-close":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 512:
                    raise ValueError()
                self.connection.settimeout(5)
                data = json.loads(self.rfile.read(length))
                page_id = data.get("page")
                if not isinstance(page_id, str) or not 0 < len(page_id) <= 100:
                    raise ValueError()
                lifecycle.close_page(page_id)
                return self.reply(200, {"ok": True})
            except (ValueError, TypeError, AttributeError, OSError):
                return self.reply(400, {"error": "页面标识无效。"})
        if self.path != "/api/remove-background":
            return self.reply(404, {"error": "未找到接口。"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > MAX_BYTES:
                return self.reply(413, {"error": "图片为空或超过 80 MB。"})
        except ValueError:
            return self.reply(400, {"error": "文件大小无效。"})
        if not inference_lock.acquire(blocking=False):
            return self.reply(409, {"error": "上一张图片仍在处理，请稍后重试。"})
        try:
            if lifecycle.snapshot()["stopping"]:
                return self.reply(503, {"error": "工具正在退出，请重新打开桌面应用。"})
            self.connection.settimeout(120)
            data = self.rfile.read(length)
            if len(data) != length:
                return self.reply(400, {"error": "图片传输不完整，请重试。"})
            image = decode_image(data)
            started = time.monotonic()
            mask = predict_mask(image)
            output = io.BytesIO()
            mask.save(output, format="PNG")
            print(f"Portrait mask: {image.size}, {time.monotonic() - started:.1f}s", flush=True)
            self.reply(200, output.getvalue(), "image/png")
        except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
            self.reply(400, {"error": "无法读取图片或模型。请使用正常的 PNG/JPG 图片；若仍失败，请重新打开桌面应用。"})
        except Exception as error:
            print(f"Inference failed: {type(error).__name__}", flush=True)
            self.reply(500, {"error": "抠图失败。请关闭占内存较大的应用后重试，或换一张图片。"})
        finally:
            last_inference = time.monotonic()
            inference_lock.release()


def watch_pages(httpd):
    while True:
        time.sleep(.25)
        # Acquire the same lock used to start inference: shutdown cannot race a new task.
        if inference_lock.acquire(blocking=False):
            try:
                stop = lifecycle.begin_shutdown()
            finally:
                inference_lock.release()
            if stop:
                print("No active pages or exit requested; stopping local service", flush=True)
                httpd.shutdown()
                return


def main():
    global PORT, ORIGIN, lifecycle, stream_interval
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=18765)
    parser.add_argument("--close-grace", type=float, default=10)
    parser.add_argument("--startup-grace", type=float, default=60)
    parser.add_argument("--stream-interval", type=float, default=2)
    args = parser.parse_args()
    PORT = args.port
    ORIGIN = f"http://127.0.0.1:{PORT}"
    lifecycle = PageLifecycle(close_grace=args.close_grace, startup_grace=args.startup_grace)
    stream_interval = args.stream_interval
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    httpd.daemon_threads = True
    print(f"Portrait background tool ready at {ORIGIN}", flush=True)
    threading.Thread(target=release_idle_model, daemon=True).start()
    threading.Thread(target=watch_pages, args=(httpd,), daemon=True).start()
    try:
        httpd.serve_forever(poll_interval=.25)
    finally:
        lifecycle.request_quit()
        httpd.server_close()
        print("Local service stopped", flush=True)


if __name__ == "__main__":
    main()
