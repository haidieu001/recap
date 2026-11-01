"""Backend FastAPI cho VoiceStudio (Hướng B: UI Electron/React).

Tái dùng toàn bộ `core/`. Chạy độc lập:
    python server.py            # mặc định cổng 8765
hoặc do Electron tự khởi động.

Việc dài (nhận dạng/dịch/đọc/ghép) chạy trong luồng nền, tiến trình đẩy về
frontend qua Server-Sent Events (SSE).
"""
from __future__ import annotations

import asyncio
import datetime
import io
import json
import os
import queue
import re
import sys
import tempfile
import threading
import time
import traceback
import uuid
from dataclasses import asdict
from pathlib import Path

import requests
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask

from core import tts
from core import downloader
from core import aistudio
from core import batch as _batch
from core.pipeline import Job, Prepared, prepare, synthesize
from core.subtitles import Segment

app = FastAPI(title="VoiceStudio API")

# CHỈ chấp nhận origin của vỏ app: tauri://localhost, http(s)://tauri.localhost
# (bản build Windows), http://localhost:<port> & http://127.0.0.1:<port> (Vite
# dev), "null"/file:// (Electron). Để "*" như trước = MỌI trang web người dùng
# mở đều fetch được /api/config và đọc sạch API key.
_ORIGIN_RE = (r"^(tauri://localhost|https?://tauri\.localhost"
              r"|https?://(localhost|127\.0\.0\.1)(:\d+)?"
              r"|file://.*|null)$")
app.add_middleware(
    CORSMiddleware, allow_origin_regex=_ORIGIN_RE,
    allow_methods=["*"], allow_headers=["*"],
)

# BẢO MẬT: token bí mật do vỏ Electron sinh & tiêm (env + preload). Khi có token,
# MỌI /api/* (trừ health) phải kèm token qua header 'X-VS-Token' hoặc '?token='.
# Ngăn trang web độc bất kỳ (confused deputy) đọc /api/media, /api/config… của
# server localhost. Chạy `python server.py` trực tiếp (không có env) => tắt kiểm
# tra, không ảnh hưởng dev/test.
_TOKEN = os.environ.get("VOICESTUDIO_TOKEN", "")


def _origin_ok(origin: str) -> bool:
    """Chỉ chấp nhận Origin của vỏ app (Tauri/Electron/Vite dev) hoặc request
    không phải từ trình duyệt (không có Origin). Chặn trang web ngoài đọc
    /api/config, /api/media… của server localhost."""
    o = (origin or "").strip().lower()
    return (not o or o == "null" or o.startswith("file://")
            or o in ("tauri://localhost", "http://tauri.localhost",
                     "https://tauri.localhost")
            or re.match(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$", o)
            is not None)


@app.middleware("http")
async def _require_token(request, call_next):
    path = request.url.path
    if (request.method != "OPTIONS" and path.startswith("/api/")
            and path != "/api/health"):
        from starlette.responses import JSONResponse
        # (a) chặn trang web ngoài (confused deputy) — kể cả khi chạy dev
        #     không token.
        if not _origin_ok(request.headers.get("origin", "")):
            return JSONResponse({"detail": "forbidden origin"}, status_code=403)
        # (b) có token (vỏ app sinh & tiêm) thì mọi request phải kèm đúng token
        #     qua header 'X-VS-Token' hoặc '?token=' (EventSource không đặt
        #     được header nên phải hỗ trợ query).
        if _TOKEN:
            tok = (request.headers.get("x-vs-token")
                   or request.query_params.get("token"))
            if tok != _TOKEN:
                return JSONResponse({"detail": "unauthorized"}, status_code=403)
    return await call_next(request)


CONFIG_PATH = Path.home() / ".voicestudio.json"
# Bảo vệ TRỌN chu trình đọc→sửa→ghi config (nhiều thread cùng lưu từng phần:
# /api/config, preset, concurrency, scheduler) — tránh lost update.
_CFG_LOCK = threading.Lock()

# ---------- Quản lý job nền ----------

class JobState:
    def __init__(self):
        self.q: queue.Queue = queue.Queue()
        self.result = None
        self.error: str | None = None
        self.done = False
        self.done_at: float | None = None   # mốc xong — janitor dọn theo TTL
        self.started_at: float = time.time()

JOBS: dict[str, JobState] = {}


def _run_bg(job_id: str, fn):
    st = JOBS[job_id]

    def progress(msg: str):
        # chặn phình RAM khi không có client SSE nào đọc: quá 2000 message
        # thì bỏ message CŨ nhất (job dài đẩy hàng vạn dòng tiến trình ffmpeg).
        if st.q.qsize() > 2000:
            try:
                st.q.get_nowait()
            except queue.Empty:
                pass
        st.q.put({"type": "progress", "message": msg})

    def worker():
        try:
            st.result = fn(progress)
        except Exception as e:  # noqa: BLE001
            st.error = f"{e}"
            st.q.put({"type": "error", "message": str(e),
                      "trace": traceback.format_exc()})
        finally:
            st.done = True
            st.done_at = time.time()
            st.q.put({"type": "done"})

    threading.Thread(target=worker, daemon=True).start()


# Job xong được GIỮ LẠI một thời gian (client F5 mở lại /api/events vẫn nhận
# được kết quả) rồi mới purge — thay cho việc pop ngay khi stream đóng (làm
# mất kết quả khi client ngắt giữa chừng). Job chưa xong không bao giờ purge.
_JOB_TTL = 30 * 60
# Job chạy quá lâu thường là network/model/subprocess bị kẹt; dọn state để
# registry không phình vô hạn. Không kill worker ở đây vì worker có thể đang
# nằm trong native code; chỉ bỏ state sau khi đã kết thúc mới an toàn.
_JOB_MAX_AGE = 6 * 60 * 60


def _jobs_janitor():
    while True:
        time.sleep(60)
        now = time.time()
        for jid, st in list(JOBS.items()):
            if st.done and st.done_at and now - st.done_at > _JOB_TTL:
                JOBS.pop(jid, None)
            elif not st.done and getattr(st, "started_at", 0) and now - st.started_at > _JOB_MAX_AGE:
                # Không thể hủy an toàn native worker từ janitor. Đánh dấu lỗi
                # và giữ state tới TTL để SSE hiện tại nhận được kết quả.
                st.error = "Job vượt quá thời gian tối đa (6 giờ)."
                st.done = True
                st.done_at = now
                try:
                    st.q.put_nowait({"type": "error", "message": st.error})
                    st.q.put_nowait({"type": "done"})
                except Exception:
                    pass
        # Worker native nếu còn sống sẽ tự kết thúc; state đã được đánh dấu done.


threading.Thread(target=_jobs_janitor, daemon=True).start()


# ---------- (De)serialize ----------

def seg_to_dict(s: Segment) -> dict:
    return {"start": s.start, "end": s.end, "text": s.text,
            "translated": s.translated, "speaker": s.speaker}


def prepared_to_dict(p: Prepared) -> dict:
    return {"kind": p.kind, "total": p.total, "text": p.text,
            "edit_translated": p.edit_translated, "source_lang": p.source_lang,
            "segments": [seg_to_dict(s) for s in p.segments]}


def dict_to_prepared(d: dict) -> Prepared:
    segs = [Segment(start=x["start"], end=x["end"], text=x.get("text", ""),
                    translated=x.get("translated", ""),
                    speaker=x.get("speaker", ""))
            for x in d.get("segments", [])]
    return Prepared(kind=d["kind"], total=d["total"], text=d.get("text", ""),
                    segments=segs, edit_translated=d.get("edit_translated", False),
                    source_lang=d.get("source_lang", ""))


def dict_to_job(d: dict) -> Job:
    allowed = Job.__dataclass_fields__.keys()
    return Job(**{k: v for k, v in d.items() if k in allowed})


# ---------- Models ----------

class PreviewReq(BaseModel):
    provider: str = "edge"
    voice: str = ""
    rate: str = "+0%"
    api_key: str | None = None
    text: str = "Xin chào, đây là giọng đọc thử của VoiceStudio."


# ---------- Endpoints ----------

@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/media")
def api_media(path: str, request: Request):
    """Phục vụ file video/audio local cho <video> preview (FileResponse hỗ trợ
    HTTP Range nên tua/seek mượt). Chỉ đọc, kiểm tra file tồn tại."""
    if not _origin_ok(request.headers.get("origin", "")):
        raise HTTPException(403, "Origin không được phép.")
    if not path or not os.path.isfile(path):
        raise HTTPException(404, "Không tìm thấy file.")
    return FileResponse(path)


def _labeled(ids, labels=None):
    labels = labels or {}
    return [{"id": i, "label": labels.get(i, i)} for i in ids]


@app.get("/api/voices")
def voices(provider: str = "edge", lang: str = ""):
    """lang: mã ngôn ngữ ĐÍCH (vi/en/zh/ja…) — lọc giọng cho khớp lời sẽ đọc.
    Rỗng = không lọc (trả tất cả)."""
    if provider == "edge":
        try:
            ids = tts.EdgeTTS.list_voices(lang)
        except Exception:
            ids = list(tts.EDGE_VI_VOICES.values()) if lang in ("", "vi") else []
        return {"voices": _labeled(ids)}
    if provider == "kokoro":
        return {"voices": _labeled(tts.kokoro_voices_for(lang), tts.KOKORO_VI_LABELS)}
    if provider == "vixtts":
        return {"voices": _labeled(tts.list_vixtts_refs(), tts.VIXTTS_LABELS)}
    if provider == "openai":
        return {"voices": _labeled(["alloy", "echo", "fable", "onyx", "nova", "shimmer"])}
    if provider == "elevenlabs":
        cfg = get_config()
        key = (cfg.get("elevenlabs_key") or "").strip()
        ids = tts.list_elevenlabs_voices(key)
        return {"voices": _labeled(ids, tts.ELEVENLABS_LABELS)}
    if provider == "minimax":
        ids = tts.list_minimax_voices()
        return {"voices": _labeled(ids, tts.MINIMAX_LABELS)}
    return {"voices": []}


# ---------- Voice Pro (No-API Engine D:\2026\VOICE) ----------

@app.get("/api/voicepro/status")
def voicepro_status():
    """Trạng thái dịch vụ Voice Pro (ElevenLabs / MiniMax No-API).

    CHỈ hỏi thăm, KHÔNG khởi động: UI poll endpoint này 3 giây/lần ở hai panel,
    nếu để nó spawn thì mỗi vòng poll lại đẻ thêm một python app.py + cửa sổ
    Camoufox khi dịch vụ khởi động chậm. Việc khởi động do các endpoint hành
    động (captcha/start, minimax/start) và lúc tạo giọng lo."""
    running = tts.voice_pro_running()
    data = {
        "installed": tts.VOICE_PRO_DIR.exists(),
        "dir": str(tts.VOICE_PRO_DIR),
        "url": tts.VOICE_PRO_URL,
        "running": running,
        "captcha": {},
        "minimax_scraper": {},
    }
    if running:
        try:
            r = requests.get(f"{tts.VOICE_PRO_URL}/api/status", timeout=1.5)
            if r.status_code == 200:
                s = r.json()
                data["captcha"] = s.get("captcha", {})
                data["minimax_scraper"] = s.get("minimax_scraper", {})
                data["api_key"] = s.get("api_key", {})
                data["minimax_api_key"] = s.get("minimax_api_key", {})
        except Exception:
            pass
    return data


@app.post("/api/voicepro/captcha/start")
def voicepro_captcha_start():
    """Kích hoạt giải hCaptcha tự động để lấy token ElevenLabs No-API."""
    if not tts._ensure_voice_pro_service(timeout=3.0):
        raise HTTPException(503, "Không thể kết nối dịch vụ Voice Pro.")
    try:
        # A user-initiated authentication must always be visible so they can
        # complete sign-in. Background/headless runs are reserved for automatic
        # token refresh after a verified profile already exists.
        r = requests.post(
            f"{tts.VOICE_PRO_URL}/api/captcha/start",
            json={"headless": False},
            timeout=5.0,
        )
        return r.json() if r.status_code == 200 else {"ok": False, "error": r.text}
    except Exception as e:
        raise HTTPException(500, f"Lỗi khi bắt đầu giải Captcha: {e}")


@app.post("/api/voicepro/minimax/start")
def voicepro_minimax_start():
    """Kích hoạt cửa sổ đăng nhập MiniMax Web để lấy session cookie No-API."""
    if not tts._ensure_voice_pro_service(timeout=3.0):
        raise HTTPException(503, "Không thể kết nối dịch vụ Voice Pro.")
    try:
        r = requests.post(f"{tts.VOICE_PRO_URL}/api/minimax_scraper/start", timeout=5.0)
        return r.json() if r.status_code == 200 else {"ok": False, "error": r.text}
    except Exception as e:
        raise HTTPException(500, f"Lỗi khi mở đăng nhập MiniMax: {e}")



@app.get("/api/config")
def get_config():
    if CONFIG_PATH.exists():
        try:
            return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


@app.post("/api/config")
def set_config(cfg: dict):
    # MERGE vào cấu hình cũ (lưu từng phần không xoá phần khác: keys, ai_channel…)
    # Đọc→sửa→ghi TRỌN trong _CFG_LOCK + ghi nguyên tử (xem _cfg_write).
    with _CFG_LOCK:
        existing = _cfg_read()
        existing.update(cfg or {})
        _cfg_write(existing)
    return {"ok": True}


@app.post("/api/preview")
def preview(req: PreviewReq):
    prov = tts.get_provider(req.provider)
    cfg = get_config()
    fd, mp3 = tempfile.mkstemp(suffix=".mp3", prefix="vs_prev_")
    os.close(fd)
    kw: dict = {}
    if req.provider == "edge":
        kw.update(voice=req.voice or tts.DEFAULT_EDGE_VOICE, rate=req.rate)
    elif req.provider == "kokoro":
        pct = 0
        try:
            pct = int(str(req.rate).replace("%", "").replace("+", "").strip())
        except (ValueError, TypeError):
            pct = 0
        kw.update(voice=req.voice or tts.DEFAULT_KOKORO_VOICE,
                  speed=max(0.5, min(2.0, 1.0 + pct / 100.0)))
    elif req.provider == "vixtts":
        kw.update(voice=req.voice or "")
    elif req.provider == "openai":
        kw.update(voice=req.voice or "alloy", api_key=req.api_key or cfg.get("openai_key"))
    elif req.provider == "elevenlabs":
        pct = 0
        try:
            pct = int(str(req.rate).replace("%", "").replace("+", "").strip())
        except (ValueError, TypeError):
            pct = 0
        kw.update(voice_id=req.voice or "21m00Tcm4TlvDq8ikWAM",
                  speed=max(0.7, min(1.3, 1.0 + pct / 100.0)),
                  api_key=req.api_key or cfg.get("elevenlabs_key"))
    elif req.provider == "minimax":
        pct = 0
        try:
            pct = int(str(req.rate).replace("%", "").replace("+", "").strip())
        except (ValueError, TypeError):
            pct = 0
        kw.update(voice_id=req.voice or "male-qn-qingse",
                  speed=max(0.5, min(2.0, 1.0 + pct / 100.0)),
                  api_key=req.api_key or cfg.get("minimax_key"),
                  group_id=cfg.get("minimax_group_id"))
    try:
        prov.synth(req.text, mp3, **kw)
    except Exception as e:  # noqa: BLE001
        try:
            os.remove(mp3)          # dọn file tạm rỗng khi synth lỗi
        except OSError:
            pass
        raise HTTPException(400, str(e))
    # xoá file tạm SAU khi đã stream xong (nếu không sẽ rác dần %TEMP%)
    return FileResponse(mp3, media_type="audio/mpeg", filename="preview.mp3",
                        background=BackgroundTask(os.remove, mp3))


class TtsExportReq(BaseModel):
    provider: str = "kokoro"
    voice: str = ""
    text: str = ""
    rate: str = "+0%"
    api_key: str | None = None
    out_path: str = ""
    out_dir: str = ""


@app.post("/api/tts/export")
def tts_export(req: TtsExportReq):
    text = (req.text or "").strip()
    if not text:
        raise HTTPException(400, "Vui lòng nhập nội dung cần đọc.")
    prov = tts.get_provider(req.provider)
    cfg = get_config()

    out = (req.out_path or "").strip()
    out_d = (req.out_dir or "").strip()
    if not out:
        if not out_d:
            out_d = os.path.join(os.path.expanduser("~"), "VoiceStudio", "output")
        os.makedirs(out_d, exist_ok=True)
        out = os.path.join(out_d, f"voice_{datetime.datetime.now():%Y%m%d_%H%M%S}.mp3")
    else:
        if os.path.isdir(out) or out.endswith(("/", "\\")):
            # là THƯ MỤC -> tự đặt tên file bên trong
            os.makedirs(out, exist_ok=True)
            out = os.path.join(out, f"voice_{datetime.datetime.now():%Y%m%d_%H%M%S}.mp3")
        else:
            # là TÊN FILE -> giữ nguyên đuôi người dùng chọn (trước đây đuôi
            # khác .mp3 bị coi là thư mục: tạo ra thư mục trùng tên file).
            if not os.path.splitext(out)[1]:
                out += ".mp3"
            os.makedirs(os.path.dirname(out) or ".", exist_ok=True)

    kw: dict = {}
    if req.provider == "edge":
        kw.update(voice=req.voice or tts.DEFAULT_EDGE_VOICE, rate=req.rate)
    elif req.provider == "kokoro":
        pct = 0
        try:
            pct = int(str(req.rate).replace("%", "").replace("+", "").strip())
        except (ValueError, TypeError):
            pct = 0
        kw.update(voice=req.voice or tts.DEFAULT_KOKORO_VOICE,
                  speed=max(0.5, min(2.0, 1.0 + pct / 100.0)))
    elif req.provider == "vixtts":
        kw.update(voice=req.voice or "")
    elif req.provider == "openai":
        kw.update(voice=req.voice or "alloy", api_key=req.api_key or cfg.get("openai_key"))
    elif req.provider == "elevenlabs":
        pct = 0
        try:
            pct = int(str(req.rate).replace("%", "").replace("+", "").strip())
        except (ValueError, TypeError):
            pct = 0
        kw.update(voice_id=req.voice or "21m00Tcm4TlvDq8ikWAM",
                  speed=max(0.7, min(1.3, 1.0 + pct / 100.0)),
                  api_key=req.api_key or cfg.get("elevenlabs_key"))
    elif req.provider == "minimax":
        pct = 0
        try:
            pct = int(str(req.rate).replace("%", "").replace("+", "").strip())
        except (ValueError, TypeError):
            pct = 0
        kw.update(voice_id=req.voice or "male-qn-qingse",
                  speed=max(0.5, min(2.0, 1.0 + pct / 100.0)),
                  api_key=req.api_key or cfg.get("minimax_key"),
                  group_id=cfg.get("minimax_group_id"))

    try:
        prov.synth(text, out, **kw)
    except Exception as e:
        raise HTTPException(400, f"Lỗi tạo giọng ({req.provider}): {e}")

    return {"ok": True, "out_path": out, "filename": os.path.basename(out)}


@app.post("/api/prepare")
def api_prepare(body: dict):
    job = dict_to_job(body)
    job_id = uuid.uuid4().hex
    JOBS[job_id] = JobState()
    _run_bg(job_id, lambda progress: prepared_to_dict(prepare(job, progress)))
    return {"job_id": job_id}


@app.post("/api/synthesize")
def api_synthesize(body: dict):
    job = dict_to_job(body["job"])
    prepared = dict_to_prepared(body["prepared"])
    job_id = uuid.uuid4().hex
    JOBS[job_id] = JobState()
    _run_bg(job_id, lambda progress: synthesize(job, prepared, progress))
    return {"job_id": job_id}


class ProbeReq(BaseModel):
    url: str
    cookies_file: str = ""
    cookies_browser: str = ""


def _cookies_for(url: str, body: dict) -> dict:
    """Xác định cookie cho yt-dlp: body -> cookie theo website -> trình duyệt."""
    cf = (body.get("cookies_file") or "").strip()
    cb = (body.get("cookies_browser") or "").strip()
    cfg = get_config()
    if not cf and re.search(r"(?:youtube\.com|youtu\.be)", url or "", re.I):
        cf = (cfg.get("youtube_cookies_file") or "").strip()
    if not cf and re.search(r"douyin\.com|iesdouyin|bilibili", url or "", re.I):
        cf = (cfg.get("douyin_cookies_file") or "").strip()
    if not cb:
        cb = (cfg.get("cookies_browser") or "").strip()
    return {"cookies_file": cf, "cookies_browser": cb}


@app.post("/api/download/probe")
def api_probe(req: ProbeReq):
    try:
        ck = _cookies_for(req.url, {"cookies_file": req.cookies_file,
                                    "cookies_browser": req.cookies_browser})
        return downloader.probe(req.url.strip(), **ck)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"Không đọc được link: {e}")


@app.post("/api/download/expand")
def api_expand(body: dict):
    """Mở rộng 1 link kênh/playlist -> danh sách URL video con (để nạp hàng loạt).
    Link video đơn -> [url]. Không tải, chỉ liệt kê."""
    url = (body.get("url") or "").strip()
    if not url:
        raise HTTPException(400, "Thiếu link.")
    try:
        ck = _cookies_for(url, body)
        urls = downloader.expand(url, limit=body.get("limit"), **ck)
        return {"urls": urls, "count": len(urls)}
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"Không mở được link: {e}")


@app.post("/api/download")
def api_download(body: dict):
    url = (body.get("url") or "").strip()
    out_dir = (body.get("out_dir") or "").strip()
    if not url:
        raise HTTPException(400, "Thiếu link.")
    if not out_dir:
        # luồng tích hợp (tải trong Lồng tiếng): tự lưu vào thư mục mặc định
        out_dir = str(Path.home() / "VoiceStudio" / "downloads")
    mode = body.get("mode", "video")
    limit = body.get("limit")
    max_height = int(body.get("max_height", 1080))
    audio_only = bool(body.get("audio_only", False))
    ck = _cookies_for(url, body)
    job_id = uuid.uuid4().hex
    JOBS[job_id] = JobState()
    _run_bg(job_id, lambda progress: downloader.download(
        url, out_dir, mode=mode, limit=limit, max_height=max_height,
        audio_only=audio_only, progress=progress, **ck))
    return {"job_id": job_id}


# ---------- AI Studio: tạo video faceless ----------

@app.get("/api/aistudio/engines")
def aistudio_engines():
    return {"engines": aistudio.list_engines()}


@app.post("/api/aistudio/ideas")
def aistudio_ideas(body: dict):
    eng = aistudio.load_engine(body["engine_id"])
    try:
        ideas = aistudio.generate_ideas(
            eng, niche=body.get("niche", ""), count=int(body.get("count", 5)),
            language=body.get("language", "Tiếng Việt"),
            provider=body.get("llm_provider", "gemini"),
            api_key=body.get("llm_api_key"),
            description=body.get("description", ""),
            direction=body.get("direction", ""),
            series_type=body.get("series_type", "anthology"),
            avoid=body.get("avoid") or [])
        return {"ideas": ideas}
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, str(e))


@app.post("/api/aistudio/scenes")
def aistudio_scenes(body: dict):
    eng = aistudio.load_engine(body["engine_id"])
    try:
        minutes = float(body.get("minutes", 4.0))
        # fmt tường minh, hoặc suy từ độ dài (<=1.5 phút coi như short dọc)
        fmt = body.get("fmt") or ("tiktok_short" if minutes <= 1.5 else "youtube_long")
        scenes, script = aistudio.generate_scenes(
            eng, body["idea"], n_scenes=int(body.get("n_scenes", 8)),
            language=body.get("language", "Tiếng Việt"),
            provider=body.get("llm_provider", "gemini"),
            api_key=body.get("llm_api_key"),
            minutes=minutes,
            description=body.get("description", ""),
            direction=body.get("direction", ""),
            hook=body.get("hook", ""), fmt=fmt)
        return {"script": script,
                "scenes": [{"narration": s.narration, "visual": s.visual,
                            "video": s.is_video} for s in scenes]}
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, str(e))


@app.post("/api/aistudio/seo")
def aistudio_seo(body: dict):
    eng = aistudio.load_engine(body["engine_id"])
    script = body.get("script") or "\n".join(
        s.get("narration", "") for s in body.get("scenes", []))
    try:
        return aistudio.generate_seo(
            eng, body.get("idea", ""), script,
            language=body.get("language", "Tiếng Việt"),
            provider=body.get("llm_provider", "gemini"),
            api_key=body.get("llm_api_key"))
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, str(e))


@app.post("/api/aistudio/veo")
def aistudio_veo(body: dict):
    """Sinh kịch bản NHÂN VẬT + prompt Veo (drama bán hàng 3D)."""
    from core import veo_script
    try:
        return veo_script.generate(
            product=body.get("product", ""),
            description=body.get("description", ""),
            n_scenes=int(body.get("n_scenes", 6)),
            language=body.get("language", "Tiếng Việt"),
            market=body.get("market", "Việt Nam"),
            audience=body.get("audience", ""),
            extra=body.get("extra", ""),
            engine_id=body.get("engine_id", "affiliate-veo-drama"),
            provider=body.get("llm_provider", "gemini"),
            api_key=body.get("llm_api_key"))
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, str(e))


@app.post("/api/aistudio/build")
def aistudio_build(body: dict):
    allowed = aistudio.AiStudioJob.__dataclass_fields__.keys()
    job = aistudio.AiStudioJob(**{k: v for k, v in body.items() if k in allowed})
    job_id = uuid.uuid4().hex
    JOBS[job_id] = JobState()
    _run_bg(job_id, lambda progress: aistudio.build(job, progress))
    return {"job_id": job_id}


@app.post("/api/combine")
def api_combine(body: dict):
    """Ghép nhiều clip thành 1 video (chuẩn hoá khung + cut/crossfade + nhạc nền)."""
    from core import combine
    clips = body.get("clips") or []
    if not clips:
        raise HTTPException(400, "Cần ít nhất 1 clip để ghép.")
    job_id = uuid.uuid4().hex
    JOBS[job_id] = JobState()
    _run_bg(job_id, lambda progress: combine.combine_videos(body, progress))
    return {"job_id": job_id}


@app.post("/api/condense")
def api_condense(body: dict):
    """Video dài -> short recap thuyết minh (Gemini đọc hiểu hình ảnh, cắt
    ghép tua nhanh, crossfade, caption từng-từ). Nguồn: URL hoặc file local."""
    from core import condense as _condense
    source = (body.get("source") or "").strip()
    if not source:
        raise HTTPException(400, "Cần link hoặc đường dẫn video nguồn.")
    cfg = _cfg_read()
    # key thiếu trong body -> lấy từ config app
    if not body.get("gemini_key"):
        body["gemini_key"] = cfg.get("gemini_key") or ""
    if not body["gemini_key"]:
        raise HTTPException(400, "Cần Gemini API key (mục Cấu hình) "
                                 "để đọc hiểu video.")
    provider = body.get("llm_provider") or cfg.get("llm_provider", "gemini")
    body["llm_provider"] = provider
    if not body.get("llm_api_key"):
        body["llm_api_key"] = _llm_key_from_cfg(cfg, provider) or ""
    if not body.get("out_path"):
        out_dir = (body.get("output_dir") or "").strip() or os.path.join(
            os.path.expanduser("~"), "VoiceStudio", "output")
        os.makedirs(out_dir, exist_ok=True)
        # UUID tránh hai request cùng giây ghi đè cùng một video đầu ra.
        body["out_path"] = os.path.join(
            out_dir, f"recap_{datetime.datetime.now():%y%m%d_%H%M%S}_{uuid.uuid4().hex[:8]}.mp4")
    allowed = _condense.CondenseJob.__dataclass_fields__.keys()
    job = _condense.CondenseJob(
        **{k: v for k, v in body.items() if k in allowed})
    job_id = uuid.uuid4().hex
    JOBS[job_id] = JobState()
    _run_bg(job_id, lambda progress: _condense.condense(job, progress))
    return {"job_id": job_id}


@app.post("/api/aistudio/scene-clip")
def api_scene_clip(body: dict):
    """Sinh 1 cảnh AI (ảnh + giọng đọc) thành clip mp4 để chèn vào danh sách ghép."""
    from core import combine
    if not (body.get("narration") or "").strip():
        raise HTTPException(400, "Cảnh AI cần lời đọc (narration).")
    job_id = uuid.uuid4().hex
    JOBS[job_id] = JobState()
    _run_bg(job_id, lambda progress: combine.render_ai_scene(body, progress))
    return {"job_id": job_id}


# ---------- Hàng đợi: dựng nhiều video tuần tự (batch) ----------
import queue as _queuemod  # noqa: E402

_TASK_Q: _queuemod.Queue = _queuemod.Queue()
QUEUE_ITEMS: list[dict] = []       # để hiển thị
_QUEUE_LOCK = threading.Lock()     # bảo vệ QUEUE_ITEMS (append/rebuild/snapshot)
_worker_started = False
_WORKER_LOCK = threading.Lock()    # chống 2 request cùng sinh 2 worker


def _queue_worker():
    while True:
        item = _TASK_Q.get()
        item["status"] = "running"
        allowed = aistudio.AiStudioJob.__dataclass_fields__.keys()
        try:
            job = aistudio.AiStudioJob(
                **{k: v for k, v in item["job"].items() if k in allowed})
            aistudio.build(job, lambda m: item.update(last=m))
            item["status"] = "done"
            # đánh dấu chờ đăng nếu có nền tảng bật (publisher xử lý ở bước sau)
            targets = [k for k, v in (item.get("publish") or {}).items() if v]
            if targets:
                item["publish_status"] = "pending"
                item["last"] = "✅ Dựng xong — chờ đăng: " + ", ".join(targets)
        except Exception as e:  # noqa: BLE001
            item["status"] = "failed"
            item["error"] = str(e)
        _TASK_Q.task_done()


def _ensure_worker():
    global _worker_started
    with _WORKER_LOCK:      # check-and-set trong lock: không sinh 2 worker
        if not _worker_started:
            threading.Thread(target=_queue_worker, daemon=True).start()
            _worker_started = True


@app.post("/api/queue/add")
def queue_add(body: dict):
    _ensure_worker()
    # publish_status khởi tạo SẴN: worker chỉ ghi đè key có sẵn, không thêm
    # key mới lúc runtime (thêm key = đổi size dict -> RuntimeError khi
    # queue_list đang iterate).
    item = {"id": uuid.uuid4().hex[:8],
            "idea": body.get("idea", "(video)"),
            "out_path": body.get("out_path", ""),
            "status": "queued", "last": "", "error": "",
            "publish_status": "",
            "job": body}
    with _QUEUE_LOCK:
        QUEUE_ITEMS.append(item)
        position = sum(1 for x in QUEUE_ITEMS
                       if x["status"] in ("queued", "running"))
    _TASK_Q.put(item)
    return {"id": item["id"], "position": position}


@app.get("/api/queue")
def queue_list():
    with _QUEUE_LOCK:
        return {"items": [{k: v for k, v in it.items() if k != "job"}
                          for it in QUEUE_ITEMS[-50:]]}


@app.post("/api/queue/clear")
def queue_clear():
    # chỉ xoá các mục đã xong/lỗi khỏi danh sách hiển thị (rebuild trong lock
    # — không nuốt mất item vừa được thread khác append giữa chừng)
    with _QUEUE_LOCK:
        QUEUE_ITEMS[:] = [x for x in QUEUE_ITEMS
                          if x["status"] in ("queued", "running")]
    return {"ok": True}


# ---------- Hàng đợi LỒNG TIẾNG/RECAP: dựng nhiều video + THỬ LẠI theo bước ----------

@app.post("/api/batch/add")
def batch_add(body: dict):
    """Thêm 1 hoặc nhiều video vào hàng đợi dựng (mỗi item là 1 Job đầy đủ).
    Body: {items:[{...job, title?}]} hoặc trực tiếp 1 job."""
    raw = body.get("items")
    jobs = raw if isinstance(raw, list) else [body]
    ids = []
    for jd in jobs:
        if not isinstance(jd, dict) or not (jd.get("video_path") or "").strip():
            continue
        src = jd["video_path"].strip()
        ck = _cookies_for(src, jd)
        it = _batch.QUEUE.add(jd, title=jd.get("title", ""), cookies=ck)
        ids.append(it["id"])
    if not ids:
        raise HTTPException(400, "Không có mục hợp lệ để thêm (thiếu nguồn video).")
    return {"ids": ids}


@app.get("/api/batch")
def batch_list():
    return {"items": _batch.QUEUE.public_list(),
            "concurrency": _batch.QUEUE.concurrency}


@app.post("/api/batch/concurrency")
def batch_concurrency(body: dict):
    """Đặt số luồng xử lý song song (1..MAX). Lưu vào config để nhớ qua lần sau."""
    n = _batch.QUEUE.set_concurrency(body.get("n", 1))
    with _CFG_LOCK:
        cfg = _cfg_read()
        cfg["batch_concurrency"] = n
        _cfg_write(cfg)
    return {"ok": True, "concurrency": n}


@app.post("/api/batch/retry")
def batch_retry(body: dict):
    if not _batch.QUEUE.retry(body.get("id", ""), body.get("step") or None):
        raise HTTPException(400, "Không thể thử lại (đang chạy hoặc không tồn tại).")
    return {"ok": True}


@app.post("/api/batch/remove")
def batch_remove(body: dict):
    if not _batch.QUEUE.remove(body.get("id", "")):
        raise HTTPException(400, "Không thể xoá (đang chạy hoặc không tồn tại).")
    return {"ok": True}


@app.post("/api/batch/clear")
def batch_clear():
    return {"ok": True, "removed": _batch.QUEUE.clear_finished()}


# ---------- Preset cấu hình (lưu/áp bộ thiết lập cho từng kênh) ----------

@app.get("/api/presets")
def presets_list():
    return {"presets": _cfg_read().get("presets", [])}


@app.post("/api/presets")
def presets_save(body: dict):
    name = (body.get("name") or "").strip()
    if not name:
        raise HTTPException(400, "Thiếu tên preset.")
    with _CFG_LOCK:
        cfg = _cfg_read()
        presets = [p for p in cfg.get("presets", []) if p.get("name") != name]
        presets.append({"name": name, "config": body.get("config", {})})
        cfg["presets"] = presets
        _cfg_write(cfg)
    return {"ok": True, "presets": presets}


@app.post("/api/presets/delete")
def presets_delete(body: dict):
    name = (body.get("name") or "").strip()
    with _CFG_LOCK:
        cfg = _cfg_read()
        cfg["presets"] = [p for p in cfg.get("presets", [])
                          if p.get("name") != name]
        _cfg_write(cfg)
    return {"ok": True, "presets": cfg["presets"]}


# ---------- Model nặng: kiểm tra & tự tải (viXTTS ~1.8GB) khi thiếu ----------

@app.get("/api/models/status")
def models_status():
    from core import model_setup
    return model_setup.status()


@app.post("/api/models/download")
def models_download(body: dict):
    from core import model_setup
    job_id = uuid.uuid4().hex
    JOBS[job_id] = JobState()
    _run_bg(job_id, lambda progress: model_setup.download_vixtts(progress))
    return {"job_id": job_id}


# ---------- AI Studio: nhiều kênh + LỊCH TỰ SẢN XUẤT ----------

def _cfg_read() -> dict:
    if CONFIG_PATH.exists():
        try:
            return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            return {}
    return {}


def _cfg_write(cfg: dict) -> None:
    # Ghi NGUYÊN TỬ: file tạm cùng thư mục + os.replace — app bị kill giữa
    # chừng không làm hỏng JSON (JSON hỏng = _cfg_read trả {} = mất sạch
    # config ở lần lưu kế tiếp).
    tmp = CONFIG_PATH.with_name(CONFIG_PATH.name + ".tmp")
    tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2),
                   encoding="utf-8")
    os.replace(tmp, CONFIG_PATH)


def _safe(name: str) -> str:
    return re.sub(r"[^\w\-]+", "_", (name or "kenh").strip())[:40] or "kenh"


def _llm_key_from_cfg(cfg: dict, provider: str) -> str | None:
    if provider == "deepseek":
        return cfg.get("deepseek_key")
    if provider == "openai":
        return cfg.get("openai_key")
    if provider == "gemini_web":
        return (cfg.get("gemini_web_psid", "") + "\x1f"
                + cfg.get("gemini_web_psidts", ""))
    return cfg.get("gemini_key")


def _produce_for_channel(cfg: dict, ch: dict, sched: dict) -> str | None:
    """Sinh 1 ý tưởng MỚI (tránh trùng) rồi ĐƯA VÀO HÀNG ĐỢI dựng video.
    build() tự viết kịch bản + cắt cảnh từ ý tưởng theo bộ não kênh."""
    provider = cfg.get("llm_provider", "gemini")
    api_key = _llm_key_from_cfg(cfg, provider)
    eng = aistudio.load_engine(ch["engine_id"])
    avoid = (cfg.get("ai_produced", {}) or {}).get(ch["id"], [])
    ideas = aistudio.generate_ideas(
        eng, niche=ch.get("niche", ""), count=1,
        language=ch.get("language", "Tiếng Việt"),
        provider=provider, api_key=api_key,
        description=ch.get("description", ""), direction=ch.get("direction", ""),
        series_type=ch.get("series_type", "anthology"), avoid=avoid)
    if not ideas:
        return None
    idea = ideas[0]
    out_dir = sched.get("output_dir") or str(
        Path.home() / "VoiceStudio" / "aistudio" / _safe(ch.get("name", "")))
    os.makedirs(out_dir, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    out = os.path.join(out_dir, f"{_safe(ch.get('name', ''))}_{stamp}.mp4")
    tprov = ch.get("tts_provider", "edge")
    tts_key = (cfg.get("openai_key") if tprov == "openai"
               else cfg.get("elevenlabs_key") if tprov == "elevenlabs"
               else cfg.get("minimax_key") if tprov == "minimax" else None)
    job = {
        "engine_id": ch["engine_id"], "idea": idea, "out_path": out, "scenes": [],
        "n_scenes": ch.get("n_scenes", 8), "minutes": ch.get("minutes", 4),
        "fmt": ch.get("fmt", "youtube_long"),
        "language": ch.get("language", "Tiếng Việt"),
        "description": ch.get("description", ""), "direction": ch.get("direction", ""),
        "hook": ch.get("hook", ""), "series_type": ch.get("series_type", "anthology"),
        "image_provider": ch.get("image_provider", "pollinations"),
        "tts_provider": tprov, "tts_voice": ch.get("voice", ""),
        "tts_api_key": tts_key, "llm_provider": provider, "llm_api_key": api_key,
        "subtitles": True, "transitions": True, "make_seo": True,
    }
    _ensure_worker()
    item = {"id": uuid.uuid4().hex[:8], "idea": idea, "out_path": out,
            "status": "queued", "last": "", "error": "",
            "publish_status": "", "job": job,
            "source": "schedule", "channel": ch.get("name", ""),
            "publish": ch.get("publish", {})}
    with _QUEUE_LOCK:
        QUEUE_ITEMS.append(item)
    _TASK_Q.put(item)
    # ghi nhớ ý tưởng đã dùng (chống trùng), giữ 100 gần nhất. RE-READ config
    # TƯƠI dưới lock rồi CHỈ merge key ai_produced — `cfg` truyền vào là
    # snapshot cũ (LLM chạy lâu), ghi đè cả file sẽ xoá mất thay đổi user
    # vừa lưu trong lúc đó (API key, preset…).
    with _CFG_LOCK:
        fresh = _cfg_read()
        prod = fresh.setdefault("ai_produced", {})
        prod.setdefault(ch["id"], []).append(idea)
        prod[ch["id"]] = prod[ch["id"]][-100:]
        _cfg_write(fresh)
    return idea


_SCHED_STARTED = False
_SCHED_LOCK = threading.Lock()     # chống 2 request cùng sinh 2 scheduler
_sched_fired: set = set()
_SCHED_ERRORS: list[dict] = []     # ~20 lỗi sản xuất gần nhất (UI xem được)


def _sched_loop():
    while True:
        try:
            cfg = _cfg_read()
            now = datetime.datetime.now()
            slot = now.strftime("%H:%M")
            day = now.strftime("%Y-%m-%d")
            # bỏ khoá của những ngày trước (nếu không set này phình mãi)
            _sched_fired.difference_update(
                [k for k in _sched_fired if k[1] != day])
            channels = {c["id"]: c for c in cfg.get("ai_channels", [])}
            for cid, sc in (cfg.get("ai_schedules", {}) or {}).items():
                if not sc.get("enabled") or slot not in (sc.get("times") or []):
                    continue
                fk = (cid, day, slot)
                if fk in _sched_fired:
                    continue
                ch = channels.get(cid)
                if not ch:
                    continue
                _sched_fired.add(fk)
                try:
                    _produce_for_channel(cfg, ch, sc)
                except Exception as e:  # noqa: BLE001
                    # KHÔNG nuốt im lặng: in stderr + giữ lại cho UI xem
                    # (LLM key sai/hết quota mà không log thì lịch "chết"
                    # âm thầm, user không có manh mối).
                    print(f"[schedule] Lỗi sản xuất kênh "
                          f"'{ch.get('name') or cid}' slot {slot}: {e}",
                          file=sys.stderr)
                    _SCHED_ERRORS.append({
                        "time": now.strftime("%Y-%m-%d %H:%M:%S"),
                        "channel": ch.get("name") or cid,
                        "slot": slot, "error": str(e)})
                    del _SCHED_ERRORS[:-20]
        except Exception:  # noqa: BLE001
            pass
        _sched_sleep()


def _sched_sleep():
    import time
    time.sleep(20)


def _ensure_scheduler():
    global _SCHED_STARTED
    with _SCHED_LOCK:   # check-and-set trong lock: không sinh 2 vòng lịch
        if not _SCHED_STARTED:
            threading.Thread(target=_sched_loop, daemon=True).start()
            _SCHED_STARTED = True


@app.post("/api/aistudio/schedule/produce-now")
def schedule_produce_now(body: dict):
    """Sản xuất NGAY 1 video cho một kênh (thủ công, để thử)."""
    cfg = _cfg_read()
    cid = body.get("channel_id", "")
    ch = next((c for c in cfg.get("ai_channels", []) if c["id"] == cid), None)
    if not ch:
        raise HTTPException(404, "Không tìm thấy kênh.")
    sched = (cfg.get("ai_schedules", {}) or {}).get(cid, {})
    try:
        idea = _produce_for_channel(cfg, ch, sched)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"Lỗi sản xuất: {e}")
    if not idea:
        raise HTTPException(400, "Không sinh được ý tưởng (kiểm tra LLM key).")
    return {"ok": True, "idea": idea}


@app.get("/api/aistudio/schedule/status")
def schedule_status():
    _ensure_scheduler()
    cfg = _cfg_read()
    produced = {k: len(v) for k, v in (cfg.get("ai_produced", {}) or {}).items()}
    with _QUEUE_LOCK:
        pending = [{k: v for k, v in it.items() if k != "job"}
                   for it in QUEUE_ITEMS if it.get("source") == "schedule"]
    return {"produced": produced, "pending": pending[-30:],
            "schedules": cfg.get("ai_schedules", {}),
            "errors": list(_SCHED_ERRORS)}


@app.get("/api/events/{job_id}")
async def events(job_id: str):
    st = JOBS.get(job_id)
    if not st:
        raise HTTPException(404, "job không tồn tại")

    async def gen():
        # ASYNC + get_nowait: không chiếm thread threadpool suốt đời job
        # (mỗi SSE sync cũ giữ 1 thread hàng giờ -> cạn pool là treo cả API).
        # KHÔNG pop JOBS khi stream đóng: client F5 mở lại vẫn nhận được kết
        # quả (janitor dọn theo TTL sau khi job xong).
        idle = 0.0
        while True:
            try:
                item = st.q.get_nowait()
            except queue.Empty:
                if st.done:
                    # job đã xong mà hàng đợi rỗng ('done' đã bị stream trước
                    # tiêu thụ) -> PHÁT LẠI kết quả cuối rồi đóng stream.
                    payload = {"type": "result", "result": st.result,
                               "error": st.error}
                    yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
                    return
                await asyncio.sleep(0.15)
                idle += 0.15
                if idle >= 15:
                    idle = 0.0
                    yield ": keepalive\n\n"
                continue
            idle = 0.0
            if item["type"] == "done":
                payload = {"type": "result", "result": st.result,
                           "error": st.error}
                yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
                return
            yield f"data: {json.dumps(item, ensure_ascii=False)}\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream")


if __name__ == "__main__":
    port = int(os.environ.get("VOICESTUDIO_PORT", "8765"))
    _ensure_scheduler()      # bật bộ máy tự sản xuất theo lịch
    try:
        _batch.QUEUE.set_concurrency(_cfg_read().get("batch_concurrency", 1))
    except Exception:  # noqa: BLE001
        pass
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
