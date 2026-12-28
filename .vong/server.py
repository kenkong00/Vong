#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""vong 视频站 · 局域网本地视频网站（服务端）

零依赖（二维码为可选依赖）。功能：
  · 递归扫描视频目录，文件夹 = 分类，支持任意层级嵌套（懒加载）
  · HTTP Range 流式播放（拖动进度条不需要整段下载）
  · 播放进度服务端持久化（电脑 / 手机共用同一份进度）
  · 侧挂字幕（同名 .srt / .vtt）自动转 WebVTT
  · 音频（mp3 / flac / wav / m4a …）识别与流式播放
  · 3D 模型（fbx / glb / gltf / obj / stl / ply / blend）识别，前端 three.js 查看器预览
  · Blender .blend 由本机 Blender 无头转为 glb / 缩略图并缓存
  · 文本文件（txt / md / json / csv / 代码 …）识别与在线阅读，自动识别 GBK / UTF-8
  · PDF 文件识别与浏览器原生预览（支持 Range，iPad 可用）
  · 二维码 / 局域网地址，手机扫码即看

启动：python server.py [--port 8899] [--root 目录] [--open]
"""
from __future__ import annotations

import ctypes
import glob
import hashlib
import io
import json
import os
import queue
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import webbrowser
from ctypes import POINTER, byref, c_int, c_long, c_uint, c_void_p, wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(BASE, "web")
DATA = os.path.join(BASE, "data")
LIBS = os.path.join(BASE, "libs")
sys.path.insert(0, LIBS)

try:
    import segno  # 可选：二维码
except Exception:  # noqa: BLE001
    segno = None

VIDEO_EXTS = (".mp4", ".m4v", ".mov", ".webm", ".ogv", ".mkv", ".avi",
              ".wmv", ".flv", ".f4v", ".ts", ".m2ts", ".mts", ".mpg",
              ".mpeg", ".3gp", ".rmvb", ".rm", ".asf", ".vob")

IMAGE_EXTS = (".jpg", ".jpeg", ".jfif", ".png", ".webp", ".gif", ".bmp",
              ".avif", ".svg", ".tif", ".tiff")

AUDIO_EXTS = (".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".oga",
              ".opus", ".wma", ".aiff", ".aif")

# 能被前端 3D 查看器（three.js）打开的模型格式（.blend 由本机 Blender 转成 glb）
MODEL_EXTS = (".fbx", ".glb", ".gltf", ".obj", ".stl", ".ply", ".blend")

# 纯文本文件：右侧阅读器直接显示（.srt/.vtt 留给视频字幕，不单列）
TEXT_EXTS = (
    ".txt", ".text", ".md", ".markdown", ".log", ".json", ".jsonl", ".ndjson",
    ".csv", ".tsv", ".xml", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf",
    ".properties", ".env", ".nfo", ".gitignore", ".gitattributes", ".editorconfig",
    ".dockerfile", ".py", ".pyw", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
    ".html", ".htm", ".css", ".scss", ".less", ".sql", ".sh", ".bash", ".zsh",
    ".bat", ".cmd", ".ps1", ".java", ".kt", ".kts", ".swift", ".c", ".h",
    ".cpp", ".hpp", ".cc", ".hh", ".cs", ".go", ".rs", ".php", ".rb", ".lua",
    ".r", ".pl", ".dart", ".vue", ".svelte", ".gradle", ".cmake", ".makefile",
    ".rbw", ".tex", ".rst", ".adoc",
)
PDF_EXTS = (".pdf",)

MIME = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
    ".webm": "video/webm", ".ogv": "video/ogg", ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo", ".flv": "video/x-flv", ".f4v": "video/x-f4v",
    ".ts": "video/mp2t", ".m2ts": "video/mp2t", ".mts": "video/mp2t",
    ".mpg": "video/mpeg", ".mpeg": "video/mpeg", ".3gp": "video/3gpp",
    ".wmv": "video/x-ms-wmv", ".rmvb": "video/vnd.rn-realvideo",
    ".rm": "application/vnd.rn-realmedia", ".asf": "video/x-ms-asf",
    ".vob": "video/mpeg",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".jfif": "image/jpeg",
    ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif",
    ".bmp": "image/bmp", ".avif": "image/avif", ".svg": "image/svg+xml",
    ".tif": "image/tiff", ".tiff": "image/tiff",
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".flac": "audio/flac",
    ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg",
    ".oga": "audio/ogg", ".opus": "audio/ogg", ".wma": "audio/x-ms-wma",
    ".aiff": "audio/aiff", ".aif": "audio/aiff",
    ".fbx": "application/octet-stream", ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json", ".obj": "text/plain; charset=utf-8",
    ".stl": "model/stl", ".ply": "application/octet-stream",
    ".blend": "application/x-blender",
    ".pdf": "application/pdf",
    ".txt": "text/plain; charset=utf-8", ".text": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8", ".markdown": "text/markdown; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".jsonl": "application/x-ndjson",
    ".ndjson": "application/x-ndjson", ".csv": "text/csv; charset=utf-8",
    ".tsv": "text/tab-separated-values", ".xml": "application/xml; charset=utf-8",
    ".yaml": "text/yaml; charset=utf-8", ".yml": "text/yaml; charset=utf-8",
    ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".py": "text/x-python; charset=utf-8", ".log": "text/plain; charset=utf-8",
}

SKIP_DIRS = {".vong", "node_modules", "System Volume Information",
             "$RECYCLE.BIN", "RECYCLER", "recycler"}

CHUNK = 256 * 1024
TEXT_CHUNK = 256 * 1024          # 前端一次加载的文本字节数
TEXT_CHUNK_MAX = 2 * 1024 * 1024


def _sample_decodes(sample: bytes, enc: str) -> bool:
    """采样窗末尾可能恰好切在 UTF-8 / GB18030 多字节字符中间，退掉末 0~3 字节再试。"""
    for cut in range(4):
        try:
            sample[:len(sample) - cut if cut else None].decode(enc)
            return True
        except UnicodeDecodeError:
            continue
    return False


def _cjk_score(text: str) -> int:
    cjk = sum(1 for c in text[:4000]
              if "\u3400" <= c <= "\u9fff" or "\uf900" <= c <= "\ufaff")
    bad = text[:4000].count("\ufffd")
    ctrl = sum(1 for c in text[:4000] if ord(c) < 32 and c not in "\r\n\t\f\v")
    return cjk * 3 - bad * 12 - ctrl * 2


def detect_text_encoding(head: bytes) -> str:
    """Windows 中文 txt 常是 GBK/GB18030，先认 BOM，再按 UTF-8 → GB18030 试探，
    最后用中文字符密度打分，避免含少量坏字节的文件落到 latin-1 变乱码。"""
    if head.startswith(b"\xef\xbb\xbf"):
        return "utf-8-sig"
    if head.startswith((b"\xff\xfe", b"\xfe\xff")):
        return "utf-16"
    # 无 BOM 的 UTF-16：ASCII 文本的奇数/偶数字节几乎全是 0x00
    s = head[:4096]
    if len(s) >= 8:
        ev, od = s[0::2], s[1::2]
        if od.count(0) / len(od) > 0.6 and ev.count(0) / len(ev) < 0.05:
            return "utf-16le"
        if ev.count(0) / len(ev) > 0.6 and od.count(0) / len(od) < 0.05:
            return "utf-16be"
    if _sample_decodes(head, "utf-8"):
        return "utf-8"
    if _sample_decodes(head, "gb18030"):
        return "gb18030"
    # 文件里混了少量非法字节：按中文密度挑最合适的编码，而不是直接 latin-1
    best, best_score = "latin-1", -10 ** 9
    for enc in ("gb18030", "utf-8", "big5", "latin-1"):
        txt = head[:max(0, len(head) - 3)].decode(enc, errors="replace")
        sc = _cjk_score(txt)
        if sc > best_score:
            best, best_score = enc, sc
    return best


TEXT_ENC_ALIASES = {
    "auto": "", "utf8": "utf-8", "utf-8": "utf-8", "utf-8-sig": "utf-8-sig",
    "gbk": "gb18030", "gb2312": "gb18030", "gb18030": "gb18030",
    "big5": "big5", "cp950": "big5",
    "utf-16": "utf-16", "utf-16le": "utf-16le", "utf-16be": "utf-16be",
    "latin1": "latin-1", "latin-1": "latin-1",
}

COUNT_TTL = 25.0

_lock = threading.Lock()
_count_cache: dict[str, tuple[float, tuple[int, int, int, int, int, int]]] = {}


# ------------------------------------------------------------------ Blender .blend 转换
# three.js 读不了 .blend 二进制，交给本机 Blender 无头导成 glb / 渲染缩略图并缓存。
BLEND_CACHE = os.path.join(DATA, "blend_cache")
BLEND_BRIDGE = os.path.join(BASE, "blender_bridge.py")
BLEND_VER = "b2"
_blender_found: list[str] = []
_blend_locks: dict[str, threading.Lock] = {}
_blend_guard = threading.Lock()
_blend_sem = threading.Semaphore(2)   # 最多同时跑 2 个 Blender 进程
_blend_fail: set[str] = set()


def is_blend(name: str) -> bool:
    return os.path.splitext(name)[1].lower() == ".blend"


def find_blender() -> str:
    """自动定位本机 blender.exe（可用 config.json 的 blender 字段覆盖）。"""
    if _blender_found:
        return _blender_found[0]
    cands: list[str] = []
    try:
        c = load_config().get("blender")
        if c:
            cands.append(c)
    except Exception:  # noqa: BLE001
        pass
    cands.append(shutil.which("blender") or "")
    for drive in "CDEFGHIL":
        for pat in (rf"{drive}:\Program Files\Blender Foundation\Blender *\blender.exe",
                    rf"{drive}:\Blender *\blender.exe",
                    rf"{drive}:\Blender\blender.exe"):
            cands.extend(sorted(glob.glob(pat), reverse=True))
    for p in cands:
        if p and os.path.isfile(p):
            _blender_found.append(p)
            return p
    _blender_found.append("")
    return ""


def _blend_lock_for(key: str) -> threading.Lock:
    with _blend_guard:
        lk = _blend_locks.get(key)
        if lk is None:
            lk = _blend_locks[key] = threading.Lock()
            if len(_blend_locks) > 1000:
                _blend_locks.clear()
        return lk


def blend_asset(abs_path: str, mode: str) -> str:
    """把 .blend 转成 glb 或 jpg 缩略图，返回缓存文件路径（失败返回空串）。"""
    if mode not in ("glb", "thumb"):
        return ""
    blender = find_blender()
    if not blender or not os.path.isfile(abs_path) or not os.path.isfile(BLEND_BRIDGE):
        return ""
    try:
        st = os.stat(abs_path)
        sig = "%d|%d|%s|%s" % (st.st_size, int(st.st_mtime), abs_path, BLEND_VER)
    except OSError:
        return ""
    key = hashlib.md5(sig.encode("utf-8", "ignore")).hexdigest()
    out = os.path.join(BLEND_CACHE, key + (".glb" if mode == "glb" else ".jpg"))
    if os.path.exists(out) and os.path.getsize(out) > 200:
        return out
    fkey = key + "|" + mode
    if fkey in _blend_fail:
        return ""
    lk = _blend_lock_for(fkey)
    if not lk.acquire(blocking=False):
        lk.acquire()
        lk.release()
        return out if os.path.exists(out) and os.path.getsize(out) > 200 else ""
    try:
        if os.path.exists(out) and os.path.getsize(out) > 200:
            return out
        if not _blend_sem.acquire(timeout=30):
            return ""
        try:
            os.makedirs(BLEND_CACHE, exist_ok=True)
            # Blender 会按输出格式自动补扩展名，所以临时文件也必须以 .glb / .jpg 结尾
            tmp = os.path.splitext(out)[0] + ".part" + os.path.splitext(out)[1]
            env = os.environ.copy()
            env.update({"VONG_MODE": mode, "VONG_IN": abs_path, "VONG_OUT": tmp})
            r = subprocess.run(
                [blender, "-b", "--factory-startup", abs_path, "--python", BLEND_BRIDGE],
                env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                timeout=240, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            if r.returncode != 0 or not os.path.exists(tmp) or os.path.getsize(tmp) < 200:
                tail = (r.stdout + r.stderr).decode("utf-8", "replace")[-400:].strip()
                print("[blend] %s %s failed rc=%s: %s" %
                      (mode, os.path.basename(abs_path), r.returncode, tail.replace("\n", " | ")))
                _blend_fail.add(fkey)
                return ""
            os.replace(tmp, out)
            return out
        except Exception as exc:  # noqa: BLE001
            print("[blend] %s %s error: %r" % (mode, os.path.basename(abs_path), exc))
            _blend_fail.add(fkey)
            return ""
        finally:
            _blend_sem.release()
    finally:
        lk.release()


# ------------------------------------------------------------------ 封面缩略图
# 用 Windows Shell 的 IShellItemImageFactory 取视频首帧，再用 GDI+ 存成 jpg。
# 好处：浏览器完全不用解码视频，列表滑动不卡，手机也轻松。

THUMB_DIR = os.path.join(DATA, "thumbs")
THUMB_VER = "r3-ffmpeg"   # 换封面算法时必须改这里：缓存键和 ETag 都会随之变化
_thumb_locks: dict[str, threading.Lock] = {}
_thumb_guard = threading.Lock()
_thumb_sem = threading.Semaphore(4)     # 最多同时生成 4 张，别把磁盘打满


def _thumb_lock_for(key: str) -> threading.Lock:
    with _thumb_guard:
        lk = _thumb_locks.get(key)
        if lk is None:
            lk = _thumb_locks[key] = threading.Lock()
            if len(_thumb_locks) > 4000:
                _thumb_locks.clear()
        return lk

_ole32 = ctypes.WinDLL("ole32")
_shell32 = ctypes.WinDLL("shell32")
_gdi32 = ctypes.WinDLL("gdi32")
_gdiplus = ctypes.WinDLL("gdiplus")
_user32 = ctypes.WinDLL("user32")


class _GUID(ctypes.Structure):
    _fields_ = [("Data1", c_uint), ("Data2", ctypes.c_ushort),
                ("Data3", ctypes.c_ushort), ("Data4", ctypes.c_ubyte * 8)]


class _SIZE(ctypes.Structure):
    _fields_ = [("cx", c_long), ("cy", c_long)]


_IID_IMAGE_FACTORY = _GUID(0xbcc18b79, 0xba16, 0x442f,
                           (ctypes.c_ubyte * 8)(0x80, 0xc4, 0x8a, 0x59,
                                                0xc3, 0x0c, 0x46, 0x3b))
_CLSID_JPEG = _GUID(0x557cf401, 0x1a04, 0x11d3,
                    (ctypes.c_ubyte * 8)(0x9a, 0x73, 0x00, 0x00, 0xf8, 0x1e,
                                         0xf3, 0x2e))

_shell32.SHCreateItemFromParsingName.restype = c_long
_shell32.SHCreateItemFromParsingName.argtypes = [
    wintypes.LPCWSTR, c_void_p, POINTER(_GUID), POINTER(c_void_p)]
_GET_IMAGE = ctypes.WINFUNCTYPE(c_long, c_void_p, _SIZE, c_int,
                                POINTER(c_void_p))
_RELEASE = ctypes.WINFUNCTYPE(c_uint, c_void_p)

_gdiplus.GdipGetImageWidth.argtypes = [c_void_p, POINTER(c_uint)]
_gdiplus.GdipGetImageHeight.argtypes = [c_void_p, POINTER(c_uint)]
_gdiplus.GdipCreateBitmapFromFile.argtypes = [wintypes.LPCWSTR, POINTER(c_void_p)]
_gdiplus.GdipCreateBitmapFromFile.restype = c_long
_gdiplus.GdipDisposeImage.argtypes = [c_void_p]
_gdiplus.GdipCreateBitmapFromScan0.argtypes = [
    c_long, c_long, c_long, c_long, c_void_p, POINTER(c_void_p)]
_gdiplus.GdipGetImageGraphicsContext.argtypes = [c_void_p, POINTER(c_void_p)]
_gdiplus.GdipSetInterpolationMode.argtypes = [c_void_p, c_long]
_gdiplus.GdipDrawImageRectI.argtypes = [
    c_void_p, c_void_p, c_long, c_long, c_long, c_long]
_gdiplus.GdipDeleteGraphics.argtypes = [c_void_p]


class _GdiplusStartupInput(ctypes.Structure):
    _fields_ = [("GdiplusVersion", c_uint),
                ("DebugEventCallback", c_void_p),
                ("SuppressBackgroundThread", c_int),
                ("SuppressExternalCodecs", c_int)]


_gdip_token = c_uint(0)
_gdip_ready = False


def _gdip_init():
    global _gdip_ready
    if _gdip_ready:
        return True
    try:
        inp = _GdiplusStartupInput(1, None, 0, 0)
        if _gdiplus.GdiplusStartup(byref(_gdip_token), byref(inp), None) == 0:
            _gdip_ready = True
    except Exception:  # noqa: BLE001
        pass
    return _gdip_ready


def _shell_hbitmap(path: str, w: int, h: int):
    _ole32.CoInitialize(None)
    p = c_void_p()
    hr = _shell32.SHCreateItemFromParsingName(
        path, None, byref(_IID_IMAGE_FACTORY), byref(p))
    if hr != 0 or not p:
        raise OSError("no shell item 0x%08x" % (hr & 0xffffffff))
    vt = ctypes.cast(p, POINTER(POINTER(c_void_p))).contents
    try:
        hbm = c_void_p()
        hr2 = _GET_IMAGE(vt[3])(p, _SIZE(w, h), 0x09, byref(hbm))  # 缩略图
        if (hr2 != 0 or not hbm) and hr2 != 0:
            hr2 = _GET_IMAGE(vt[3])(p, _SIZE(w, h), 0x01, byref(hbm))
        if hr2 != 0 or not hbm:
            raise OSError("no thumb 0x%08x" % (hr2 & 0xffffffff))
        return hbm
    finally:
        _RELEASE(vt[2])(p)


def _save_jpeg(hbm, out_path: str, tw: int = 480, th: int = 480) -> bool:
    """把 HBITMAP 重画到 tw×th 的 jpg（非等比绘制，用来还原真实比例）。"""
    if not _gdip_init():
        return False
    bmp = c_void_p()
    dst = c_void_p()
    g = c_void_p()
    try:
        if _gdiplus.GdipCreateBitmapFromHBITMAP(hbm, None, byref(bmp)) != 0:
            return False
        sw, sh = c_uint(0), c_uint(0)
        _gdiplus.GdipGetImageWidth(bmp, byref(sw))
        _gdiplus.GdipGetImageHeight(bmp, byref(sh))
        tw, th = max(1, int(tw)), max(1, int(th))
        img = bmp
        if int(sw.value) != tw or int(sh.value) != th:
            if _gdiplus.GdipCreateBitmapFromScan0(tw, th, 0, 0x26200A, None,
                                                  byref(dst)) != 0:
                return False
            if _gdiplus.GdipGetImageGraphicsContext(dst, byref(g)) != 0:
                return False
            _gdiplus.GdipSetInterpolationMode(g, 7)  # 高质量三次插值
            if _gdiplus.GdipDrawImageRectI(g, bmp, 0, 0, tw, th) != 0:
                return False
            img = dst
        return _gdiplus.GdipSaveImageToFile(img, str(out_path),
                                            byref(_CLSID_JPEG), None) == 0
    finally:
        try:
            if g:
                _gdiplus.GdipDeleteGraphics(g)
            if dst:
                _gdiplus.GdipDisposeImage(dst)
            if bmp:
                _gdiplus.GdipDisposeImage(bmp)
        except Exception:  # noqa: BLE001
            pass
        _gdi32.DeleteObject(hbm)


def _load_gdi_image(path: str):
    """用 GDI+ 读一张图片，返回 (image, w, h)；失败返回 (None, 0, 0)。"""
    if not _gdip_init():
        return None, 0, 0
    img = c_void_p()
    try:
        if _gdiplus.GdipCreateBitmapFromFile(str(path), byref(img)) != 0 or not img:
            return None, 0, 0
        w, h = c_uint(0), c_uint(0)
        _gdiplus.GdipGetImageWidth(img, byref(w))
        _gdiplus.GdipGetImageHeight(img, byref(h))
        return img, int(w.value), int(h.value)
    except Exception:  # noqa: BLE001
        if img:
            try:
                _gdiplus.GdipDisposeImage(img)
            except Exception:  # noqa: BLE001
                pass
        return None, 0, 0


def _save_gdi_image(src, out_path: str, tw: int, th: int) -> bool:
    """把 GDI+ 图片按 tw×th 重画成 jpg。"""
    if not _gdip_init():
        return False
    dst = c_void_p()
    g = c_void_p()
    try:
        tw, th = max(1, int(tw)), max(1, int(th))
        if _gdiplus.GdipCreateBitmapFromScan0(tw, th, 0, 0x26200A, None,
                                              byref(dst)) != 0:
            return False
        if _gdiplus.GdipGetImageGraphicsContext(dst, byref(g)) != 0:
            return False
        _gdiplus.GdipSetInterpolationMode(g, 7)
        if _gdiplus.GdipDrawImageRectI(g, src, 0, 0, tw, th) != 0:
            return False
        return _gdiplus.GdipSaveImageToFile(dst, str(out_path),
                                            byref(_CLSID_JPEG), None) == 0
    finally:
        try:
            if g:
                _gdiplus.GdipDeleteGraphics(g)
            if dst:
                _gdiplus.GdipDisposeImage(dst)
        except Exception:  # noqa: BLE001
            pass


def _box_walk(f, start: int, end: int):
    """顺序遍历某个区段里的 mp4 box"""
    pos = start
    while pos + 8 <= end:
        f.seek(pos)
        hdr = f.read(8)
        if len(hdr) < 8:
            break
        size = int.from_bytes(hdr[0:4], "big")
        typ = hdr[4:8].decode("ascii", "ignore")
        if size == 1:
            size = int.from_bytes(f.read(8), "big")
        elif size == 0:
            size = end - pos
        if size < 8:
            break
        yield typ, pos, min(pos + size, end)
        pos += size


def mp4_dims(path: str):
    """读 mp4 里 tkhd 的显示尺寸（认 90° 旋转），失败返回 (0, 0)"""
    try:
        total = os.path.getsize(path)
        with open(path, "rb") as f:
            moov = None
            for typ, s, e in _box_walk(f, 0, total):
                if typ == "moov":
                    moov = (s, e)
                    break
            if not moov:
                return (0, 0)
            for typ, s, e in _box_walk(f, moov[0] + 8, moov[1]):
                if typ != "trak":
                    continue
                for t2, s2, e2 in _box_walk(f, s + 8, e):
                    if t2 != "tkhd":
                        continue
                    f.seek(s2 + 8)
                    body = f.read(min(120, e2 - s2 - 8))
                    if len(body) < 84 - 8:
                        continue
                    ver = body[0]
                    mo = 40 if ver == 0 else 48
                    if len(body) < mo + 44:
                        continue
                    a, b = (int.from_bytes(body[mo + i:mo + i + 4], "big",
                                           signed=True) for i in (0, 4))
                    c_, d = (int.from_bytes(body[mo + i:mo + i + 4], "big",
                                            signed=True) for i in (12, 16))
                    wo = 76 if ver == 0 else 88
                    w = int.from_bytes(body[wo:wo + 4], "big") >> 16
                    h = int.from_bytes(body[wo + 4:wo + 8], "big") >> 16
                    if not w or not h:
                        continue
                    if a == 0 and d == 0 and (b != 0 or c_ != 0):
                        w, h = h, w          # 竖屏存的横素材
                    return (w, h)
    except Exception:  # noqa: BLE001
        pass
    return (0, 0)


_FS_CACHE = {}
_FS_LOCK = threading.Lock()


def _fs_boxes(buf, start, end):
    """顺序遍历 buf 里的一段 box，返回 [(typ, body_start, box_end, hdr)]"""
    out, pos = [], start
    while pos + 8 <= end:
        size = int.from_bytes(buf[pos:pos + 4], "big")
        typ = buf[pos + 4:pos + 8].decode("ascii", "ignore")
        hdr = 8
        if size == 1:
            if pos + 16 > end:
                break
            size = int.from_bytes(buf[pos + 8:pos + 16], "big")
            hdr = 16
        elif size == 0:
            size = end - pos
        if size < hdr or pos + size > end:
            break
        out.append((typ, pos + hdr, pos + size, hdr))
        pos += size
    return out


def _fs_find(buf, path, start, end):
    """按 box 路径下钻，返回最内层 box 的 (body_start, box_end)"""
    s, e = start, end
    for name in path:
        hit = None
        for typ, bs, be, _h in _fs_boxes(buf, s, e):
            if typ == name:
                hit = (bs, be)
                break
        if not hit:
            return None
        s, e = hit
    return (s, e)


def _fs_shift_chunks(moov, delta):
    """把 moov 里 stco/co64 的 chunk 偏移整体平移 delta（moov 搬到头部后
    mdat 的绝对位置变了）。返回新 moov；偏移会溢出 32 位则返回 None。"""
    buf = bytearray(moov)
    for typ, s, e, h in _fs_boxes(buf, 8, len(buf)):
        if typ != "trak":
            continue
        stbl = _fs_find(buf, ["mdia", "minf", "stbl"], s, e)
        if not stbl:
            continue
        for t2, s2, e2, _h2 in _fs_boxes(buf, stbl[0], stbl[1]):
            if t2 not in ("stco", "co64"):
                continue
            n = int.from_bytes(buf[s2 + 4:s2 + 8], "big")
            width = 4 if t2 == "stco" else 8
            p = s2 + 8
            if p + n * width > e2:
                return None
            for _i in range(n):
                old = int.from_bytes(buf[p:p + width], "big")
                new = old + delta
                if new < 0 or new >= (1 << (8 * width)):
                    return None
                buf[p:p + width] = new.to_bytes(width, "big")
                p += width
    return bytes(buf)


def faststart_layout(path: str):
    """给“moov 在文件尾”的 mp4 造一个虚拟 faststart 布局。

    iPad/iPhone 的 Safari 遇到索引在尾部的 mp4 时，播放中要反复发 byte range
    去补索引和分片，解码管线容易被拖乱 —— 典型症状就是看着看着音画不同步，
    或者拖完进度就卡、刷新一下才恢复。这里在内存里把 moov 挪到文件开头
    （顺手修正 stco/co64 的偏移），对外当一个普通 faststart 文件流出去，
    磁盘上一个字节都不改。

    返回 {"size": 对外总长度, "segs": [(虚起, 虚止, 来源, 载荷)]}，
    来源 "f" = 原文件偏移，来源 "b" = 内存字节。已是 faststart 则返回 None。
    """
    try:
        st = os.stat(path)
    except OSError:
        return None
    sig = (st.st_size, st.st_mtime_ns)
    with _FS_LOCK:
        hit = _FS_CACHE.get(path)
        if hit and hit[0] == sig:
            return hit[1]
    layout = None
    try:
        with open(path, "rb") as f:
            tops = []
            pos = 0
            while pos + 8 <= st.st_size:
                f.seek(pos)
                hdr = f.read(16)
                if len(hdr) < 8:
                    break
                size = int.from_bytes(hdr[0:4], "big")
                typ = hdr[4:8].decode("ascii", "ignore")
                body = pos + 8
                if size == 1:
                    size = int.from_bytes(hdr[8:16], "big")
                    body = pos + 16
                elif size == 0:
                    size = st.st_size - pos
                if size < 8 or pos + size > st.st_size:
                    break
                tops.append((typ, pos, size, body))
                pos += size
            moov = next((x for x in tops if x[0] == "moov"), None)
            mdat = next((x for x in tops if x[0] == "mdat"), None)
            if moov and mdat and moov[1] > mdat[1]:
                f.seek(moov[1])
                mv = f.read(moov[2])
                before = [x for x in tops if x[1] < mdat[1] and x[0] != "moov"]
                after = [x for x in tops if x[1] > mdat[1] + mdat[2] and x[0] != "moov"]
                new_mdat = sum(x[2] for x in before) + len(mv)
                mv2 = _fs_shift_chunks(mv, new_mdat - mdat[1])
                if mv2 is not None:
                    segs, v = [], 0
                    for typ, off, size, _b in before:
                        segs.append((v, v + size - 1, "f", off))
                        v += size
                    segs.append((v, v + len(mv2) - 1, "b", mv2))
                    v += len(mv2)
                    segs.append((v, v + mdat[2] - 1, "f", mdat[1]))
                    v += mdat[2]
                    for typ, off, size, _b in after:
                        segs.append((v, v + size - 1, "f", off))
                        v += size
                    layout = {"size": v, "segs": segs}
    except Exception:  # noqa: BLE001
        layout = None
    with _FS_LOCK:
        if len(_FS_CACHE) > 64:
            _FS_CACHE.clear()
        _FS_CACHE[path] = (sig, layout)
    return layout


# ------------------------------------------------------------------ 兼容播放
# 浏览器只认自己的解码器：Safari 能硬解 H.264 / HEVC(hvc1)，Chrome 能解 H.264 /
# VP9 / AV1 但没有 HEVC。硬盘上那些「点了转圈放不出来」的，基本都是这条线卡住。
# 这里用自带的 ffmpeg 做两件事，并把结果缓存下来：
#   remux     —— 只换封装/标签（hev1→hvc1、mkv→mp4、音轨转 AAC），一两秒，无损；
#   transcode —— 真转码成 H.264 + AAC，画质压到 1080p 以内，首次慢、之后秒开。

FF_BIN = os.path.join(BASE, "bin", "ffmpeg")
CACHE_DIR = os.path.join(DATA, "cache")
CACHE_VER = "c1"

_ff_lock = threading.Lock()
_ff_cache = {"t": 0.0, "ffmpeg": "", "ffprobe": ""}


def _no_win():
    """Windows 上不弹黑框"""
    if os.name != "nt":
        return {}
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    return {"startupinfo": si, "creationflags": 0x08000000}


def ff_tools():
    with _ff_lock:
        if _ff_cache["t"] and time.time() - _ff_cache["t"] < 30:
            return _ff_cache["ffmpeg"], _ff_cache["ffprobe"]
    exe, probe = "", ""
    cands = []
    try:
        user = (load_config().get("ffmpeg") or "").strip()
        if user:
            cands.append(user)
    except Exception:  # noqa: BLE001
        pass
    for nm in ("ffmpeg.exe", "ffmpeg"):
        cands.append(os.path.join(FF_BIN, nm))
    w = shutil.which("ffmpeg")
    if w:
        cands.append(w)
    for c in cands:
        if c and os.path.isfile(c):
            exe = c
            break
    if exe:
        d = os.path.dirname(exe)
        for nm in ("ffprobe.exe", "ffprobe"):
            p = os.path.join(d, nm)
            if os.path.isfile(p):
                probe = p
                break
        if not probe:
            probe = shutil.which("ffprobe") or ""
    with _ff_lock:
        _ff_cache.update({"t": time.time(), "ffmpeg": exe, "ffprobe": probe})
    return exe, probe


_probe_lock = threading.Lock()
_probe_cache: dict[str, tuple] = {}


def probe_media(path: str) -> dict:
    """读容器和编码信息（带缓存）。字段：ok/dur/w/h/vcodec/vtag/pix/acodec/container"""
    try:
        st = os.stat(path)
    except OSError:
        return {"ok": False, "why": "文件不存在"}
    sig = (st.st_size, st.st_mtime_ns)
    with _probe_lock:
        hit = _probe_cache.get(path)
        if hit and hit[0] == sig:
            return hit[1]
    info: dict = {"ok": False, "why": "读不出视频信息"}
    _, fp = ff_tools()
    if fp:
        try:
            r = subprocess.run(
                [fp, "-v", "error", "-print_format", "json",
                 "-show_format", "-show_streams", path],
                capture_output=True, timeout=40, **_no_win())
            data = json.loads(r.stdout.decode("utf-8", "ignore") or "{}")
            streams = data.get("streams") or []
            v = next((s for s in streams if s.get("codec_type") == "video"), None)
            a = next((s for s in streams if s.get("codec_type") == "audio"), None)
            fmt = (data.get("format") or {})
            if not v:
                why = "没有视频轨"
                if not streams and not fmt.get("format_name"):
                    why = "缺少索引（文件多半没下载完整）"
                info = {"ok": False, "why": why}
            else:
                info = {
                    "ok": True,
                    "dur": float(fmt.get("duration") or 0),
                    "w": int(v.get("width") or 0),
                    "h": int(v.get("height") or 0),
                    "vcodec": v.get("codec_name") or "",
                    "vtag": v.get("codec_tag_string") or "",
                    "pix": v.get("pix_fmt") or "",
                    "acodec": (a or {}).get("codec_name") or "",
                    "container": fmt.get("format_name") or "",
                }
        except Exception as exc:  # noqa: BLE001
            info = {"ok": False, "why": "解析失败：" + str(exc)[:60]}
    else:
        # 没有 ffprobe 时退回纯 Python 的 mp4 解析
        info = _probe_mp4_fallback(path)
    with _probe_lock:
        if len(_probe_cache) > 4000:
            _probe_cache.clear()
        _probe_cache[path] = (sig, info)
    return info


def _probe_mp4_fallback(path: str) -> dict:
    """没有 ffprobe 的兜底：只认 mp4 家族"""
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            tops = []
            pos = 0
            while pos + 8 <= size:
                f.seek(pos)
                hdr = f.read(16)
                if len(hdr) < 8:
                    break
                sz = int.from_bytes(hdr[0:4], "big")
                typ = hdr[4:8].decode("ascii", "ignore")
                body = pos + 8
                if sz == 1:
                    sz = int.from_bytes(hdr[8:16], "big")
                    body = pos + 16
                elif sz == 0:
                    sz = size - pos
                if sz < 8:
                    break
                tops.append((typ, pos, sz, body))
                pos += sz
            moov = next((x for x in tops if x[0] == "moov"), None)
            if not moov:
                return {"ok": False, "why": "缺少索引（文件可能没下载完）"}
            f.seek(moov[1])
            mv = f.read(moov[2])
        v = ""
        for typ, s, e, h in _fs_boxes(mv, 8, len(mv)):
            if typ != "trak":
                continue
            st = _fs_find(mv, ["mdia", "minf", "stbl", "stsd"], s, e)
            hd = _fs_find(mv, ["mdia", "hdlr"], s, e)
            if not st:
                continue
            kind = mv[hd[0] + 8:hd[0] + 12].decode("latin1", "replace") if hd else ""
            if kind == "vide":
                v = mv[st[0] + 4:st[0] + 8].decode("latin1", "replace")
                break
        if not v:
            return {"ok": False, "why": "没有视频轨"}
        w, h2 = mp4_dims(path)
        return {"ok": True, "dur": 0, "w": w, "h": h2, "vcodec": "h264" if v in ("avc1", "avc3") else v,
                "vtag": v, "pix": "yuv420p", "acodec": "aac", "container": "mov,mp4"}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "why": "解析失败：" + str(exc)[:60]}


def ua_is_safari(ua: str) -> bool:
    u = (ua or "").lower()
    if any(k in u for k in ("chrome", "chromium", "edg/", "android", "firefox")):
        return False
    return any(k in u for k in ("safari", "iphone", "ipad", "macintosh", "applewebkit"))


def _client_can_decode(vcodec: str, pix: str, safari: bool,
                       caps: str = "") -> bool:
    """这个浏览器能不能直接解这个视频编码（caps 是前端自报的能力）"""
    ten = bool(re.search(r"10le|12le|16le|p010|p016", pix or ""))
    if ten:
        return False                       # 10bit H.264 / HEVC 网页端基本都不行
    c = (caps or "").lower()
    if vcodec == "h264":
        return True
    if vcodec == "hevc":
        return safari or "hevc" in c       # Safari 硬解，或浏览器自报能解 HEVC
    if vcodec == "av1":
        return (not safari) or "av1" in c  # Chrome 能解，Safari 只有新机型
    if vcodec in ("vp8", "vp9"):
        return not safari
    return False


def media_plan(path: str, ua: str, caps: str = "") -> dict:
    """给这个文件 + 这个浏览器，定一条播放路线"""
    info = probe_media(path)
    if not info.get("ok"):
        return {"ok": False, "plan": "broken", "why": info.get("why") or "无法解析",
                "vcodec": "", "acodec": "", "dur": 0}
    ext = os.path.splitext(path)[1].lower()
    v = (info.get("vcodec") or "").lower()
    a = (info.get("acodec") or "").lower()
    pix = info.get("pix") or ""
    safari = ua_is_safari(ua)
    mp4_family = ext in (".mp4", ".m4v", ".mov")
    tag = (info.get("vtag") or "").lower()

    ok_audio = a in ("", "aac", "mp3")
    # hvc1/hev1 这两种标签：hev1（参数集在码流里）兼容性差，统一重封装成 hvc1
    hevc_tag_ok = tag != "hev1"

    if (mp4_family and _client_can_decode(v, pix, safari, caps) and ok_audio
            and (v != "hevc" or hevc_tag_ok)):
        plan, mode = "direct", ""
    elif _client_can_decode(v, pix, safari, caps):
        plan, mode = "remux", "remux"      # 只换封装/标签，音轨必要时转 AAC
    else:
        plan, mode = "transcode", "transcode"
    key = cache_key(path, mode) if mode else ""
    ready = bool(key) and os.path.isfile(os.path.join(CACHE_DIR, key + ".mp4"))
    return {"ok": True, "plan": plan, "mode": mode, "key": key, "ready": ready,
            "dur": info.get("dur") or 0, "w": info.get("w") or 0,
            "h": info.get("h") or 0, "vcodec": v, "acodec": a,
            "pix": pix, "container": info.get("container") or ""}


def cache_key(path: str, mode: str) -> str:
    try:
        st = os.stat(path)
        sig = "%d|%d" % (st.st_size, int(st.st_mtime))
    except OSError:
        sig = "0|0"
    return hashlib.md5(("%s|%s|%s|%s" % (path, sig, mode, CACHE_VER))
                       .encode("utf-8", "ignore")).hexdigest()[:20]


def cached_path(path: str, mode: str) -> str:
    if mode not in ("remux", "transcode"):
        return ""
    out = os.path.join(CACHE_DIR, cache_key(path, mode) + ".mp4")
    try:
        if os.path.isfile(out) and os.path.getsize(out) > 2048:
            return out
    except OSError:
        pass
    return ""


# ---- 转码任务队列（单线程，别一次开一堆 ffmpeg 把机器拖死） ----
_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()
_job_q: "queue.Queue" = queue.Queue()
_worker_up = False


def _cache_limit():
    try:
        gb = float(load_config().get("cacheGB") or 24)
    except Exception:  # noqa: BLE001
        gb = 24.0
    return max(2.0, gb) * 1024 ** 3


def _prune_cache():
    try:
        files = [(os.path.join(CACHE_DIR, n), os.path.getmtime(os.path.join(CACHE_DIR, n)))
                 for n in os.listdir(CACHE_DIR) if n.endswith((".mp4", ".json"))]
    except OSError:
        return
    total = sum(os.path.getsize(p) for p, _ in files if os.path.isfile(p))
    if total <= _cache_limit():
        return
    for p, _t in sorted(files, key=lambda x: x[1]):
        if total <= _cache_limit():
            break
        try:
            sz = os.path.getsize(p)
            os.remove(p)
            total -= sz
        except OSError:
            pass


def _scale_filter(info: dict) -> str:
    """超过 1080p 的降到 1080p 以内，竖屏按长边算"""
    w = int(info.get("w") or 0)
    h = int(info.get("h") or 0)
    if not w or not h:
        return ""
    long_side, short_side = max(w, h), min(w, h)
    if long_side <= 1920 and short_side <= 1080:
        return ""
    k = min(1920.0 / long_side, 1080.0 / short_side)
    tw = max(2, int(round(w * k / 2)) * 2)
    th = max(2, int(round(h * k / 2)) * 2)
    return "scale=%d:%d" % (tw, th)


def _run_job(path: str, mode: str, key: str, dur: float):
    ff, _ = ff_tools()
    if not ff:
        raise RuntimeError("没找到 ffmpeg")
    os.makedirs(CACHE_DIR, exist_ok=True)
    info = probe_media(path)
    if not dur:
        dur = float(info.get("dur") or 0)
    tmp = os.path.join(CACHE_DIR, key + ".part.mp4")
    errf = os.path.join(CACHE_DIR, key + ".part.log")
    # 只给一半的核：转码时还要留出算力给正在播的那一路，避免看着看着就卡
    nt = max(2, (os.cpu_count() or 4) // 2)
    cmd = [ff, "-y", "-hide_banner", "-v", "error", "-nostdin", "-i", path,
           "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn", "-write_tmcd", "0",
           "-map_metadata", "-1"]
    if mode == "remux":
        cmd += ["-c:v", "copy"]
        v = (info.get("vcodec") or "").lower()
        if v == "hevc":
            cmd += ["-tag:v", "hvc1"]
        elif v == "av1":
            cmd += ["-tag:v", "av01"]
        if (info.get("acodec") or "").lower() in ("aac", "mp3"):
            cmd += ["-c:a", "copy"]
        else:
            cmd += ["-c:a", "aac", "-b:a", "192k", "-ac", "2"]
    else:
        cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21",
                "-threads", str(nt),
                "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-ac", "2"]
        vf = _scale_filter(info)
        if vf:
            cmd += ["-vf", vf]
    cmd += ["-movflags", "+faststart", "-max_muxing_queue_size", "2048",
            "-progress", "pipe:1", "-nostats", "-f", "mp4", tmp]
    with _jobs_lock:
        _jobs[key] = {**_jobs.get(key, {}), "state": "running", "pct": 0,
                      "mode": mode, "dur": dur}
    err = open(errf, "wb")
    try:
        opts = dict(_no_win())
        opts["creationflags"] = opts.get("creationflags", 0) | 0x00004000  # 低优先级，别抢播放的 CPU
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err, **opts)
        for raw in proc.stdout:
            line = raw.decode("utf-8", "ignore").strip()
            if line.startswith("out_time_us=") and dur > 0:
                try:
                    t = int(line.split("=", 1)[1]) / 1e6
                except ValueError:
                    continue
                pct = max(0, min(99, int(t / dur * 100)))
                with _jobs_lock:
                    j = _jobs.get(key)
                    if j and pct > j.get("pct", 0):
                        j["pct"] = pct
        code = proc.wait()
    finally:
        err.close()
    if code != 0:
        msg = ""
        try:
            with open(errf, "rb") as f:
                msg = f.read()[-400:].decode("utf-8", "ignore").strip()
        except OSError:
            pass
        raise RuntimeError(msg or ("ffmpeg 退出码 %d" % code))
    if not os.path.isfile(tmp) or os.path.getsize(tmp) < 2048:
        raise RuntimeError("输出为空")
    final = os.path.join(CACHE_DIR, key + ".mp4")
    os.replace(tmp, final)
    try:
        with open(os.path.join(CACHE_DIR, key + ".json"), "w", encoding="utf-8") as f:
            json.dump({"path": path, "mode": mode, "at": time.time(),
                       "dur": dur, "w": info.get("w"), "h": info.get("h")}, f)
    except OSError:
        pass
    try:
        os.remove(errf)
    except OSError:
        pass
    with _jobs_lock:
        _jobs[key] = {**_jobs.get(key, {}), "state": "done", "pct": 100}
    _prune_cache()


def _worker():
    while True:
        path, mode, key, dur = _job_q.get()
        try:
            _run_job(path, mode, key, dur)
        except Exception as exc:  # noqa: BLE001
            with _jobs_lock:
                _jobs[key] = {**_jobs.get(key, {}), "state": "error",
                              "err": str(exc)[:220]}
            try:
                os.remove(os.path.join(CACHE_DIR, key + ".part.mp4"))
            except OSError:
                pass
        finally:
            _job_q.task_done()


def _ensure_worker():
    global _worker_up
    with _jobs_lock:
        if _worker_up:
            return
        _worker_up = True
    threading.Thread(target=_worker, daemon=True).start()


def prepare(path: str, mode: str) -> dict:
    """排队（或直接返回已完成的）转码任务"""
    if mode not in ("remux", "transcode"):
        return {"state": "done", "pct": 100, "key": ""}
    if cached_path(path, mode):
        return {"state": "done", "pct": 100, "key": cache_key(path, mode)}
    key = cache_key(path, mode)
    info = probe_media(path)
    with _jobs_lock:
        j = _jobs.get(key)
        if j and j.get("state") in ("queued", "running"):
            return dict(j)
        _jobs[key] = {"state": "queued", "pct": 0, "key": key, "mode": mode,
                      "dur": info.get("dur") or 0}
    _ensure_worker()
    _job_q.put((path, mode, key, float(info.get("dur") or 0)))
    return {"state": "queued", "pct": 0, "key": key, "mode": mode}


def job_status(path: str, mode: str) -> dict:
    if mode not in ("remux", "transcode"):
        return {"state": "done", "pct": 100}
    if cached_path(path, mode):
        return {"state": "done", "pct": 100}
    key = cache_key(path, mode)
    with _jobs_lock:
        j = _jobs.get(key)
        if j:
            return dict(j)
    return {"state": "idle", "pct": 0, "key": key}


def cache_info() -> dict:
    try:
        names = os.listdir(CACHE_DIR)
    except OSError:
        return {"count": 0, "bytes": 0, "limit": _cache_limit()}
    total = 0
    n = 0
    for nm in names:
        if not nm.endswith(".mp4"):
            continue
        try:
            total += os.path.getsize(os.path.join(CACHE_DIR, nm))
            n += 1
        except OSError:
            pass
    return {"count": n, "bytes": total, "limit": _cache_limit()}


def clear_media_cache():
    try:
        names = os.listdir(CACHE_DIR)
    except OSError:
        return 0
    n = 0
    for nm in names:
        try:
            os.remove(os.path.join(CACHE_DIR, nm))
            n += 1
        except OSError:
            pass
    with _jobs_lock:
        _jobs.clear()
    return n


def _hbm_size(hbm):
    """HBITMAP 的宽高（用于判断系统给的是真画面还是"文件类型图标"）"""
    try:
        class _BMP(ctypes.Structure):
            _fields_ = [("bmType", c_long), ("bmWidth", c_long),
                        ("bmHeight", c_long), ("bmWidthBytes", c_long),
                        ("bmPlanes", ctypes.c_ushort),
                        ("bmBitsPixel", ctypes.c_ushort),
                        ("bmBits", c_void_p)]
        b = _BMP()
        if _gdi32.GetObjectW(hbm, ctypes.sizeof(_BMP), byref(b)):
            return int(b.bmWidth), int(b.bmHeight)
    except Exception:  # noqa: BLE001
        pass
    return 0, 0


def _ff_thumb(abs_path: str, out_path: str, tw: int, th: int) -> bool:
    """用自带的 ffmpeg 抽一帧当封面（HEVC/AV1 也能抽，不依赖系统解码器）"""
    ff, _ = ff_tools()
    if not ff:
        return False
    for ss in ("1", "0"):
        try:
            if os.path.exists(out_path):
                os.remove(out_path)
        except OSError:
            pass
        cmd = [ff, "-v", "error", "-nostdin", "-y", "-ss", ss, "-i", abs_path,
               "-frames:v", "1", "-an", "-sn", "-dn",
               "-vf", "scale=%d:%d" % (tw, th),
               "-pix_fmt", "yuv420p", "-q:v", "4", "-f", "image2", out_path]
        try:
            r = subprocess.run(cmd, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=25,
                               creationflags=0x08000000)
        except Exception:  # noqa: BLE001
            return False
        if (r.returncode == 0 and os.path.exists(out_path)
                and os.path.getsize(out_path) > 200):
            return True
    return False


def _thumb_key(abs_path: str, st=None) -> str:
    """封面缓存键：路径 + 大小 + 修改时间 + 算法版本"""
    try:
        st = st or os.stat(abs_path)
        sig = "%d|%d" % (st.st_size, int(st.st_mtime))
    except OSError:
        sig = "0|0"
    return hashlib.md5((abs_path + "|" + sig + "|" + THUMB_VER)
                       .encode("utf-8", "ignore")).hexdigest()


def make_thumb(abs_path: str) -> str:
    """给视频 / Blender 文件生成 jpg 封面，返回缓存文件路径（失败返回空串）。"""
    try:
        st = os.stat(abs_path)
    except OSError:
        return ""
    if is_blend(abs_path):
        return blend_asset(abs_path, "thumb")
    os.makedirs(THUMB_DIR, exist_ok=True)
    key = _thumb_key(abs_path, st)
    out = os.path.join(THUMB_DIR, key + ".jpg")
    if os.path.exists(out) and os.path.getsize(out) > 200:
        return out
    lk = _thumb_lock_for(out)
    if not lk.acquire(blocking=False):
        # 有别的线程在画，等它画完直接用
        lk.acquire()
        lk.release()
        return out if os.path.exists(out) else ""
    try:
        if os.path.exists(out) and os.path.getsize(out) > 200:
            return out
        tmp = out + ".tmp"
        if not _thumb_sem.acquire(timeout=20):
            return ""
        try:
            # 图片：GDI+ 直接按真实比例缩放，交给浏览器前先变小
            if is_image(abs_path):
                src, iw, ih = _load_gdi_image(abs_path)
                if src:
                    try:
                        iw, ih = iw or 1, ih or 1
                        k = 480.0 / max(iw, ih)
                        tw, th = max(1, round(iw * k)), max(1, round(ih * k))
                        if _save_gdi_image(src, tmp, tw, th):
                            os.replace(tmp, out)
                            return out
                    finally:
                        try:
                            _gdiplus.GdipDisposeImage(src)
                        except Exception:  # noqa: BLE001
                            pass
                # SVG / 特殊格式：问系统要一张缩略图
                try:
                    hbm = _shell_hbitmap(abs_path, 640, 640)
                    if _save_jpeg(hbm, tmp, 480, 480):
                        os.replace(tmp, out)
                        return out
                except Exception:  # noqa: BLE001
                    pass
                try:
                    if os.path.exists(tmp):
                        os.remove(tmp)
                except OSError:
                    pass
                return ""

            # 按视频真实比例出图：先拿一张大方形，再按显示尺寸重画回去，封面不压扁
            vw, vh = mp4_dims(abs_path)
            if not vw or not vh:
                pi = probe_media(abs_path)
                vw, vh = int(pi.get("w") or 0), int(pi.get("h") or 0)
            if not vw or not vh:
                vw, vh = 9, 16
            k = 480.0 / max(vw, vh)
            tw, th = max(1, round(vw * k)), max(1, round(vh * k))

            # 1) 先问系统要缩略图（最快，H.264 基本都行）；
            #    比例对不上说明它给的其实是"文件类型图标"，直接丢掉换 ffmpeg
            hbm = None
            try:
                hbm = _shell_hbitmap(abs_path, 640, 640)
                sw, sh = _hbm_size(hbm)
                wrong = False
                if sw and sh:
                    want = float(vw) / float(vh)
                    got = float(sw) / float(sh)
                    wrong = abs(got - want) > max(0.14, want * 0.16)
                if wrong:
                    _gdi32.DeleteObject(hbm)
                elif _save_jpeg(hbm, tmp, tw, th):
                    os.replace(tmp, out)
                    return out
                else:
                    _gdi32.DeleteObject(hbm)
            except Exception:  # noqa: BLE001
                if hbm:
                    try:
                        _gdi32.DeleteObject(hbm)
                    except Exception:  # noqa: BLE001
                        pass

            # 2) 系统画不出来（HEVC/AV1/没装解码器）就走 ffmpeg 抽帧
            if _ff_thumb(abs_path, tmp, tw, th):
                os.replace(tmp, out)
                return out
        except Exception:  # noqa: BLE001
            pass
        finally:
            _thumb_sem.release()
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except OSError:
            pass
        return ""
    finally:
        lk.release()


def find_first_media(path: str) -> str:
    """目录里（含子目录）第一个视频；没有视频就用第一张图片或 .blend，作为分类封面。"""
    first_pic = ""
    first_model = ""
    try:
        for dirpath, dirnames, files in os.walk(path):
            dirnames[:] = sorted([d for d in dirnames if not skip_dir(d)],
                                 key=natkey)
            for f in sorted(files, key=natkey):
                p = os.path.join(dirpath, f)
                if is_video(f):
                    return p
                if not first_pic and is_image(f):
                    first_pic = p
                if not first_model and is_blend(f):
                    first_model = p
    except Exception:  # noqa: BLE001
        pass
    return first_pic or first_model


def find_first_video(path: str) -> str:
    return find_first_media(path)


# ------------------------------------------------------------------ 配置
def load_config() -> dict:
    cfg_path = os.path.join(DATA, "config.json")
    cfg = {}
    try:
        with open(cfg_path, "r", encoding="utf-8") as f:
            cfg = json.load(f) or {}
    except Exception:  # noqa: BLE001
        cfg = {}
    cfg.setdefault("root", os.path.dirname(BASE))
    cfg.setdefault("port", 8899)
    return cfg


def save_config(cfg: dict):
    try:
        os.makedirs(DATA, exist_ok=True)
        tmp = os.path.join(DATA, "config.json.tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
        os.replace(tmp, os.path.join(DATA, "config.json"))
    except Exception:  # noqa: BLE001
        pass


def lan_ips() -> list[str]:
    """本机的局域网 IPv4（只留私网地址，去掉 VPN / 链路本地等噪音）。"""
    out: list[str] = []

    def private(ip: str) -> bool:
        if ip.startswith("10.") or ip.startswith("192.168."):
            return True
        if ip.startswith("172."):
            try:
                return 16 <= int(ip.split(".")[1]) <= 31
            except Exception:  # noqa: BLE001
                return False
        return False

    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.4)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if private(ip) and ip not in out:
            out.append(ip)
    except Exception:  # noqa: BLE001
        pass
    try:
        for item in socket.getaddrinfo(socket.gethostname(), None,
                                       socket.AF_INET):
            ip = item[4][0]
            if ip in out or not private(ip):
                continue
            out.append(ip)
    except Exception:  # noqa: BLE001
        pass

    def rank(ip: str) -> int:
        if ip.startswith("192.168."):
            return 0
        if ip.startswith("10."):
            return 1
        return 2

    return sorted(out, key=rank)


def human_size(n: int) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f}{unit}" if unit == "B" else f"{n:.1f}{unit}"
        n /= 1024.0
    return f"{n:.1f}GB"


def natkey(s: str):
    out = []
    for t in re.split(r"(\d+)", str(s)):
        if not t:
            continue
        out.append((0, int(t), "") if t.isdigit() else (1, 0, t.lower()))
    return out


def skip_dir(name: str) -> bool:
    return (not name) or name.startswith(".") or name.startswith("$") \
        or name in SKIP_DIRS


def is_video(name: str) -> bool:
    return os.path.splitext(name)[1].lower() in VIDEO_EXTS


def is_image(name: str) -> bool:
    return os.path.splitext(name)[1].lower() in IMAGE_EXTS


def is_audio(name: str) -> bool:
    return os.path.splitext(name)[1].lower() in AUDIO_EXTS


def is_model(name: str) -> bool:
    return os.path.splitext(name)[1].lower() in MODEL_EXTS


def is_pdf(name: str) -> bool:
    return os.path.splitext(name)[1].lower() in PDF_EXTS


def is_text(name: str) -> bool:
    return os.path.splitext(name)[1].lower() in TEXT_EXTS


def media_kind(name: str) -> str:
    if is_video(name):
        return "vid"
    if is_image(name):
        return "img"
    if is_audio(name):
        return "aud"
    if is_model(name):
        return "3d"
    if is_pdf(name):
        return "pdf"
    if is_text(name):
        return "txt"
    return ""


# ------------------------------------------------------------------ 路径
def mount_id(path: str) -> str:
    h = hashlib.sha1(os.path.normcase(os.path.abspath(path)).encode("utf-8", "ignore"))
    return h.hexdigest()[:8]


class Root:
    """站点根目录 + 若干额外挂载目录（可以跨盘符）。

    虚拟路径规则：
        ""                 → 站点根目录
        "黄果剧集/第01集"   → 站点根目录下的相对路径
        "@ab12cd34/剧集"    → 挂载目录（@ + mount id）下的路径
    """

    def __init__(self, path: str):
        self.mounts: list[dict] = []
        self.set(path)

    def set(self, path: str):
        self.path = os.path.abspath(path)
        self.name = os.path.basename(self.path.rstrip("\\/")) or self.path

    # ---- 挂载管理
    def set_mounts(self, mounts):
        out: list[dict] = []
        for m in mounts or []:
            try:
                p = os.path.abspath(str((m or {}).get("path") or ""))
            except Exception:  # noqa: BLE001
                continue
            if not p or os.path.normcase(p) == os.path.normcase(self.path):
                continue
            if not os.path.isdir(p):
                continue
            mid = str(m.get("id") or "").strip() or mount_id(p)
            if any(x["id"] == mid or os.path.normcase(x["path"]) == os.path.normcase(p)
                   for x in out):
                continue
            name = str(m.get("name") or "").strip() or \
                (os.path.basename(p.rstrip("\\/")) or p)
            out.append({"id": mid, "path": p, "name": name})
        self.mounts = out

    def mount(self, mid: str):
        for m in self.mounts:
            if m["id"] == mid:
                return m
        return None

    def split(self, rel: str):
        """虚拟路径 → (基准目录, 子路径片段, 挂载信息 or None)"""
        rel = urllib.parse.unquote(str(rel or "")).replace("\\", "/").strip("/")
        parts = [p for p in rel.split("/") if p and p not in (".", "..")]
        base, mount = self.path, None
        if parts and parts[0].startswith("@"):
            mount = self.mount(parts[0][1:])
            if mount is None:
                raise ValueError("目录不存在")
            base = mount["path"]
            parts = parts[1:]
        return base, parts, mount

    def resolve(self, rel: str) -> str:
        """虚拟路径 → 绝对路径，越界直接拒绝。"""
        base, parts, _mount = self.split(rel)
        p = os.path.abspath(os.path.join(base, *parts))
        if p == base:
            return p
        if not p.startswith(base + os.sep):
            raise ValueError("越界路径")
        return p

    def rel(self, abs_path: str) -> str:
        a = os.path.abspath(abs_path)
        for m in self.mounts:
            if a == m["path"]:
                return "@" + m["id"]
            if a.startswith(m["path"] + os.sep):
                sub = os.path.relpath(a, m["path"]).replace("\\", "/")
                return "@" + m["id"] + "/" + sub
        r = os.path.relpath(a, self.path)
        if r == ".":
            return ""
        return r.replace("\\", "/")


ROOT = Root(os.path.dirname(BASE))


def list_drives() -> list[dict]:
    out = []
    for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
        p = c + ":\\"
        try:
            if os.path.exists(p):
                out.append({"name": c + ":", "path": p})
        except OSError:
            continue
    return out


def browse_dir(path: str) -> dict:
    """给“选择文件夹”用：空路径返回盘符列表，否则返回该目录的子目录。"""
    raw = str(path or "").strip()
    if not raw:
        return {"path": "", "parent": None, "dirs": list_drives(), "drives": True,
                "self": {"videos": 0, "dirs": len(list_drives())}}
    p = os.path.abspath(raw)
    if not os.path.isdir(p):
        raise FileNotFoundError("目录不存在")
    dirs: list[dict] = []
    vcount = icount = acount = mcount = tcount = pcount = 0
    try:
        with os.scandir(p) as it:
            for e in it:
                try:
                    if e.is_dir(follow_symlinks=False):
                        if e.name.startswith("$") or e.name in (
                                "System Volume Information", "Recovery",
                                "Config.Msi", "Windows", "Windows.old"):
                            continue
                        dv, di, da, dm, dt, dp = count_media_flat(e.path)
                        dirs.append({"name": e.name, "path": e.path,
                                     "videos": dv, "images": di,
                                     "audios": da, "models": dm,
                                     "texts": dt, "pdfs": dp})
                    elif e.is_file(follow_symlinks=False):
                        if is_video(e.name):
                            vcount += 1
                        elif is_image(e.name):
                            icount += 1
                        elif is_audio(e.name):
                            acount += 1
                        elif is_model(e.name):
                            mcount += 1
                        elif is_pdf(e.name):
                            pcount += 1
                        elif is_text(e.name):
                            tcount += 1
                except OSError:
                    continue
    except OSError as exc:
        raise FileNotFoundError(str(exc))
    dirs.sort(key=lambda d: natkey(d["name"]))
    parent = None if os.path.dirname(p) == p else os.path.dirname(p)
    return {"path": p, "parent": parent, "dirs": dirs, "drives": False,
            "self": {"videos": vcount, "images": icount,
                     "audios": acount, "models": mcount,
                     "texts": tcount, "pdfs": pcount, "dirs": len(dirs)}}


def count_direct_videos(path: str) -> int:
    n = 0
    try:
        with os.scandir(path) as it:
            for e in it:
                try:
                    if e.is_file(follow_symlinks=False) and is_video(e.name):
                        n += 1
                except OSError:
                    continue
    except OSError:
        pass
    return n


# ------------------------------------------------------------------ 扫描
def count_media(path: str) -> tuple[int, int, int, int, int, int]:
    """目录下（含子目录）的视频/图片/音频/3D/文本/PDF 数。一次遍历同时算这六种。"""
    now = time.time()
    with _lock:
        hit = _count_cache.get(path)
        if hit and now - hit[0] < COUNT_TTL:
            return hit[1]
    nv = ni = na = nm = nt = np_ = 0
    try:
        for dirpath, dirnames, files in os.walk(path):
            dirnames[:] = [d for d in dirnames if not skip_dir(d)]
            for f in files:
                if is_video(f):
                    nv += 1
                elif is_image(f):
                    ni += 1
                elif is_audio(f):
                    na += 1
                elif is_model(f):
                    nm += 1
                elif is_pdf(f):
                    np_ += 1
                elif is_text(f):
                    nt += 1
            if nv + ni + na + nm + nt + np_ > 20000:
                break
    except Exception:  # noqa: BLE001
        pass
    with _lock:
        _count_cache[path] = (now, (nv, ni, na, nm, nt, np_))
    return nv, ni, na, nm, nt, np_


def count_videos(path: str) -> int:
    return count_media(path)[0]


def count_images(path: str) -> int:
    return count_media(path)[1]


def count_audios(path: str) -> int:
    return count_media(path)[2]


def count_models(path: str) -> int:
    return count_media(path)[3]


def count_texts(path: str) -> int:
    return count_media(path)[4]


def count_pdfs(path: str) -> int:
    return count_media(path)[5]


def count_media_flat(path: str) -> tuple[int, int, int, int, int, int]:
    """只数当前这一层的视频/图片/音频/3D/文本/PDF，给选择文件夹用。
    目录选择器如果对每个子目录都递归统计，遇到大目录会卡住几十秒。"""
    nv = ni = na = nm = nt = np_ = 0
    try:
        with os.scandir(path) as it:
            for e in it:
                try:
                    if not e.is_file(follow_symlinks=False):
                        continue
                except OSError:
                    continue
                if is_video(e.name):
                    nv += 1
                elif is_image(e.name):
                    ni += 1
                elif is_audio(e.name):
                    na += 1
                elif is_model(e.name):
                    nm += 1
                elif is_pdf(e.name):
                    np_ += 1
                elif is_text(e.name):
                    nt += 1
    except OSError:
        pass
    return nv, ni, na, nm, nt, np_


def clear_cache():
    with _lock:
        _count_cache.clear()


def has_subdir(path: str) -> bool:
    try:
        with os.scandir(path) as it:
            for e in it:
                try:
                    if e.is_dir(follow_symlinks=False) and not skip_dir(e.name):
                        return True
                except OSError:
                    continue
    except OSError:
        pass
    return False


def sidecar_sub(abs_path: str) -> str:
    stem = os.path.splitext(abs_path)[0]
    for ext in (".vtt", ".srt"):
        if os.path.exists(stem + ext):
            return stem + ext
    return ""


def list_dir(rel: str) -> dict:
    base, parts, mount = ROOT.split(rel)
    abs_dir = ROOT.resolve(rel)
    if not os.path.isdir(abs_dir):
        raise FileNotFoundError("目录不存在")
    dirs, videos, images, audios, models, texts, pdfs = [], [], [], [], [], [], []
    try:
        with os.scandir(abs_dir) as it:
            for e in it:
                try:
                    if e.is_dir(follow_symlinks=False):
                        if skip_dir(e.name):
                            continue
                        st = e.stat(follow_symlinks=False)
                        nv, ni, na, nm, nt, np_ = count_media(e.path)
                        dirs.append({
                            "name": e.name,
                            "path": ROOT.rel(e.path),
                            "count": nv,
                            "imgCount": ni,
                            "audioCount": na,
                            "modelCount": nm,
                            "textCount": nt,
                            "pdfCount": np_,
                            "subs": has_subdir(e.path),
                            "mtime": st.st_mtime,
                        })
                    elif e.is_file(follow_symlinks=False):
                        st = e.stat(follow_symlinks=False)
                        item = {
                            "name": e.name,
                            "path": ROOT.rel(e.path),
                            "size": int(st.st_size),
                            "sizeText": human_size(int(st.st_size)),
                            "mtime": st.st_mtime,
                            "ext": os.path.splitext(e.name)[1].lower(),
                        }
                        if is_video(e.name):
                            item["kind"] = "vid"
                            item["sub"] = bool(sidecar_sub(e.path))
                            videos.append(item)
                        elif is_image(e.name):
                            item["kind"] = "img"
                            images.append(item)
                        elif is_audio(e.name):
                            item["kind"] = "aud"
                            audios.append(item)
                        elif is_model(e.name):
                            item["kind"] = "3d"
                            models.append(item)
                        elif is_pdf(e.name):
                            item["kind"] = "pdf"
                            pdfs.append(item)
                        elif is_text(e.name):
                            item["kind"] = "txt"
                            texts.append(item)
                except OSError:
                    continue
    except OSError as exc:
        raise FileNotFoundError(str(exc))

    is_base_root = (mount is None) and not parts
    is_mount_root = (mount is not None) and not parts

    # 站点根目录：把挂载的额外目录也当成顶层文件夹列出来
    if is_base_root and ROOT.mounts:
        extra = []
        for m in ROOT.mounts:
            try:
                mv, mi, ma, mm, mt, mp_ = count_media(m["path"])
                extra.append({
                    "name": m["name"],
                    "path": "@" + m["id"],
                    "count": mv,
                    "imgCount": mi,
                    "audioCount": ma,
                    "modelCount": mm,
                    "textCount": mt,
                    "pdfCount": mp_,
                    "subs": has_subdir(m["path"]),
                    "mtime": 0,
                    "mount": True,
                    "realPath": m["path"],
                })
            except Exception:  # noqa: BLE001
                continue
        dirs = extra + dirs

    dirs.sort(key=lambda d: (0 if d.get("mount") else 1, natkey(d["name"])))
    videos.sort(key=lambda v: natkey(v["name"]))
    images.sort(key=lambda v: natkey(v["name"]))
    audios.sort(key=lambda v: natkey(v["name"]))
    models.sort(key=lambda v: natkey(v["name"]))
    texts.sort(key=lambda v: natkey(v["name"]))
    pdfs.sort(key=lambda v: natkey(v["name"]))

    crumbs = []
    if mount is not None:
        crumbs.append({"name": mount["name"], "path": "@" + mount["id"]})
        prefix = ["@" + mount["id"]]
    else:
        prefix = []
    for part in parts:
        prefix.append(part)
        crumbs.append({"name": part, "path": "/".join(prefix)})

    if is_base_root:
        name = ROOT.name
    elif is_mount_root:
        name = mount["name"]
    else:
        name = os.path.basename(abs_dir)

    return {
        "path": ROOT.rel(abs_dir),
        "name": name,
        "parent": None if (is_base_root or is_mount_root) else ROOT.rel(os.path.dirname(abs_dir)),
        "root": ROOT.name,
        "mount": mount["name"] if mount else None,
        "realPath": abs_dir if (is_base_root or is_mount_root) else None,
        "crumbs": crumbs,
        "dirs": dirs,
        "videos": videos,
        "images": images,
        "audios": audios,
        "models": models,
        "texts": texts,
        "pdfs": pdfs,
        "total": len(videos),
        "totalImages": len(images),
        "totalAudios": len(audios),
        "totalModels": len(models),
        "totalTexts": len(texts),
        "totalPdfs": len(pdfs),
    }


def flat_media(rel: str, kind: str = "") -> list[dict]:
    """某个目录下（含所有子目录）的全部视频 / 图片，自然序。kind: '' / 'vid' / 'img'"""
    abs_dir = ROOT.resolve(rel)
    out: list[dict] = []
    try:
        for dirpath, dirnames, files in os.walk(abs_dir):
            dirnames[:] = sorted([d for d in dirnames if not skip_dir(d)],
                                 key=natkey)
            rel_dir = ROOT.rel(dirpath)
            for f in sorted(files, key=natkey):
                k = media_kind(f)
                if not k or (kind and k != kind):
                    continue
                p = os.path.join(dirpath, f)
                try:
                    st = os.stat(p)
                except OSError:
                    continue
                out.append({
                    "name": f,
                    "path": f"{rel_dir}/{f}" if rel_dir else f,
                    "folder": os.path.basename(dirpath),
                    "size": int(st.st_size),
                    "sizeText": human_size(int(st.st_size)),
                    "mtime": st.st_mtime,
                    "ext": os.path.splitext(f)[1].lower(),
                    "kind": k,
                    "sub": bool(sidecar_sub(p)) if k == "vid" else False,
                })
    except Exception:  # noqa: BLE001
        pass
    return out


def flat_videos(rel: str) -> list[dict]:
    return flat_media(rel, "vid")


def next_folder_video(rel_video: str) -> dict | None:
    """当前视频所在文件夹播完后，接着播同级下一个文件夹的第一集。

    同级里没有视频的文件夹（空的、只有图片的）会自动跳过，一直往后找，
    直到找到有视频的文件夹；同级走到头返回 None。

    返回 flat_media 格式的视频项（path/name/folder/...），前端拿 path 直接 playPath。
    """
    try:
        abs_video = ROOT.resolve(rel_video)
    except (ValueError, OSError):
        return None
    if not os.path.isfile(abs_video):
        return None
    folder = os.path.dirname(abs_video)
    parent = os.path.dirname(folder)
    if not parent or parent == folder or not os.path.isdir(parent):
        return None
    try:
        dirs = []
        with os.scandir(parent) as it:
            for e in it:
                try:
                    if e.is_dir(follow_symlinks=False) and not skip_dir(e.name):
                        dirs.append(e.path)
                except OSError:  # noqa: BLE001
                    continue
    except OSError:  # noqa: BLE001
        return None
    dirs.sort(key=lambda p: natkey(os.path.basename(p)))
    norm = lambda p: os.path.normcase(os.path.abspath(p))  # noqa: E731
    try:
        cur = next(i for i, p in enumerate(dirs) if norm(p) == norm(folder))
    except StopIteration:
        return None
    for d in dirs[cur + 1:]:
        try:
            items = flat_media(ROOT.rel(d), "vid")
        except Exception:  # noqa: BLE001
            continue
        if items:
            return items[0]
    return None


def search_media(q: str, limit: int = 600) -> list[dict]:
    q = (q or "").strip().lower()
    if not q:
        return []
    out: list[dict] = []
    bases = [ROOT.path] + [m["path"] for m in ROOT.mounts]
    for base in bases:
        if len(out) >= limit:
            break
        for dirpath, dirnames, files in os.walk(base):
            dirnames[:] = [d for d in dirnames if not skip_dir(d)]
            try:
                rel_dir = ROOT.rel(dirpath)
            except Exception:  # noqa: BLE001
                continue
            hit_dir = q in os.path.basename(dirpath).lower()
            for f in files:
                k = media_kind(f)
                if not k:
                    continue
                if q not in f.lower() and not hit_dir:
                    continue
                try:
                    st = os.stat(os.path.join(dirpath, f))
                except OSError:
                    continue
                out.append({
                    "name": f,
                    "path": f"{rel_dir}/{f}" if rel_dir else f,
                    "folder": os.path.basename(dirpath),
                    "sizeText": human_size(int(st.st_size)),
                    "mtime": st.st_mtime,
                    "kind": k,
                })
                if len(out) >= limit:
                    break
    out.sort(key=lambda v: (-v["mtime"], natkey(v["name"])))
    return out


def search_videos(q: str, limit: int = 400) -> list[dict]:
    return [x for x in search_media(q, limit) if x.get("kind") == "vid"]


# ------------------------------------------------------------------ 进度
def progress_path() -> str:
    return os.path.join(DATA, "progress.json")


_pg_lock = threading.Lock()
_pg_cache: dict | None = None


def load_progress() -> dict:
    global _pg_cache
    with _pg_lock:
        if _pg_cache is not None:
            return _pg_cache
        try:
            with open(progress_path(), "r", encoding="utf-8") as f:
                data = json.load(f)
                _pg_cache = data.get("items", {}) if isinstance(data, dict) else {}
        except Exception:  # noqa: BLE001
            _pg_cache = {}
        return _pg_cache


def save_progress(items: dict):
    global _pg_cache
    with _pg_lock:
        _pg_cache = items
        try:
            os.makedirs(DATA, exist_ok=True)
            if len(items) > 6000:                     # 只留最近的 6000 条
                keep = sorted(items.items(), key=lambda kv: kv[1].get("at", 0),
                              reverse=True)[:5000]
                items = dict(keep)
                _pg_cache = items
            tmp = progress_path() + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"v": 1, "items": items}, f, ensure_ascii=False)
            os.replace(tmp, progress_path())
        except Exception:  # noqa: BLE001
            pass


def set_progress(rel: str, t: float, d: float, done: bool = False):
    rel = (rel or "").replace("\\", "/")
    items = load_progress()
    if not rel:
        return
    if done or (d and t / d > 0.965):
        items.pop(rel, None)                           # 看完即清除，下次从头
        save_progress(dict(items))
        return
    items[rel] = {"t": round(float(t), 2), "d": round(float(d), 2),
                  "at": time.time()}
    save_progress(dict(items))


def _media_under(path: str) -> tuple[list, list]:
    """目录下所有视频、图片、音频、3D 模型的绝对路径（递归，跳过程序目录）"""
    vids, pics = [], []
    for dirpath, dirnames, files in os.walk(path):
        dirnames[:] = [d for d in dirnames if not skip_dir(d)]
        for n in files:
            if is_video(n) or is_image(n) or is_audio(n) or is_model(n):
                vids.append(os.path.join(dirpath, n))
        if len(vids) > 20000:
            break
    return vids, pics


def delete_media(paths: list) -> dict:
    """删除选中的视频 / 图片 / 文件夹（只允许站点目录内的路径）

    - 文件：只接受视频或图片，连带删字幕、封面、转码缓存
    - 文件夹：整棵目录删掉（里面的媒体一起），封面和缓存一并清理
    """
    removed, failed, folders = [], [], []
    pg = load_progress()
    pg_dirty = False
    guard = {os.path.normcase(os.path.abspath(x)) for x in
             [ROOT.path] + [m["path"] for m in ROOT.mounts]}
    for rel in paths:
        rel = (rel or "").replace("\\", "/").strip("/")
        try:
            p = ROOT.resolve(rel)
        except ValueError:
            failed.append({"path": rel, "why": "路径不在站点目录内"})
            continue
        if not os.path.exists(p):
            failed.append({"path": rel, "why": "文件不存在"})
            continue

        # ---------- 文件夹 ----------
        if os.path.isdir(p):
            if os.path.normcase(p) in guard:
                failed.append({"path": rel, "why": "站点根目录 / 挂载目录不能整个删掉"})
                continue
            if any(part.lower() == ".vong" for part in rel.replace("\\", "/").split("/")):
                failed.append({"path": rel, "why": "程序目录不能删"})
                continue
            vids, pics = _media_under(p)
            cv, ci, ca, cm, ct, cp_ = count_media(p)
            thumbs, ckeys, sides = [], [], []
            for v in vids + pics:
                try:
                    thumbs.append(_thumb_key(v))
                except OSError:
                    pass
                if is_video(v):
                    ckeys.extend(cache_key(v, m) for m in ("remux", "transcode"))
                    sc = sidecar_sub(v)
                    if sc:
                        sides.append(sc)
            try:
                shutil.rmtree(p)
            except OSError as exc:
                failed.append({"path": rel, "why": "删不掉：%s" % exc})
                continue
            removed.append(rel)
            folders.append({"path": rel, "videos": cv, "images": ci,
                            "audios": ca, "models": cm, "texts": ct, "pdfs": cp_})
            for k in thumbs + sides:
                if not k:
                    continue
                try:
                    os.remove(k if os.path.isabs(k) else os.path.join(THUMB_DIR, k + ".jpg"))
                except OSError:
                    pass
            for k in ckeys:
                for ext in (".mp4", ".json"):
                    try:
                        os.remove(os.path.join(CACHE_DIR, k + ext))
                    except OSError:
                        pass
            prefix = rel + "/"
            for k in [x for x in pg if x == rel or x.startswith(prefix)]:
                pg.pop(k, None)
                pg_dirty = True
            continue

        # ---------- 单个媒体文件 ----------
        if not (is_video(p) or is_image(p) or is_audio(p) or is_model(p)
                or is_text(p) or is_pdf(p)):
            failed.append({"path": rel, "why": "不是支持的媒体、文本或 PDF 文件"})
            continue
        try:
            key = _thumb_key(p)                       # 先算封面键，删完就没了
        except OSError:
            key = ""
        keys = [cache_key(p, m) for m in ("remux", "transcode")] if is_video(p) else []
        side = sidecar_sub(p) if is_video(p) else ""
        try:
            os.remove(p)
        except OSError as exc:
            failed.append({"path": rel, "why": "删不掉：%s" % exc})
            continue
        removed.append(rel)
        junk = [side, os.path.join(THUMB_DIR, key + ".jpg") if key else ""]
        for k in keys:
            junk.append(os.path.join(CACHE_DIR, k + ".mp4"))
            junk.append(os.path.join(CACHE_DIR, k + ".json"))
        for extra in junk:
            if not extra:
                continue
            try:
                os.remove(extra)
            except OSError:
                pass
        if rel in pg:
            pg.pop(rel, None)
            pg_dirty = True
    if pg_dirty:
        save_progress(dict(pg))
    if removed:
        clear_cache()
    return {"removed": removed, "failed": failed, "folders": folders}


def delete_videos(paths: list) -> dict:
    return delete_media(paths)


def srt_to_vtt(text: str) -> str:
    text = text.replace("\ufeff", "").replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"^\d+\s*\n", "", text, flags=re.M)
    text = re.sub(r"(\d{2}:\d{2}:\d{2}),(\d{3})", r"\1.\2", text)
    return "WEBVTT\n\n" + text.strip() + "\n"


# ------------------------------------------------------------------ HTTP
class Handler(BaseHTTPRequestHandler):
    server_version = "vong/1.0"
    protocol_version = "HTTP/1.1"

    # ---------- 基础输出
    def _send(self, code: int, body: bytes = b"", ctype="text/plain; charset=utf-8",
              extra: dict | None = None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD" and body:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                self.close_connection = True

    def json(self, obj, code: int = 200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send(code, body, "application/json; charset=utf-8")

    def err(self, code: int, msg: str):
        self.json({"ok": False, "error": msg}, code)

    def log_message(self, fmt, *args):  # 安静点
        pass

    # ---------- 路由
    def do_HEAD(self):  # noqa: N802
        self.do_GET()

    def do_GET(self):  # noqa: N802
        try:
            u = urllib.parse.urlparse(self.path)
            q = urllib.parse.parse_qs(u.query)
            path = u.path
            if path in ("/", "/index.html"):
                return self.static("index.html")
            if path.startswith("/static/"):
                return self.static(path[len("/static/"):])
            if path == "/api/config":
                return self.api_config()
            if path == "/api/list":
                return self.json({"ok": True, **list_dir(self._q(q, "path"))})
            if path == "/api/flat":
                return self.json({"ok": True,
                                  "items": flat_videos(self._q(q, "path"))})
            if path == "/api/next-folder-video":
                return self.json({"ok": True,
                                  "item": next_folder_video(self._q(q, "path"))})
            if path == "/api/flatmedia":
                return self.json({"ok": True,
                                  "items": flat_media(self._q(q, "path"),
                                                      self._q(q, "kind"))})
            if path == "/api/progress":
                items = load_progress()
                return self.json({"ok": True, "items": items,
                                 "serverTime": time.time()})
            if path == "/api/home":
                return self.api_home()
            if path == "/api/search":
                return self.json({"ok": True,
                                  "items": search_media(self._q(q, "q"))})
            if path == "/api/browse":
                return self.json({"ok": True, **browse_dir(self._q(q, "path"))})
            if path == "/stream":
                return self.stream(self._q(q, "path"), self._q(q, "m"))
            if path == "/api/probe":
                return self.api_probe(self._q(q, "path"), self._q(q, "caps"))
            if path == "/api/prepare":
                return self.api_prepare_status(self._q(q, "path"), self._q(q, "m"))
            if path == "/api/cache":
                return self.json({"ok": True, **cache_info(),
                                  "ffmpeg": bool(ff_tools()[0])})
            if path == "/subtitle":
                return self.subtitle(self._q(q, "path"))
            if path == "/qr.png":
                return self.qr(self._q(q, "text"))
            if path == "/api/blend-glb":
                return self.api_blend_glb(self._q(q, "path"))
            if path == "/api/text":
                return self.api_text(self._q(q, "path"),
                                     int(self._q(q, "offset") or 0),
                                     int(self._q(q, "length") or TEXT_CHUNK),
                                     self._q(q, "enc"))
            if path == "/thumb":
                return self.thumb(self._q(q, "path"), self._q(q, "dir"))
            if path == "/img":
                return self.image(self._q(q, "path"))
            if path == "/favicon.ico":
                return self._send(204, b"")
            return self.err(404, "not found")
        except FileNotFoundError as exc:
            return self.err(404, str(exc))
        except ValueError as exc:
            return self.err(403, str(exc))
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except Exception as exc:  # noqa: BLE001
            try:
                self.err(500, repr(exc))
            except Exception:  # noqa: BLE001
                self.close_connection = True

    def do_POST(self):  # noqa: N802
        try:
            u = urllib.parse.urlparse(self.path)
            body = self._body()
            if u.path == "/api/progress":
                data = json.loads(body or b"{}")
                set_progress(data.get("path", ""), float(data.get("t", 0) or 0),
                             float(data.get("d", 0) or 0),
                             bool(data.get("done")))
                return self.json({"ok": True})
            if u.path == "/api/prepare":
                data = json.loads(body or b"{}")
                rel = str(data.get("path") or "")
                mode = str(data.get("mode") or "transcode")
                p = ROOT.resolve(rel)
                if not os.path.isfile(p):
                    return self.err(404, "文件不存在")
                return self.json({"ok": True, **prepare(p, mode)})
            if u.path == "/api/delete":
                data = json.loads(body or b"{}")
                paths = data.get("paths") or []
                if not isinstance(paths, list) or not paths:
                    return self.err(400, "没有要删除的文件")
                if len(paths) > 800:
                    return self.err(400, "一次最多删 800 个")
                return self.json({"ok": True, **delete_videos(paths)})
            if u.path == "/api/cache/clear":
                return self.json({"ok": True, "removed": clear_media_cache()})
            if u.path == "/api/progress/clear":
                rel = json.loads(body or b"{}").get("path", "")
                items = load_progress()
                if not rel:
                    items = {}
                else:
                    for k in list(items):
                        if k == rel or k.startswith(rel.rstrip("/") + "/"):
                            items.pop(k, None)
                save_progress(dict(items))
                return self.json({"ok": True})
            if u.path == "/api/root":
                data = json.loads(body or b"{}")
                new_root = str(data.get("root", "")) .strip()
                if not new_root or not os.path.isdir(new_root):
                    return self.err(400, "目录不存在")
                cfg = load_config()
                cfg["root"] = new_root
                save_config(cfg)
                ROOT.set(new_root)
                clear_cache()
                clear_media_cache()
                return self.json({"ok": True, "root": ROOT.path})
            if u.path == "/api/mounts":
                data = json.loads(body or b"{}")
                action = str(data.get("action") or "add")
                cfg = load_config()
                mounts = list(cfg.get("mounts") or [])
                if action == "add":
                    p = str(data.get("path") or "").strip()
                    if not p or not os.path.isdir(p):
                        return self.err(400, "目录不存在")
                    p = os.path.abspath(p)
                    if os.path.normcase(p) == os.path.normcase(ROOT.path):
                        return self.err(400, "这就是站点根目录，不需要再加")
                    if any(os.path.normcase(str(m.get("path") or "")) == os.path.normcase(p)
                           for m in mounts):
                        return self.err(400, "这个目录已经在列表里了")
                    mounts.append({
                        "id": mount_id(p),
                        "path": p,
                        "name": str(data.get("name") or "").strip() or
                                (os.path.basename(p.rstrip("\\/")) or p),
                    })
                elif action == "remove":
                    mid = str(data.get("id") or "")
                    mounts = [m for m in mounts if str(m.get("id") or "") != mid]
                elif action == "clear":
                    mounts = []
                elif action == "restore":
                    # 只把已失效的挂载剔除，用来清理坏路径
                    mounts = [m for m in mounts if os.path.isdir(str(m.get("path") or ""))]
                else:
                    return self.err(400, "未知操作")
                cfg["mounts"] = mounts
                save_config(cfg)
                ROOT.set_mounts(mounts)
                clear_cache()
                return self.json({"ok": True,
                                  "mounts": [{"id": m["id"], "name": m["name"],
                                              "path": m["path"]} for m in ROOT.mounts]})
            if u.path == "/api/rescan":
                clear_cache()
                return self.json({"ok": True})
            if u.path == "/api/reveal":
                rel = json.loads(body or b"{}").get("path", "")
                p = ROOT.resolve(rel)
                import subprocess
                try:
                    subprocess.Popen(["explorer", "/select,", p])
                except Exception:  # noqa: BLE001
                    subprocess.Popen(["explorer", os.path.dirname(p)])
                return self.json({"ok": True})
            if u.path == "/api/shutdown":
                threading.Timer(0.6, lambda: os._exit(0)).start()
                return self.json({"ok": True})
            return self.err(404, "not found")
        except Exception as exc:  # noqa: BLE001
            try:
                self.err(500, repr(exc))
            except Exception:  # noqa: BLE001
                pass

    # ---------- 工具
    @staticmethod
    def _q(q: dict, key: str) -> str:
        return q.get(key, [""])[0]

    def _body(self) -> bytes:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        return self.rfile.read(n) if n > 0 else b""

    def static(self, name: str):
        safe = name.replace("\\", "/").lstrip("/")
        if ".." in safe.split("/"):
            return self.err(403, "bad path")
        p = os.path.join(WEB, *safe.split("/"))
        if not os.path.isfile(p):
            return self.err(404, "not found")
        ext = os.path.splitext(p)[1].lower()
        ctype = {".html": "text/html; charset=utf-8",
                 ".css": "text/css; charset=utf-8",
                 ".js": "application/javascript; charset=utf-8",
                 ".svg": "image/svg+xml", ".png": "image/png",
                 ".ico": "image/x-icon", ".json": "application/json"}
        with open(p, "rb") as f:
            body = f.read()
        self._send(200, body, ctype.get(ext, "application/octet-stream"),
                   {"Cache-Control": "no-cache"})

    def api_config(self):
        cfg = load_config()
        port = self.server.server_address[1]
        ips = lan_ips()
        self.json({
            "ok": True,
            "root": ROOT.path,
            "rootName": ROOT.name,
            "mounts": [{"id": m["id"], "name": m["name"], "path": m["path"]}
                       for m in ROOT.mounts],
            "port": port,
            "lan": [f"http://{ip}:{port}" for ip in ips],
            "local": f"http://127.0.0.1:{port}",
            "host": socket.gethostname(),
            "qr": bool(segno),
            "version": "1.3",
            "ffmpeg": bool(ff_tools()[0]),
            "blender": bool(find_blender()),
        })

    def api_probe(self, rel: str, caps: str = ""):
        p = ROOT.resolve(rel)
        if not os.path.isfile(p):
            return self.err(404, "文件不存在")
        ua = self.headers.get("User-Agent") or ""
        info = media_plan(p, ua, caps or "")
        info["ok"] = info.get("ok", False)
        self.json({"ok": True, **info})

    def api_prepare_status(self, rel: str, mode: str):
        p = ROOT.resolve(rel)
        if not os.path.isfile(p):
            return self.err(404, "文件不存在")
        self.json({"ok": True, **job_status(p, mode)})

    def api_home(self):
        root_list = list_dir("")
        items = load_progress()
        recent = []
        for rel, v in sorted(items.items(), key=lambda kv: kv[1].get("at", 0),
                             reverse=True)[:24]:
            try:
                p = ROOT.resolve(rel)
            except ValueError:
                continue
            if not os.path.isfile(p):
                continue
            folder = os.path.basename(os.path.dirname(p)) or ROOT.name
            recent.append({"path": rel, "name": os.path.basename(p),
                           "folder": folder, "t": v.get("t", 0),
                           "d": v.get("d", 0)})
            if len(recent) >= 12:
                break
        newest = sorted(root_list["dirs"], key=lambda d: -d["mtime"])[:8]
        self.json({"ok": True, "root": ROOT.name, "dirs": root_list["dirs"],
                   "videos": root_list["videos"], "images": root_list["images"],
                   "audios": root_list["audios"], "models": root_list["models"],
                   "texts": root_list["texts"], "pdfs": root_list["pdfs"],
                   "recent": recent, "newest": newest})

    def api_text(self, rel: str, offset: int = 0, length: int = TEXT_CHUNK,
                 enc_hint: str = ""):
        """分段读取纯文本，自动识别 UTF-8 / UTF-16 / GB18030，也支持手动指定编码。"""
        p = ROOT.resolve(rel)
        if not os.path.isfile(p) or not is_text(p):
            return self.err(404, "文本文件不存在")
        hint = (enc_hint or "").strip().lower()
        if hint and hint != "auto":
            if hint not in TEXT_ENC_ALIASES:
                return self.err(400, "不支持的编码：" + hint)
            forced = TEXT_ENC_ALIASES[hint]
        else:
            forced = None
        try:
            size = os.path.getsize(p)
            off = max(0, min(size, int(offset)))
            n = max(0, min(TEXT_CHUNK_MAX, int(length)))
            with open(p, "rb") as f:
                head = f.read(min(size, 65536))
                enc = forced or detect_text_encoding(head)
                if enc == "utf-16":
                    off, n = 0, min(size, TEXT_CHUNK_MAX)
                f.seek(off)
                raw = f.read(n)
            # 分段边界可能切在多字节字符中间：开头丢掉续字节，并修正实际起始位置
            start = off
            multi = enc in ("utf-8", "utf-8-sig", "gb18030", "gbk", "big5")
            if off > 0 and multi:
                while raw and (raw[0] & 0xC0) == 0x80:
                    raw = raw[1:]
                    start += 1
            text = raw.decode(enc, errors="replace")
            if start == 0:
                text = text.lstrip("\ufeff")
            consumed = len(raw)
            if multi and start + consumed < size:
                # 末尾若剩半个多字节字符（最多 3 字节），退掉再解，避免把半个字留在下一段
                while text.endswith("\ufffd") and consumed > 0 and consumed <= 3:
                    consumed -= 1
                    text = raw[:consumed].decode(enc, errors="replace")
            return self.json({
                "ok": True, "path": rel, "encoding": enc,
                "size": size, "offset": start, "next": start + consumed,
                "more": (start + consumed) < size,
                "text": text,
            })
        except (ValueError, OSError) as exc:
            return self.err(500, "读取文本失败：" + str(exc))

    def stream(self, rel: str, mode: str = ""):
        p = ROOT.resolve(rel)
        if not os.path.isfile(p):
            return self.err(404, "文件不存在")
        # 有转码/重封装缓存就用缓存（缓存文件本身已是标准 faststart mp4）
        if mode in ("remux", "transcode"):
            cp = cached_path(p, mode)
            if cp:
                p = cp
        real = os.path.getsize(p)
        # 索引在尾部的 mp4 → 用虚拟 faststart 布局对外（Safari 更稳，见 faststart_layout）
        lay = None
        if os.path.splitext(p)[1].lower() in (".mp4", ".m4v", ".mov"):
            lay = faststart_layout(p)
        size = lay["size"] if lay else real
        ext = os.path.splitext(p)[1].lower()
        ctype = MIME.get(ext, "application/octet-stream")
        # 文本原文件用「新窗口打开」时，按实际编码声明 charset，避免 GBK 文件被当 UTF-8 显示乱码
        if ext in TEXT_EXTS:
            try:
                with open(p, "rb") as f:
                    enc = detect_text_encoding(f.read(65536))
                cmap = {"gb18030": "gb18030", "big5": "big5", "utf-16": "utf-16",
                        "utf-16le": "utf-16le", "utf-16be": "utf-16be",
                        "latin-1": "iso-8859-1"}
                ctype = ctype.split(";")[0].strip() + "; charset=" + cmap.get(enc, "utf-8")
            except OSError:
                pass
        etag = '"%x-%x-%x"' % (int(os.path.getmtime(p)), real,
                              1 if lay else 0)
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        rng = (self.headers.get("Range") or "").strip()
        start, end = 0, size - 1
        partial = False
        if rng.startswith("bytes="):
            spec = rng[6:].split(",")[0].strip()
            a, _, b = spec.partition("-")
            try:
                if a == "":
                    n = int(b)
                    start = max(0, size - n)
                else:
                    start = int(a)
                    end = int(b) if b else size - 1
                end = min(end, size - 1)
                if start > end or start >= size:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                partial = True
            except ValueError:
                start, end, partial = 0, size - 1, False
        length = end - start + 1
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Last-Modified",
                         self.date_time_string(int(os.path.getmtime(p))))
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            if lay is None:
                pos = start
                with open(p, "rb") as f:
                    f.seek(start)
                    while pos <= end:
                        n = min(CHUNK, end - pos + 1)
                        chunk = f.read(n)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        pos += len(chunk)
            else:
                pos = start
                with open(p, "rb") as f:
                    for vs, ve, kind, payload in lay["segs"]:
                        if ve < pos:
                            continue
                        if vs > end:
                            break
                        a = pos if pos > vs else vs
                        b = ve if ve < end else end
                        if kind == "b":
                            self.wfile.write(payload[a - vs:b - vs + 1])
                        else:
                            f.seek(payload + (a - vs))
                            left = b - a + 1
                            while left > 0:
                                chunk = f.read(min(CHUNK, left))
                                if not chunk:
                                    break
                                self.wfile.write(chunk)
                                left -= len(chunk)
                        pos = b + 1
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except Exception:  # noqa: BLE001
            self.close_connection = True

    def api_blend_glb(self, rel: str):
        """把 .blend 转成 glb 后交给 three.js GLTFLoader。"""
        p = ROOT.resolve(rel)
        if not os.path.isfile(p) or not is_blend(p):
            return self.err(404, "不是 Blender 文件")
        f = blend_asset(p, "glb")
        if not f:
            return self.err(500, "Blender 转换失败，请确认本机已安装 Blender")
        try:
            with open(f, "rb") as fh:
                body = fh.read()
        except OSError:
            return self.err(404, "读取转换结果失败")
        tag = os.path.basename(f).split(".")[0]
        self._send(200, body, "model/gltf-binary",
                   {"Cache-Control": "public, max-age=86400",
                    "ETag": f'"{tag}"'})

    def thumb(self, rel: str, is_dir: str):
        p = ROOT.resolve(rel)
        if is_dir in ("1", "true", "yes") or os.path.isdir(p):
            first = find_first_media(p) if os.path.isdir(p) else ""
            if not first:
                return self.err(404, "没有视频或图片")
            p = first
        if not os.path.isfile(p):
            return self.err(404, "文件不存在")
        # SVG 直接给浏览器，自己缩放不会糊
        if p.lower().endswith(".svg"):
            try:
                with open(p, "rb") as fh:
                    body = fh.read()
            except OSError:
                return self.err(404, "读取图片失败")
            return self._send(200, body, "image/svg+xml",
                              {"Cache-Control": "public, max-age=604800"})
        f = make_thumb(p)
        if not f:
            return self.err(404, "生成封面失败")
        tag = os.path.basename(f).split(".")[0]
        if self.headers.get("If-None-Match") == f'"{tag}"':
            self.send_response(304)
            self.send_header("ETag", f'"{tag}"')
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        try:
            with open(f, "rb") as fh:
                body = fh.read()
        except OSError:
            return self.err(404, "读取封面失败")
        self._send(200, body, "image/jpeg",
                   {"Cache-Control": "public, max-age=604800",
                    "ETag": f'"{tag}"'})

    def image(self, rel: str):
        """原图：灯箱 / 下载用。支持 ETag，浏览器缓存住再看就不重复读盘。"""
        p = ROOT.resolve(rel)
        if not os.path.isfile(p) or not is_image(p):
            return self.err(404, "图片不存在")
        try:
            st = os.stat(p)
        except OSError:
            return self.err(404, "图片不存在")
        size = int(st.st_size)
        etag = '"%x-%x"' % (int(st.st_mtime), size)
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        ctype = MIME.get(os.path.splitext(p)[1].lower(), "application/octet-stream")
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Last-Modified",
                         self.date_time_string(int(st.st_mtime)))
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            with open(p, "rb") as f:
                while True:
                    chunk = f.read(CHUNK)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except Exception:  # noqa: BLE001
            self.close_connection = True

    def subtitle(self, rel: str):
        p = ROOT.resolve(rel)
        if not os.path.isfile(p):
            return self.err(404, "文件不存在")
        side = sidecar_sub(p)
        if not side:
            return self.err(404, "没有字幕")
        with open(side, "r", encoding="utf-8", errors="ignore") as f:
            raw = f.read()
        if side.lower().endswith(".srt"):
            raw = srt_to_vtt(raw)
        self._send(200, raw.encode("utf-8"), "text/vtt; charset=utf-8")

    def qr(self, text: str):
        if not segno:
            return self.err(501, "二维码组件未安装")
        try:
            buf = io.BytesIO()
            segno.make(text, error="m").save(buf, kind="png", scale=7, border=2)
            self._send(200, buf.getvalue(), "image/png",
                       {"Cache-Control": "public, max-age=600"})
        except Exception as exc:  # noqa: BLE001
            self.err(500, f"二维码生成失败 {exc!r}")


def _alive_vong(port):
    """这个端口上是不是已经有一个 vong 服务在跑"""
    import urllib.request
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/api/config" % port,
                                    timeout=1.5) as r:
            d = json.loads(r.read().decode("utf-8"))
        return isinstance(d, dict) and "rootName" in d
    except Exception:
        return False


def _healthy_vong(port):
    """不只是接口活着，首页也得真能打开（防止“僵尸实例”占着端口）。"""
    import urllib.request
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/" % port, timeout=2.0) as r:
            body = r.read(2048)
            head = (r.headers.get("Content-Type") or "").lower()
        return r.status == 200 and b"<html" in body.lower() and "text/html" in head
    except Exception:
        return False


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--root", default="")
    ap.add_argument("--open", action="store_true")
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--force-new", action="store_true")
    ap.add_argument("--log-file", default="")
    args = ap.parse_args()

    # 后台启动时把输出写进日志文件（不再依赖控制台窗口还在不在）
    if args.log_file:
        try:
            os.makedirs(os.path.dirname(args.log_file), exist_ok=True)
            _lf = open(args.log_file, "a", encoding="utf-8", buffering=1)
            sys.stdout = _lf
            sys.stderr = _lf
        except Exception:
            pass

    cfg = load_config()
    root = args.root or cfg.get("root") or os.path.dirname(BASE)
    if not os.path.isdir(root):
        root = os.path.dirname(BASE)
    ROOT.set(root)
    ROOT.set_mounts(cfg.get("mounts") or [])
    cfg["root"] = ROOT.path

    port = args.port or int(cfg.get("port") or 8901)

    # 已经开着（而且首页真的能打开）就别再开一个，直接把浏览器指过去
    if not args.force_new and _alive_vong(port) and _healthy_vong(port):
        url = "http://127.0.0.1:%d" % port
        print("[vong] 服务已经在跑：%s" % url)
        for ip in lan_ips():
            print("[vong] 手机打开 : http://%s:%d" % (ip, port))
        if args.open and not args.no_browser:
            webbrowser.open(url)
        time.sleep(1.5)
        return

    # 只用这一个端口，绝不偷偷换端口（换端口会让浏览器指到别的地方，
    # 也会让第二个实例看起来“启动成功”其实在另一个端口上）
    try:
        httpd = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    except OSError as exc:
        print("[vong] 端口 %d 启动失败：%s" % (port, exc))
        print("[vong] 这个端口被别的程序占着，或者上一次的实例还没退干净。")
        print("[vong] 关掉占用它的程序（或用 启动视频站.bat 启动，会自动清理）后再试。")
        sys.exit(3)
    httpd.daemon_threads = True

    def _quiet(request, client_address):
        # 播放器拖动/关页面会主动断开连接，这类不算错误，别刷屏
        et = sys.exc_info()[0]
        if et and issubclass(et, (ConnectionResetError, ConnectionAbortedError,
                                  BrokenPipeError, TimeoutError)):
            return
        print("[vong] 连接异常: %r" % (et,))
    httpd.handle_error = _quiet

    cfg["port"] = port
    save_config(cfg)
    os.makedirs(DATA, exist_ok=True)

    print("[vong] 视频目录 : " + ROOT.path)
    print("[vong] 本机打开 : http://127.0.0.1:%d" % port)
    for ip in lan_ips():
        print("[vong] 手机打开 : http://%s:%d" % (ip, port))
    print("[vong] 关闭窗口 / Ctrl+C 停止")

    if args.open and not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(
            "http://127.0.0.1:%d" % port)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[vong] 已停止")


if __name__ == "__main__":
    main()
