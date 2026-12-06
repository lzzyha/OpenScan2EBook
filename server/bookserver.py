#!/usr/bin/env python3
"""OpenScan2EBook —— 局域网书本服务。

只做四件事：
  1. 用 HTTPS 托管 app/ 里的前端
  2. 书本 / 页面 API（书本与页面都落盘到 books/）
  3. 读取页面图片
  4. 一个口令，挡住同一 Wi-Fi 下的其他人

零第三方依赖，只用 Python 标准库。

用法：
    python server/bookserver.py              # https://0.0.0.0:8443
    python server/bookserver.py --plain      # http://0.0.0.0:8765（仅本机调试）
    python server/bookserver.py --port 9443
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import socket
import ssl
import sys
import threading
import time
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_DIR = os.path.join(ROOT, "app")
BOOKS_DIR = os.path.join(ROOT, "books")
CERT_DIR = os.path.join(ROOT, ".certs")
ACCESS_FILE = os.path.join(BOOKS_DIR, ".access")

COOKIE = "sid"
COOKIE_TTL = 30 * 24 * 3600

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".webmanifest": "application/manifest+json",
    ".txt": "text/plain; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".onnx": "application/octet-stream",
    ".tflite": "application/octet-stream",
}

_lock = threading.Lock()


# ---------------------------------------------------------------- 错误文案（中 / 英）

# 前端会带 X-OSE-Lang（跟着界面语言走）；直接 curl 时退到 Accept-Language。
MESSAGES = {
    "login_bad": ("口令不对", "Wrong access code"),
    "login_required": ("请先登录", "Sign in first"),
    "book_missing": ("书本不存在", "Book not found"),
    "page_missing": ("页面不存在", "Page not found"),
    "no_query": ("要先给个查询词", "Enter a search term first"),
    "not_found": ("没找到", "Not found"),
    "empty_image": ("空图片", "Empty image"),
    "body_too_large": ("上传太大了", "Upload is too large"),
    "ocr_missing": ("这页还没识别", "This page has no text layer yet"),
    "ocr_bad_fields": ("words / width / height 不齐", "words / width / height do not match"),
    "ocr_too_many": ("词太多了，不像一页", "Too many words for a single page"),
    "ids_not_array": ("ids 必须是数组", "ids must be an array"),
    "method_not_allowed": ("不支持这个方法", "Method not allowed"),
    "forbidden": ("不允许访问", "Forbidden"),
    "server_error": ("服务器出错了", "Server error"),
}


def lang_of(header: str | None) -> str:
    """'en-US,en;q=0.9' → 'en'，其余都算中文。"""
    return "en" if (header or "").strip().lower().startswith("en") else "zh"


def msg_for(key: str, lang: str) -> str:
    pair = MESSAGES.get(key)
    if not pair:
        return key
    return pair[1] if lang == "en" else pair[0]


class HttpError(Exception):
    """处理途中要直接回一个错误响应时抛它，route() 统一兜住。"""

    def __init__(self, status: int, key: str, message: str | None = None) -> None:
        super().__init__(key)
        self.status = status
        self.key = key
        self.message = message


# ---------------------------------------------------------------- 口令


def load_password(cli_password: str | None) -> str:
    """口令来源：命令行 > 环境变量 > books/.access（首次运行自动生成）。"""
    if cli_password:
        return cli_password
    env = os.environ.get("OPEN_SCAN_PASSWORD")
    if env:
        return env
    if os.path.exists(ACCESS_FILE):
        with open(ACCESS_FILE, "r", encoding="utf-8") as fh:
            value = fh.read().strip()
        if value:
            return value
    generated = f"{secrets.randbelow(900000) + 100000}"
    os.makedirs(BOOKS_DIR, exist_ok=True)
    with open(ACCESS_FILE, "w", encoding="utf-8") as fh:
        fh.write(generated + "\n")
    print(f"\n  ★ 访问口令 / Access code: {generated}")
    print(f"    写在 / stored in {ACCESS_FILE}（改完重启 / restart after editing）\n")
    return generated


PASSWORD = ""


def sign(exp: str) -> str:
    return hmac.new(PASSWORD.encode("utf-8"), exp.encode("utf-8"), hashlib.sha256).hexdigest()[:32]


def make_token() -> str:
    exp = str(int(time.time()) + COOKIE_TTL)
    return f"{exp}.{sign(exp)}"


def token_ok(token: str | None) -> bool:
    if not token or "." not in token:
        return False
    exp, sig = token.split(".", 1)
    if not exp.isdigit() or int(exp) < time.time():
        return False
    return hmac.compare_digest(sig, sign(exp))


# ---------------------------------------------------------------- 存储


def book_dir(book_id: str) -> str:
    return os.path.join(BOOKS_DIR, book_id)


def meta_path(book_id: str) -> str:
    return os.path.join(book_dir(book_id), "book.json")


def read_book(book_id: str) -> dict | None:
    path = meta_path(book_id)
    if not os.path.exists(path):
        return None
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def write_book(book: dict) -> None:
    os.makedirs(book_dir(book["id"]), exist_ok=True)
    tmp = meta_path(book["id"]) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(book, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, meta_path(book["id"]))


def media_url(book_id: str, kind: str, page_id: str, stamp: float) -> str:
    return f"/media/{book_id}/{kind}-{page_id}.jpg?v={int(stamp)}"


# ---------------------------------------------------------------- 文字层


def ocr_path(book_id: str, page_id: str) -> str:
    return os.path.join(book_dir(book_id), f"ocr-{page_id}.json")


def read_ocr(book_id: str, page_id: str) -> dict | None:
    """读一页的 OCR 结果。字多，单独存文件，不塞进 book.json。"""
    path = ocr_path(book_id, page_id)
    if not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def write_ocr(book_id: str, page_id: str, data: dict) -> None:
    path = ocr_path(book_id, page_id)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False)
    os.replace(tmp, path)


def page_text(data: dict) -> str:
    """页面的纯文字，优先用识别时拼好的 text。"""
    text = data.get("text")
    if isinstance(text, str) and text.strip():
        return text
    return "\n".join(str(w.get("text", "")) for w in data.get("words", []))


def search_book(book: dict, query: str) -> dict:
    """在整本书已识别的文字里找查询词，返回每页命中数与归一化方框。

    行框是按整行识别的，所以命中位置按"匹配词在行文里的字符占比"折算成行内一小段，
    高亮才不会一条整行糊过去。
    """
    needle = query.strip().lower()
    results = []
    scanned = 0
    total = 0
    for index, page in enumerate(book.get("pages", [])):
        data = read_ocr(book["id"], page["id"])
        if not data:
            continue
        scanned += 1
        words = data.get("words") or []
        width = float(data.get("width") or 0) or 1.0
        height = float(data.get("height") or 0) or 1.0

        boxes = []
        hits = 0
        for word in words:
            text = str(word.get("text", ""))
            low = text.lower()
            pos = low.find(needle)
            if pos < 0 or not needle:
                continue
            wx = float(word.get("x", 0))
            wy = float(word.get("y", 0))
            ww = float(word.get("width", 0))
            wh = float(word.get("height", 0))
            span = max(1, len(text))
            while pos >= 0:
                hits += 1
                if len(boxes) < 60:
                    x0 = (wx + ww * (pos / span)) / width
                    x1 = (wx + ww * ((pos + len(needle)) / span)) / width
                    boxes.append([round(x0, 4), round(wy / height, 4), round(x1, 4), round((wy + wh) / height, 4)])
                pos = low.find(needle, pos + len(needle))

        text = page_text(data)
        low = text.lower()
        at = low.find(needle)
        if not hits:
            continue
        snippet = ""
        if at >= 0:
            start = max(0, at - 24)
            end = min(len(text), at + len(needle) + 24)
            snippet = ("…" if start else "") + text[start:end].replace("\n", " ") + ("…" if end < len(text) else "")
        results.append(
            {
                "id": page["id"],
                "index": index,
                "count": hits,
                "snippet": snippet,
                "boxes": boxes,
            }
        )
        total += hits
    results.sort(key=lambda r: r["index"])
    return {"query": query.strip(), "hits": results, "matched": total, "scanned": scanned}


def public_page(book_id: str, page: dict, index: int) -> dict:
    stamp = page.get("updated") or 0
    out = {
        "id": page["id"],
        "index": index,
        "status": page.get("status", "new"),
        "width": page.get("width", 0),
        "height": page.get("height", 0),
        "corners": page.get("corners"),
        "filter": page.get("filter"),
        "brightness": page.get("brightness", 0),
        "rotation": page.get("rotation", 0),
        "updated": stamp,
        "rawUrl": media_url(book_id, "raw", page["id"], stamp),
        "pageUrl": media_url(book_id, "page", page["id"], stamp) if page.get("hasPage") else None,
        "ocr": bool(page.get("ocr")),
        "ocrChars": int((page.get("ocr") or {}).get("chars", 0)),
    }
    return out


def public_book(book: dict, detail: bool = False) -> dict:
    pages = book.get("pages", [])
    done = sum(1 for p in pages if p.get("status") == "done")
    out = {
        "id": book["id"],
        "name": book.get("name", ""),
        "created": book.get("created", 0),
        "aspect": book.get("aspect", 0.75),
        "filter": book.get("filter", "enhance"),
        "pageCount": len(pages),
        "doneCount": done,
        "cover": media_url(book["id"], "raw", pages[0]["id"], pages[0].get("updated", 0)) if pages else None,
        "ocrCount": sum(1 for p in pages if p.get("ocr")),
    }
    if detail:
        out["pages"] = [public_page(book["id"], p, i) for i, p in enumerate(pages)]
    return out


def list_books() -> list[dict]:
    books = []
    if not os.path.isdir(BOOKS_DIR):
        return books
    for name in os.listdir(BOOKS_DIR):
        if not os.path.isdir(os.path.join(BOOKS_DIR, name)):
            continue
        book = read_book(name)
        if book:
            books.append(public_book(book))
    books.sort(key=lambda b: b.get("created", 0), reverse=True)
    return books


# ---------------------------------------------------------------- 图片


def jpeg_size(data: bytes) -> tuple[int, int]:
    """读 JPEG 的 SOF 标记拿到宽高，拿不到就返回 (0, 0)。"""
    i, n = 2, len(data)
    if data[:2] != b"\xff\xd8":
        return 0, 0
    while i + 9 < n:
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        seg_len = int.from_bytes(data[i + 2 : i + 4], "big")
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            height = int.from_bytes(data[i + 5 : i + 7], "big")
            width = int.from_bytes(data[i + 7 : i + 9], "big")
            return width, height
        i += 2 + seg_len
    return 0, 0


# ---------------------------------------------------------------- HTTP


class Handler(BaseHTTPRequestHandler):
    server_version = "OpenScan2EBook/1.0"
    protocol_version = "HTTP/1.1"

    # -------- 小工具

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def handle_one_request(self) -> None:
        # 手机切后台、图片加载被取消时都会重置连接，别把栈打满日志
        try:
            super().handle_one_request()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            self.close_connection = True

    def send_json(self, payload, status: int = 200, headers: dict | None = None) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_empty(self, status: int = 204, headers: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()

    def error(self, status: int, key: str, message: str | None = None) -> None:
        """key 是 MESSAGES 里的键；message 给了就直接用（比如 500 的异常原文）。"""
        lang = lang_of(self.headers.get("X-OSE-Lang") or self.headers.get("Accept-Language"))
        text = message if message is not None else msg_for(key, lang)
        self.send_json({"error": text, "code": key}, status)

    def body(self, limit: int = 40 * 1024 * 1024) -> bytes:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return b""
        if length > limit:
            raise HttpError(413, "body_too_large")
        chunks, left = [], length
        while left > 0:
            chunk = self.rfile.read(min(left, 1 << 20))
            if not chunk:
                break
            chunks.append(chunk)
            left -= len(chunk)
        return b"".join(chunks)

    def json_body(self) -> dict:
        raw = self.body(1 << 20)
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    def cookies(self) -> dict:
        out = {}
        for part in (self.headers.get("Cookie") or "").split(";"):
            if "=" in part:
                key, value = part.split("=", 1)
                out[key.strip()] = value.strip()
        return out

    def authed(self) -> bool:
        return token_ok(self.cookies().get(COOKIE))

    # -------- 路由

    def do_GET(self) -> None:
        self.route("GET")

    def do_POST(self) -> None:
        self.route("POST")

    def do_PUT(self) -> None:
        self.route("PUT")

    def do_PATCH(self) -> None:
        self.route("PATCH")

    def do_DELETE(self) -> None:
        self.route("DELETE")

    def route(self, method: str) -> None:
        url = urlparse(self.path)
        path = unquote(url.path)
        query = parse_qs(url.query)

        try:
            if path == "/ca.crt" and method in ("GET", "HEAD"):
                # 手机第一次用时需要装这张自签证书，否则浏览器不给开摄像头
                return self.send_file(os.path.join(CERT_DIR, "ca.crt"), "application/x-x509-ca-cert")
            if path.startswith("/api/"):
                return self.api(method, path, query)
            if path.startswith("/media/"):
                return self.media(path)
            if method in ("GET", "HEAD"):
                return self.static(path)
            return self.error(405, "method_not_allowed")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except HttpError as exc:
            try:
                self.error(exc.status, exc.key, exc.message)
            except Exception:
                pass
        except Exception as exc:  # 兜底：绝不让一个坏请求把服务带崩
            self.log_message("ERROR %s %s -> %r", method, path, exc)
            try:
                self.error(500, "server_error", str(exc))
            except Exception:
                pass

    # -------- API

    def api(self, method: str, path: str, query: dict) -> None:
        if path == "/api/session" and method == "GET":
            return self.send_json({"authed": self.authed()})

        if path == "/api/login" and method == "POST":
            data = self.json_body()
            if str(data.get("password", "")) != PASSWORD:
                time.sleep(0.4)  # 慢一点，别让人暴力猜
                return self.error(401, "login_bad")
            token = make_token()
            return self.send_json(
                {"ok": True},
                headers={"Set-Cookie": f"{COOKIE}={token}; Path=/; Max-Age={COOKIE_TTL}; HttpOnly; SameSite=Lax"},
            )

        if path == "/api/logout" and method == "POST":
            return self.send_empty(headers={"Set-Cookie": f"{COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax"})

        if not self.authed():
            return self.error(401, "login_required")

        if path == "/api/books":
            if method == "GET":
                return self.send_json({"books": list_books()})
            if method == "POST":
                return self.create_book()

        match = re.fullmatch(r"/api/books/([0-9a-f]{12})(?:/(.*))?", path)
        if match:
            book_id, rest = match.group(1), match.group(2) or ""
            with _lock:
                book = read_book(book_id)
            if not book:
                return self.error(404, "book_missing")

            if rest == "":
                if method == "GET":
                    return self.send_json({"book": public_book(book, detail=True)})
                if method == "PATCH":
                    data = self.json_body()
                    if isinstance(data.get("name"), str):
                        book["name"] = data["name"].strip()[:80] or book["name"]
                    if isinstance(data.get("filter"), str):
                        book["filter"] = data["filter"]
                    if isinstance(data.get("aspect"), (int, float)):
                        book["aspect"] = float(data["aspect"])
                    with _lock:
                        write_book(book)
                    return self.send_json({"book": public_book(book, detail=True)})
                if method == "DELETE":
                    shutil.rmtree(book_dir(book_id), ignore_errors=True)
                    return self.send_empty()

            if rest == "pages":
                if method == "POST":
                    return self.add_page(book, query)

            if rest == "order" and method == "POST":
                return self.reorder(book)

            if rest == "search" and method == "GET":
                q = (query.get("q") or [""])[0]
                if not q.strip():
                    return self.error(400, "no_query")
                with _lock:
                    return self.send_json(search_book(book, q[:80]))

            om = re.fullmatch(r"pages/([0-9a-f]{12})/ocr", rest)
            if om:
                return self.page_ocr(method, book, om.group(1))

            pm = re.fullmatch(r"pages/([0-9a-f]{12})", rest)
            if pm:
                return self.page_op(method, book, pm.group(1))

        return self.error(404, "not_found")

    def create_book(self) -> None:
        data = self.json_body()
        now = time.time()
        book_id = uuid.uuid4().hex[:12]
        name = (data.get("name") or "").strip()[:80] or time.strftime("%Y-%m-%d %H:%M")
        book = {
            "id": book_id,
            "name": name,
            "created": now,
            "aspect": float(data.get("aspect") or 0.75),
            "filter": data.get("filter") if data.get("filter") in ("original", "enhance", "bw") else "enhance",
            "pages": [],
        }
        with _lock:
            os.makedirs(book_dir(book_id), exist_ok=True)
            write_book(book)
        return self.send_json({"book": public_book(book, detail=True)}, 201)

    def add_page(self, book: dict, query: dict) -> None:
        data = self.body()
        if not data:
            return self.error(400, "empty_image")
        width, height = jpeg_size(data)
        corners = None
        raw_corners = (query.get("corners") or [""])[0]
        if raw_corners:
            try:
                values = [float(v) for v in raw_corners.split(",")]
                if len(values) == 8:
                    corners = values
            except ValueError:
                pass
        page_id = uuid.uuid4().hex[:12]
        after = (query.get("after") or [""])[0]
        page = {
            "id": page_id,
            "status": (query.get("status") or ["new"])[0],
            "width": width,
            "height": height,
            "corners": corners,
            "updated": time.time(),
            "hasPage": False,
        }
        with _lock:
            with open(os.path.join(book_dir(book["id"]), f"raw-{page_id}.jpg"), "wb") as fh:
                fh.write(data)
            pages = book.setdefault("pages", [])
            if after:
                pos = next((i for i, p in enumerate(pages) if p["id"] == after), -1)
                pages.insert(pos + 1 if pos >= 0 else len(pages), page)
            else:
                pages.append(page)
            write_book(book)
        index = next(i for i, p in enumerate(book["pages"]) if p["id"] == page_id)
        return self.send_json({"page": public_page(book["id"], page, index)}, 201)

    def page_op(self, method: str, book: dict, page_id: str) -> None:
        pages = book.setdefault("pages", [])
        page = next((p for p in pages if p["id"] == page_id), None)
        if not page:
            return self.error(404, "page_missing")
        folders = book_dir(book["id"])

        if method == "DELETE":
            with _lock:
                pages.remove(page)
                for kind in ("raw", "page"):
                    path = os.path.join(folders, f"{kind}-{page_id}.jpg")
                    if os.path.exists(path):
                        os.remove(path)
                ocr_file = ocr_path(book["id"], page_id)
                if os.path.exists(ocr_file):
                    os.remove(ocr_file)
                write_book(book)
            return self.send_empty()

        if method == "PUT":
            data = self.body()
            query = parse_qs(urlparse(self.path).query)
            with _lock:
                if data:
                    with open(os.path.join(folders, f"page-{page_id}.jpg"), "wb") as fh:
                        fh.write(data)
                    page["hasPage"] = True
                    width, height = jpeg_size(data)
                    if width:
                        page["width"], page["height"] = width, height
                    # raw=1：连原图一起换掉（切双页后，这一页的原图就是切出来的那半张）
                    if (query.get("raw") or [""])[0] == "1":
                        with open(os.path.join(folders, f"raw-{page_id}.jpg"), "wb") as fh:
                            fh.write(data)
                    # 成图换了，旧的文字层坐标就对不上了，作废等重新识别
                    stale = ocr_path(book["id"], page_id)
                    if os.path.exists(stale):
                        os.remove(stale)
                    page.pop("ocr", None)
                status = (query.get("status") or [""])[0]
                if status in ("new", "done"):
                    page["status"] = status
                page["updated"] = time.time()
                write_book(book)
            index = next(i for i, p in enumerate(pages) if p["id"] == page_id)
            return self.send_json({"page": public_page(book["id"], page, index)})

        if method == "PATCH":
            data = self.json_body()
            with _lock:
                if isinstance(data.get("corners"), list) and len(data["corners"]) == 8:
                    page["corners"] = [float(v) for v in data["corners"]]
                if data.get("filter") in ("original", "enhance", "bw"):
                    page["filter"] = data["filter"]
                if isinstance(data.get("brightness"), (int, float)):
                    page["brightness"] = max(-100, min(100, int(data["brightness"])))
                rot = data.get("rotation")
                if isinstance(rot, int) and not isinstance(rot, bool) and rot in (0, 90, 180, 270):
                    page["rotation"] = rot
                if data.get("status") in ("new", "done"):
                    page["status"] = data["status"]
                page["updated"] = time.time()
                write_book(book)
            index = next(i for i, p in enumerate(pages) if p["id"] == page_id)
            return self.send_json({"page": public_page(book["id"], page, index)})

        return self.error(405, "method_not_allowed")

    def page_ocr(self, method: str, book: dict, page_id: str) -> None:
        """一页的文字层：读 / 存 / 删。识别在前端跑，服务端只负责落盘。"""
        pages = book.setdefault("pages", [])
        page = next((p for p in pages if p["id"] == page_id), None)
        if not page:
            return self.error(404, "page_missing")

        if method == "GET":
            data = read_ocr(book["id"], page_id)
            if not data:
                return self.error(404, "ocr_missing")
            return self.send_json({"ocr": data})

        if method == "DELETE":
            with _lock:
                path = ocr_path(book["id"], page_id)
                if os.path.exists(path):
                    os.remove(path)
                page.pop("ocr", None)
                write_book(book)
            return self.send_empty()

        if method == "POST":
            data = self.json_body()
            words = data.get("words")
            width = data.get("width")
            height = data.get("height")
            if not isinstance(words, list) or not isinstance(width, (int, float)) or not isinstance(height, (int, float)):
                return self.error(400, "ocr_bad_fields")
            if len(words) > 20000:
                return self.error(400, "ocr_too_many")
            clean = []
            for w in words:
                if not isinstance(w, dict) or not isinstance(w.get("text"), str):
                    continue
                clean.append(
                    {
                        "text": w["text"][:200],
                        "x": float(w.get("x", 0)),
                        "y": float(w.get("y", 0)),
                        "width": float(w.get("width", 0)),
                        "height": float(w.get("height", 0)),
                        "confidence": float(w.get("confidence", 1)),
                    }
                )
            payload = {
                "width": float(width),
                "height": float(height),
                "words": clean,
                "text": (data.get("text") if isinstance(data.get("text"), str) else "\n".join(w["text"] for w in clean))[:200000],
                "at": time.time(),
            }
            with _lock:
                write_ocr(book["id"], page_id, payload)
                page["ocr"] = {"at": payload["at"], "chars": len(payload["text"])}
                write_book(book)
            return self.send_json({"ok": True, "chars": len(payload["text"]), "words": len(clean)})

        return self.error(405, "method_not_allowed")

    def reorder(self, book: dict) -> None:
        data = self.json_body()
        ids = data.get("ids")
        if not isinstance(ids, list):
            return self.error(400, "ids_not_array")
        with _lock:
            pages = book.get("pages", [])
            by_id = {p["id"]: p for p in pages}
            ordered = [by_id[i] for i in ids if i in by_id]
            for p in pages:
                if p not in ordered:
                    ordered.append(p)
            book["pages"] = ordered
            write_book(book)
        return self.send_json({"book": public_book(book, detail=True)})

    # -------- 媒体

    def media(self, path: str) -> None:
        if not self.authed():
            return self.error(401, "login_required")
        parts = path.split("/")
        if len(parts) != 4:
            return self.error(404, "not_found")
        book_id, filename = parts[2], parts[3]
        if not re.fullmatch(r"[0-9a-f]{12}", book_id) or not re.fullmatch(r"(raw|page)-[0-9a-f]{12}\.jpg", filename):
            return self.error(404, "not_found")
        full = os.path.join(book_dir(book_id), filename)
        if not os.path.exists(full):
            return self.error(404, "not_found")
        return self.send_file(full, "image/jpeg")

    def send_file(self, full: str, content_type: str) -> None:
        size = os.path.getsize(full)
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        with open(full, "rb") as fh:
            shutil.copyfileobj(fh, self.wfile, 1 << 16)

    # -------- 静态站点

    def static(self, path: str) -> None:
        if path in ("/", ""):
            path = "/index.html"
        # 页面本身不拦：前端拿到 401 会自己显示登录框。数据（/api、/media）才拦。

        rel = os.path.normpath(path).lstrip("\\/")
        full = os.path.join(APP_DIR, rel)
        if not os.path.abspath(full).startswith(os.path.abspath(APP_DIR)):
            return self.error(403, "forbidden")
        if os.path.isdir(full):
            full = os.path.join(full, "index.html")
        if not os.path.exists(full):
            return self.error(404, "not_found")
        ext = os.path.splitext(full)[1].lower()
        content_type = MIME.get(ext, "application/octet-stream")
        # 前端改一版就该立刻生效，所以静态文件一律协商缓存
        size = os.path.getsize(full)
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        with open(full, "rb") as fh:
            shutil.copyfileobj(fh, self.wfile, 1 << 16)

    def redirect(self, location: str) -> None:
        self.send_response(302)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()


def lan_ip() -> str:
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except Exception:
        return "127.0.0.1"


def main() -> None:
    global PASSWORD

    parser = argparse.ArgumentParser(description="OpenScan2EBook server")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8443")))
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--plain", action="store_true", help="用 HTTP，仅供本机调试")
    parser.add_argument("--password", default=None, help="访问口令（默认读取 books/.access）")
    args = parser.parse_args()

    os.makedirs(BOOKS_DIR, exist_ok=True)
    PASSWORD = load_password(args.password)

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    httpd.daemon_threads = True

    scheme = "http"
    if not args.plain:
        cert = os.path.join(CERT_DIR, "dev-cert.pem")
        key = os.path.join(CERT_DIR, "dev-key.pem")
        if not (os.path.exists(cert) and os.path.exists(key)):
            print("缺少证书 / missing certificate: .certs/dev-cert.pem 与 dev-key.pem，或用 / or use --plain 启动")
            sys.exit(1)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        httpd.socket = context.wrap_socket(httpd.socket, server_side=True)
        scheme = "https"

    print(f"\n  OpenScan2EBook 已启动 / running")
    print(f"    本机 / local    {scheme}://127.0.0.1:{args.port}/")
    print(f"    局域网 / LAN    {scheme}://{lan_ip()}:{args.port}/")
    print(f"    数据 / data     {BOOKS_DIR}\n")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n  已停止 / stopped")


if __name__ == "__main__":
    main()