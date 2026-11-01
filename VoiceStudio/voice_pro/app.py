"""
ElevenLabs Voice Pro - Flask Backend Server.

API routes for TTS, batch processing, voice search, profile management,
proxy configuration, and real-time SSE progress streaming.
"""

import os
import sys
import json
import time
import logging
import threading
import webbrowser
from pathlib import Path

from flask import Flask, request, jsonify, Response, send_from_directory, send_file
from flask_cors import CORS
from werkzeug.utils import secure_filename

# Setup logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("app")

# Flask app
BASE_DIR = Path(__file__).parent
app = Flask(__name__, static_folder=str(BASE_DIR / "static"))
CORS(app)

@app.after_request
def add_no_cache(response):
    """Disable caching for HTML/JS/CSS during development."""
    if response.content_type and any(
        t in response.content_type
        for t in ['text/html', 'text/css', 'javascript']
    ):
        response.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate'
        response.headers['Pragma'] = 'no-cache'
        response.headers['Expires'] = '0'
    return response

# Core modules
from core.captcha_solver import CaptchaSolver
from core.proxy_rotator import ProxyRotator
from core.profile_manager import ProfileManager
from core.minimax_scraper import MinimaxScraper
from core.voice_search import VoiceSearcher
from core.tts_engine import TTSEngine
from core.tts_worker import TTSWorkerPool, TTSTask
from core.batch_processor import BatchProcessor
from core.text_utils import split_text, count_chars, clean_text
from core.audio_utils import find_ffmpeg
from core import engine_config as cfg

# Global instances
captcha_solver = CaptchaSolver()
minimax_scraper = MinimaxScraper()
proxy_rotator = ProxyRotator()
profile_manager = ProfileManager()
voice_searcher = VoiceSearcher()
worker_pool = TTSWorkerPool(
    captcha_solver=captcha_solver,
    proxy_rotator=proxy_rotator,
    minimax_scraper=minimax_scraper,
    worker_count=cfg.DEFAULT_WORKER_COUNT,
)
batch_processor = BatchProcessor(worker_pool=worker_pool)

# API key storage (alternative to captcha)
_api_key = ""
_minimax_api_key = ""

# SSE event queue
_sse_events = []
_sse_lock = threading.Lock()
_sse_seq = 0        # bộ đếm TĂNG ĐƠN ĐIỆU, không reset khi list bị cắt bớt


def _key_preview(k: str) -> str:
    """8 ký tự đầu của API key (đủ để nhận ra, không lộ key)."""
    return k[:8] + "..." if k and len(k) > 8 else ""


def push_event(event_type: str, data: dict):
    """Push an SSE event to all connected clients."""
    global _sse_seq
    with _sse_lock:
        _sse_seq += 1
        _sse_events.append({
            "seq": _sse_seq,
            "type": event_type,
            "data": data,
            "time": time.time(),
        })
        # Keep only last 200 events
        if len(_sse_events) > 200:
            del _sse_events[:-200]


# Wire up callbacks
def _on_captcha_status(status):
    push_event("captcha", {"status": status})

def _on_file_progress(job):
    push_event("file_progress", {
        "file_index": job.file_index,
        "filename": job.filename,
        "done_chunks": job.done_chunks,
        "total_chunks": job.total_chunks,
        "failed_chunks": job.failed_chunks,
        "status": job.status,
        "progress": job.progress_pct(),
        "error": job.errors,
    })

def _on_batch_done():
    push_event("batch_done", batch_processor.get_progress())

captcha_solver._on_status = _on_captcha_status
batch_processor._on_file_progress = _on_file_progress
batch_processor._on_batch_done = _on_batch_done


# ===============================================================
# STATIC FILES
# ===============================================================

@app.route("/")
def index():
    return send_from_directory(app.static_folder, "index.html")

@app.route("/captcha-page")
def captcha_page():
    """Serve hCaptcha solver page for Camoufox."""
    from core.captcha_solver import CAPTCHA_HTML
    return CAPTCHA_HTML, 200, {"Content-Type": "text/html; charset=utf-8"}

@app.route("/<path:path>")
def static_files(path):
    return send_from_directory(app.static_folder, path)


# ===============================================================
# SSE - Server-Sent Events
# ===============================================================

@app.route("/api/events")
def sse_stream():
    """SSE endpoint for real-time progress updates."""
    def generate():
        # Bám theo SEQ chứ không theo độ dài list: list bị cắt về 200 phần tử
        # nên len() đứng yên ở 200 -> điều kiện "last_idx < len" vĩnh viễn sai
        # và mọi tiến trình ngừng chảy về UI sau 200 sự kiện.
        with _sse_lock:
            last_seq = _sse_seq         # chỉ nhận sự kiện MỚI kể từ lúc nối
        yield f"data: {json.dumps({'type': 'connected', 'data': {}})}\n\n"

        idle = 0.0
        while True:
            time.sleep(0.5)
            with _sse_lock:
                pending = [e for e in _sse_events if e["seq"] > last_seq]
                if pending:
                    last_seq = pending[-1]["seq"]
            if pending:
                idle = 0.0
                for evt in pending:
                    yield f"data: {json.dumps(evt)}\n\n"
                continue
            # keepalive: giữ kết nối VÀ để generator nhận GeneratorExit khi
            # client đã đóng (không yield gì thì thread Flask sống mãi).
            idle += 0.5
            if idle >= 15:
                idle = 0.0
                yield ": keepalive\n\n"

    return Response(
        generate(),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# ===============================================================
# VOICE SEARCH
# ===============================================================

@app.route("/api/voices/search")
def voices_search():
    """Search ElevenLabs voice library."""
    query = request.args.get("q", "")
    language = request.args.get("language", "")
    gender = request.args.get("gender", "")
    page = int(request.args.get("page", 0))
    result = voice_searcher.search(query, language, gender, page)
    return jsonify(result)

@app.route("/api/voices/popular")
def voices_popular():
    """Get popular voices."""
    lang = request.args.get("language", "vi")
    provider = request.args.get("provider", "elevenlabs")
    
    if provider == "minimax":
        voices = [v for v in cfg.MINIMAX_POPULAR_VOICES if v["language"] == lang or not lang]
        if not voices:
            voices = cfg.MINIMAX_POPULAR_VOICES
        return jsonify({"voices": voices})
        
    voices = voice_searcher.get_popular_voices(lang)
    return jsonify({"voices": voices})

@app.route("/api/voices/<voice_id>")
def voice_detail(voice_id):
    """Get voice details."""
    detail = voice_searcher.get_voice_detail(voice_id)
    if detail:
        return jsonify(detail)
    return jsonify({"error": "Voice not found"}), 404


# ===============================================================
# TTS - Single Text-to-Speech
# ===============================================================

@app.route("/api/tts", methods=["POST"])
def tts_single():
    """Convert text to speech."""
    data = request.get_json(force=True)
    text = data.get("text", "").strip()
    provider = data.get("provider", "elevenlabs")
    
    if provider == "minimax":
        voice_id = data.get("voice_id", cfg.MINIMAX_DEFAULT_VOICE)
    else:
        voice_id = data.get("voice_id", cfg.DEFAULT_VOICE_ID)

    if not text:
        return jsonify({"error": "Vui long nhap van ban"}), 400

    proxy_url = proxy_rotator.get_next() if proxy_rotator.enabled else None
    vs = data.get("voice_settings", {})
    audio_data = None
    error = None

    if provider == "minimax":
        from core.minimax_engine import MinimaxTTSEngine
        engine = MinimaxTTSEngine(proxy_url=proxy_url)
        api_key = _minimax_api_key or data.get("api_key", "")
        auth_data = minimax_scraper.get_auth_data() if not api_key else None
        
        if not api_key and not auth_data:
            return jsonify({"error": "Can Minimax API key hoac dang nhap Minimax web."}), 503
            
        audio_data, error = engine.synthesize(
            text=text,
            voice_id=voice_id,
            api_key=api_key if api_key else None,
            auth_data=auth_data,
            model_id=data.get("model_id", cfg.MINIMAX_DEFAULT_MODEL),
            language_code=data.get("language", cfg.DEFAULT_LANGUAGE),
            voice_settings=vs,
        )
    else:
        # ElevenLabs
        api_key = _api_key or data.get("api_key", "")
        browser_auth = ""
        captcha_token = ""
    
        if not api_key:
            # Lay API key tu session login (neu da dang nhap qua Camoufox)
            session_key = captcha_solver.get_api_key()
            if session_key:
                api_key = session_key
                log.info("Using API key from saved login session")
            else:
                status = captcha_solver.get_status()
                if status.get("has_saved_login"):
                    browser_auth = captcha_solver.acquire_auth_token(timeout=70) or ""
                    if not browser_auth:
                        return jsonify({"error": "Phien dang nhap ElevenLabs da het han. Bam Xac thuc Camoufox de dang nhap lai."}), 503
                    log.info("Using saved ElevenLabs signed-in web session")
                else:
                    # Keep anonymous captcha only as a logged-out fallback. A
                    # signed-in account must never be sent through this quota.
                    captcha_token = captcha_solver.acquire_token(timeout=70) or ""
                    if not captcha_token:
                        return jsonify({"error": "Chua dang nhap ElevenLabs. Bam Xac thuc Camoufox de dang nhap."}), 503
    
        engine = TTSEngine(proxy_url=proxy_url)
        if not vs:
            vs = dict(cfg.VOICE_SETTINGS)
            
        # A captcha token is one-use. Retry transparently with the next token
        # instead of returning an error while Camoufox is already refreshing.
        max_attempts = 2 if (browser_auth or captcha_token) and not api_key else 1
        for attempt in range(max_attempts):
            audio_data, error = engine.synthesize(
                text=text,
                voice_id=voice_id,
                api_key=api_key if api_key else None,
                auth_token=browser_auth,
                captcha_token=captcha_token,
                model_id=data.get("model_id", cfg.DEFAULT_MODEL_ID),
                language_code=data.get("language", cfg.DEFAULT_LANGUAGE),
                voice_settings=vs,
            )
            if captcha_token:
                captcha_solver.release_token()
                captcha_token = ""
            if audio_data:
                break
            if attempt + 1 < max_attempts and error == "auth_expired":
                log.warning("Signed-in token expired; refreshing Camoufox session")
                captcha_solver.refresh_auth()
                browser_auth = captcha_solver.acquire_auth_token(timeout=70) or ""
                if browser_auth:
                    continue
            if attempt + 1 < max_attempts and error in ("captcha_expired", "http_400", "http_401"):
                log.warning("Captcha token rejected; waiting for the warm page to refresh")
                captcha_solver.refresh()
                captcha_token = captcha_solver.acquire_token(timeout=45) or ""
                if captcha_token:
                    continue
            break

    if audio_data:
        import tempfile
        os.makedirs(str(BASE_DIR / "output"), exist_ok=True)
        tmp = tempfile.NamedTemporaryFile(
            suffix=".mp3", delete=False, dir=str(BASE_DIR / "output")
        )
        tmp.write(audio_data)
        tmp.close()
        return send_file(tmp.name, mimetype="audio/mpeg", as_attachment=False)

    # Handle errors
    error_messages = {
        "invalid_api_key": "API key khong hop le. Kiem tra lai.",
        "captcha_expired": "Captcha het han, dang lam moi...",
        "auth_expired": "Phien dang nhap ElevenLabs da het han. Hay dang nhap lai.",
        "anonymous_quota_exceeded": "Luot dung thu an danh da het. Hay dang nhap ElevenLabs trong Camoufox.",
        "quota_exceeded": "Tai khoan ElevenLabs da het han muc ky tu.",
        "rate_limited": "Bi gioi han toc do. Thu lai sau.",
        "timeout": "Het thoi gian cho. Thu lai.",
        "no_auth": "Can API key hoac captcha token.",
    }

    if error in ("captcha_expired", "invalid_api_key", "http_400", "http_401"):
        captcha_solver.refresh()

    msg = error_messages.get(error, error or "Loi khong xac dinh")
    return jsonify({"error": msg}), 500


@app.route("/api/tts/smart", methods=["POST"])
def tts_smart():
    """Smart TTS: auto-splits long text, processes chunks sequentially, merges audio."""
    data = request.get_json(force=True)
    text = data.get("text", "").strip()
    provider = data.get("provider", "elevenlabs")
    
    if provider == "minimax":
        voice_id = data.get("voice_id", cfg.MINIMAX_DEFAULT_VOICE)
    else:
        voice_id = data.get("voice_id", cfg.DEFAULT_VOICE_ID)
        
    split_mode = data.get("split_mode", cfg.DEFAULT_SPLIT_MODE)
    output_dir_req = data.get("output_dir", "")

    if not text:
        return jsonify({"error": "Vui long nhap van ban"}), 400

    # Determine auth
    api_key = _minimax_api_key if provider == "minimax" else _api_key
    if not api_key:
        api_key = data.get("api_key", "")
    if provider == "elevenlabs" and not api_key:
        api_key = captcha_solver.get_api_key() or ""
    browser_auth = ""
    if provider == "elevenlabs" and not api_key:
        status = captcha_solver.get_status()
        if status.get("has_saved_login"):
            browser_auth = captcha_solver.acquire_auth_token(timeout=70) or ""
            if not browser_auth:
                return jsonify({"error": "Phien dang nhap ElevenLabs da het han. Bam Xac thuc Camoufox de dang nhap lai."}), 503

    # Clean text
    text = clean_text(text)

    # Split text into chunks
    max_chars = cfg.MAX_CHARS_PER_REQUEST
    chunks = split_text(text, split_mode, max_chars)

    if not chunks:
        return jsonify({"error": "Van ban rong sau khi xu ly"}), 400

    log.info("Smart TTS: %d chars → %d chunks (mode=%s)", len(text), len(chunks), split_mode)

    # Process each chunk
    audio_chunks = []
    vs = data.get("voice_settings", {})
    model_id = data.get("model_id", cfg.MINIMAX_DEFAULT_MODEL if provider == "minimax" else cfg.DEFAULT_MODEL_ID)
    language = data.get("language", cfg.DEFAULT_LANGUAGE)

    for i, chunk_text in enumerate(chunks):
        # Get auth for this chunk
        captcha_token = ""
        auth_data = None
        
        if not api_key:
            if provider == "minimax":
                auth_data = minimax_scraper.get_auth_data()
                if not auth_data:
                    waited = 0
                    while not auth_data and waited < 120:
                        time.sleep(2)
                        waited += 2
                        auth_data = minimax_scraper.get_auth_data()
                    if not auth_data:
                        return jsonify({
                            "error": f"Het Minimax auth tai chunk {i+1}/{len(chunks)}.",
                            "partial_chunks": len(audio_chunks),
                        }), 503
            else:
                if not browser_auth:
                    captcha_token = captcha_solver.acquire_token(timeout=70) or ""
                if not browser_auth and not captcha_token:
                    return jsonify({
                        "error": f"Khong lay duoc captcha token tai chunk {i+1}/{len(chunks)}. Da xu ly {len(audio_chunks)} chunks.",
                        "partial_chunks": len(audio_chunks),
                    }), 503

        proxy_url = proxy_rotator.get_next() if proxy_rotator.enabled else None
        
        if provider == "minimax":
            from core.minimax_engine import MinimaxTTSEngine
            engine = MinimaxTTSEngine(proxy_url=proxy_url)
        else:
            engine = TTSEngine(proxy_url=proxy_url)

        # Retry each chunk up to 3 times
        audio_data = None
        last_error = None
        for attempt in range(4):
            if provider == "minimax":
                audio_data, error = engine.synthesize(
                    text=chunk_text,
                    voice_id=voice_id,
                    api_key=api_key if api_key else None,
                    auth_data=auth_data,
                    model_id=model_id,
                    language_code=language,
                    voice_settings=vs,
                )
            else:
                audio_data, error = engine.synthesize(
                    text=chunk_text,
                    voice_id=voice_id,
                    api_key=api_key if api_key else None,
                    auth_token=browser_auth,
                    captcha_token=captcha_token,
                    model_id=model_id,
                    language_code=language,
                    voice_settings=vs or dict(cfg.VOICE_SETTINGS),
                )
                if captcha_token:
                    captcha_solver.release_token()
                    captcha_token = ""
                
            if audio_data:
                break
            last_error = error
            if error == "captcha_expired" or error == "auth_expired":
                if provider != "minimax":
                    if error == "auth_expired":
                        captcha_solver.refresh_auth()
                        browser_auth = captcha_solver.acquire_auth_token(timeout=70) or ""
                    else:
                        captcha_solver.refresh()
                        time.sleep(5)
                        captcha_token = captcha_solver.acquire_token(timeout=35) or ""
                        if not captcha_token:
                            log.error("Could not refresh captcha token for chunk %d", i + 1)
                else:
                    time.sleep(5)
                    auth_data = minimax_scraper.get_auth_data()
                continue
            elif error and "rate_limited" in error:
                time.sleep(15)
                if provider != "minimax" and not api_key and not browser_auth:
                    captcha_token = captcha_solver.acquire_token(timeout=35) or ""
                    if not captcha_token:
                        break
                continue
            else:
                break

        if not audio_data:
            return jsonify({
                "error": f"Chunk {i+1}/{len(chunks)} that bai: {last_error}",
                "partial_chunks": len(audio_chunks),
            }), 500

        audio_chunks.append(audio_data)
        log.info("Chunk %d/%d done (%d bytes)", i + 1, len(chunks), len(audio_data))

        # Push progress event
        push_event("tts_chunk", {
            "done": i + 1,
            "total": len(chunks),
            "progress": round((i + 1) / len(chunks) * 100),
        })

        # Rate limit delay between chunks (captcha mode)
        if not api_key and i < len(chunks) - 1:
            time.sleep(2)

    # Merge chunks
    if len(audio_chunks) == 1:
        # Single chunk, return directly
        final_audio = audio_chunks[0]
    else:
        # Use merge utility
        from core.audio_utils import merge_audio_chunks
        import tempfile
        out_dir = output_dir_req if output_dir_req else str(BASE_DIR / "output")
        os.makedirs(out_dir, exist_ok=True)
        tmp_path = os.path.join(out_dir, f"merged_{int(time.time())}.mp3")
        success = merge_audio_chunks(audio_chunks, tmp_path)
        if success and os.path.isfile(tmp_path):
            with open(tmp_path, 'rb') as f:
                final_audio = f.read()
            # Keep the file for user
        else:
            # Fallback: raw concatenation
            final_audio = b''.join(audio_chunks)

    # Save to output directory
    out_dir = output_dir_req if output_dir_req else str(BASE_DIR / "output")
    os.makedirs(out_dir, exist_ok=True)
    voice_name = voice_id[:10]
    out_filename = f"tts_{voice_name}_{int(time.time())}.mp3"
    out_path = os.path.join(out_dir, out_filename)
    with open(out_path, 'wb') as f:
        f.write(final_audio)
    log.info("Smart TTS complete: %d chunks → %s (%d bytes)", len(chunks), out_path, len(final_audio))

    push_event("tts_done", {
        "chunks": len(chunks),
        "file": out_filename,
        "size": len(final_audio),
    })

    return send_file(
        out_path, mimetype="audio/mpeg", as_attachment=False,
        download_name=out_filename,
    )


@app.route("/api/tts/upload", methods=["POST"])
def tts_upload_files():
    """Upload text files for TTS tab processing."""
    if "files" not in request.files:
        return jsonify({"error": "No files"}), 400

    results = []
    for f in request.files.getlist("files"):
        if not f.filename:
            continue
        # Read content
        raw = f.read()
        # Try UTF-8 first, then fallback
        text = ""
        for enc in ['utf-8', 'utf-8-sig', 'utf-16', 'cp1252', 'latin-1']:
            try:
                text = raw.decode(enc)
                break
            except (UnicodeDecodeError, UnicodeError):
                continue
        if not text:
            text = raw.decode('utf-8', errors='replace')

        results.append({
            "name": f.filename,
            "text": text,
            "chars": len(text),
        })

    return jsonify({"files": results})


# ===============================================================
# API KEY
# ===============================================================

@app.route("/api/apikey/set", methods=["POST"])
def apikey_set():
    """Set API key: {key, provider} — provider = elevenlabs (mặc định) | minimax."""
    global _api_key, _minimax_api_key
    data = request.get_json(force=True)
    key = data.get("key", "").strip()
    provider = (data.get("provider") or "elevenlabs").strip().lower()

    if provider == "minimax":
        _minimax_api_key = key
        worker_pool._minimax_api_key = key   # đồng bộ cho batch mode
        if key:
            log.info("MiniMax API key da duoc dat")
            return jsonify({"status": "ok", "message": "Da luu MiniMax API key!"})
        log.info("MiniMax API key da duoc xoa -> dung dang nhap web MiniMax")
        return jsonify({"status": "cleared",
                        "message": "Da xoa MiniMax API key."})

    _api_key = key
    worker_pool._api_key = key  # Sync to worker pool for batch mode
    if key:
        # Quick validation
        engine = TTSEngine(api_key=key)
        result = engine.test_connection()
        if result.get("ok"):
            log.info("API key da duoc dat thanh cong")
            return jsonify({"status": "ok", "message": "API key hop le!"})
        else:
            return jsonify({"status": "ok", "message": "Da luu key (chua xac nhan hop le)"})
    log.info("API key da duoc xoa -> chuyen sang captcha")
    return jsonify({"status": "cleared", "message": "Da xoa API key. Dung captcha de tao giong noi."})

@app.route("/api/apikey/status")
def apikey_status():
    """Check API key status."""
    return jsonify({
        "has_key": bool(_api_key),
        "key_preview": _key_preview(_api_key),
        "minimax": {
            "has_key": bool(_minimax_api_key),
            "key_preview": _key_preview(_minimax_api_key),
        },
    })


# ===============================================================
# BATCH PROCESSING
# ===============================================================

@app.route("/api/batch/start", methods=["POST"])
def batch_start():
    """Start batch processing.

    Body:
        files: list of {name, text} dicts
        voice_id: str
        model_id: str (optional)
        language: str (optional)
        voice_settings: dict (optional)
        output_dir: str (optional)
        output_format: str (optional)
        split_mode: str (optional)
    """
    data = request.get_json(force=True)

    if batch_processor.is_running:
        return jsonify({"error": "Batch already running"}), 409

    # Configure
    batch_processor.clear()
    provider = data.get("provider", "elevenlabs")
    batch_processor.provider = provider
    
    if provider == "minimax":
        batch_processor.voice_id = data.get("voice_id", cfg.MINIMAX_DEFAULT_VOICE)
        batch_processor.model_id = data.get("model_id", cfg.MINIMAX_DEFAULT_MODEL)
        batch_processor.voice_settings = data.get("voice_settings", dict(cfg.MINIMAX_VOICE_SETTINGS))
    else:
        batch_processor.voice_id = data.get("voice_id", cfg.DEFAULT_VOICE_ID)
        batch_processor.model_id = data.get("model_id", cfg.DEFAULT_MODEL_ID)
        batch_processor.voice_settings = data.get("voice_settings", dict(cfg.VOICE_SETTINGS))
        
    batch_processor.language = data.get("language", cfg.DEFAULT_LANGUAGE)
    batch_processor.output_dir = data.get("output_dir", str(BASE_DIR / "output"))
    batch_processor.output_format = data.get("output_format", cfg.DEFAULT_OUTPUT_FORMAT)
    batch_processor.split_mode = data.get("split_mode", cfg.DEFAULT_SPLIT_MODE)

    # Add texts
    texts = data.get("files", [])
    if texts:
        batch_processor.add_texts(texts)

    # Start
    batch_processor.start()
    push_event("batch_started", {"total_files": len(texts)})

    return jsonify({"status": "started", "total_files": len(texts)})

@app.route("/api/batch/stop", methods=["POST"])
def batch_stop():
    """Stop batch processing."""
    batch_processor.stop()
    return jsonify({"status": "stopped"})

@app.route("/api/batch/progress")
def batch_progress():
    """Get batch processing progress."""
    return jsonify(batch_processor.get_progress())

@app.route("/api/batch/upload", methods=["POST"])
def batch_upload():
    """Upload files for batch processing."""
    if "files" not in request.files:
        return jsonify({"error": "No files"}), 400

    uploaded = []
    upload_dir = str(BASE_DIR / "uploads")
    os.makedirs(upload_dir, exist_ok=True)

    for f in request.files.getlist("files"):
        if f.filename:
            # secure_filename: tên file do client gửi có thể là
            # "../../..\\Windows\\x.txt" -> ghi đè file ngoài thư mục uploads.
            safe = secure_filename(f.filename) or f"upload_{int(time.time() * 1000)}.txt"
            save_path = os.path.join(upload_dir, safe)
            f.save(save_path)
            # Read content
            from core.text_utils import read_text_file
            content = read_text_file(save_path)
            uploaded.append({
                "name": f.filename,
                "text": content,
                "chars": len(content),
                "path": save_path,
            })

    return jsonify({"files": uploaded})


# ===============================================================
# PROFILES
# ===============================================================

@app.route("/api/profiles", methods=["GET"])
def profiles_list():
    return jsonify({"profiles": profile_manager.list_profiles()})

@app.route("/api/profiles", methods=["POST"])
def profiles_create():
    data = request.get_json(force=True)
    profile = profile_manager.add_profile(data)
    return jsonify(profile), 201

@app.route("/api/profiles/<profile_id>", methods=["PUT"])
def profiles_update(profile_id):
    data = request.get_json(force=True)
    profile = profile_manager.update_profile(profile_id, data)
    if profile:
        return jsonify(profile)
    return jsonify({"error": "Profile not found"}), 404

@app.route("/api/profiles/<profile_id>", methods=["DELETE"])
def profiles_delete(profile_id):
    if profile_manager.delete_profile(profile_id):
        return jsonify({"status": "deleted"})
    return jsonify({"error": "Profile not found"}), 404


# ===============================================================
# PROXY
# ===============================================================

@app.route("/api/proxy/load", methods=["POST"])
def proxy_load():
    """Load proxy list.

    Body: { proxies: ["http://host:port", ...] }
    """
    data = request.get_json(force=True)
    proxies = data.get("proxies", [])
    proxy_rotator.load_proxies(proxies)
    return jsonify({"loaded": proxy_rotator.count})

@app.route("/api/proxy/test", methods=["POST"])
def proxy_test():
    """Test a single proxy."""
    data = request.get_json(force=True)
    proxy_url = data.get("proxy", "")
    result = proxy_rotator.test_proxy(proxy_url)
    return jsonify(result)

@app.route("/api/proxy/stats")
def proxy_stats():
    return jsonify({
        "enabled": proxy_rotator.enabled,
        "total": proxy_rotator.count,
        "active": proxy_rotator.active_count,
        "proxies": proxy_rotator.get_stats(),
    })

@app.route("/api/proxy/toggle", methods=["POST"])
def proxy_toggle():
    data = request.get_json(force=True)
    proxy_rotator.set_enabled(data.get("enabled", False))
    return jsonify({"enabled": proxy_rotator.enabled})


# ===============================================================
# CAPTCHA
# ===============================================================

@app.route("/api/captcha/start", methods=["POST"])
def captcha_start():
    """Start captcha solver. Optionally accepts proxy and headless mode."""
    data = request.get_json(silent=True) or {}
    proxy = data.get("proxy", "")
    headless = data.get("headless", captcha_solver._headless)
    # Auto-use proxy from pool if available and no explicit proxy
    if not proxy and proxy_rotator.enabled:
        proxy = proxy_rotator.get_next() or ""
    if proxy:
        captcha_solver.set_proxy(proxy)
        log.info("Captcha solver using proxy: %s", proxy)
    captcha_solver._headless = bool(headless)
    captcha_solver.start()
    return jsonify({"status": "starting", "proxy": proxy or None, "headless": captcha_solver._headless})

@app.route("/api/captcha/stop", methods=["POST"])
def captcha_stop():
    """Stop captcha solver."""
    captcha_solver.stop()
    return jsonify({"status": "stopped"})

@app.route("/api/captcha/status")
def captcha_status():
    status = captcha_solver.get_status()
    status["headless"] = captcha_solver._headless
    return jsonify(status)

@app.route("/api/captcha/manual", methods=["POST", "OPTIONS"])
def captcha_manual():
    """Set a manual captcha token (from browser script or manual input)."""
    if request.method == "OPTIONS":
        return "", 204
    data = request.get_json(force=True)
    token = data.get("token", "").strip()
    if not token:
        return jsonify({"error": "No token"}), 400
    captcha_solver.set_manual_token(token)
    log.info("Captcha token received! (length: %d)", len(token))
    return jsonify({"status": "set", "message": "Token received!"})

@app.route("/api/captcha/refresh", methods=["POST"])
def captcha_refresh():
    """Force refresh captcha token."""
    captcha_solver.refresh()
    return jsonify({"status": "refreshing"})

@app.route("/api/captcha/logout", methods=["POST"])
def captcha_logout():
    """Xoa session da luu (de dang nhap lai bang tai khoan khac)."""
    from core.captcha_solver import clear_saved_session
    clear_saved_session()
    return jsonify({"status": "logged_out", "message": "Session da duoc xoa. Bam Giai Captcha de dang nhap lai."})

@app.route("/api/captcha/headless", methods=["POST"])
def captcha_set_headless():
    """Toggle headless (hidden browser) mode. Requires restart to take effect."""
    data = request.get_json(silent=True) or {}
    headless = data.get("headless", not captcha_solver._headless)
    captcha_solver._headless = bool(headless)
    log.info("Captcha headless mode: %s", captcha_solver._headless)
    return jsonify({"headless": captcha_solver._headless, "note": "Restart captcha to apply"})


# ===============================================================
# MINIMAX SCRAPER
# ===============================================================

@app.route("/api/minimax_scraper/start", methods=["POST"])
def minimax_scraper_start():
    data = request.get_json(silent=True) or {}
    proxy = data.get("proxy", "")
    headless = data.get("headless", minimax_scraper._headless)
    if not proxy and proxy_rotator.enabled:
        proxy = proxy_rotator.get_next() or ""
    if proxy:
        minimax_scraper.set_proxy(proxy)
    minimax_scraper._headless = bool(headless)
    minimax_scraper.start()
    return jsonify({"status": "starting", "proxy": proxy or None, "headless": minimax_scraper._headless})

@app.route("/api/minimax_scraper/stop", methods=["POST"])
def minimax_scraper_stop():
    minimax_scraper.stop()
    return jsonify({"status": "stopped"})

@app.route("/api/minimax_scraper/status")
def minimax_scraper_status():
    status = minimax_scraper.get_status()
    status["headless"] = minimax_scraper._headless
    return jsonify(status)

# ===============================================================
# SETTINGS & STATUS
# ===============================================================

@app.route("/api/status")
def app_status():
    """Get overall application status."""
    return jsonify({
        "captcha": captcha_solver.get_status(),
        "minimax_scraper": minimax_scraper.get_status(),
        "api_key": {
            "has_key": bool(_api_key),
            "key_preview": _key_preview(_api_key),
        },
        "minimax_api_key": {
            "has_key": bool(_minimax_api_key),
            "key_preview": _key_preview(_minimax_api_key),
        },
        "proxy": {
            "enabled": proxy_rotator.enabled,
            "total": proxy_rotator.count,
            "active": proxy_rotator.active_count,
        },
        "workers": worker_pool.stats,
        "batch": batch_processor.get_progress() if batch_processor.is_running else None,
        "ffmpeg": find_ffmpeg() is not None,
        "ffmpeg_path": find_ffmpeg(),
    })

@app.route("/api/settings/workers", methods=["POST"])
def set_workers():
    data = request.get_json(force=True)
    count = int(data.get("count", cfg.DEFAULT_WORKER_COUNT))
    worker_pool.set_worker_count(count)
    return jsonify({"workers": count})

@app.route("/api/output/files")
def output_files():
    """List files in output directory."""
    output_dir = str(BASE_DIR / "output")
    if not os.path.isdir(output_dir):
        return jsonify({"files": []})
    files = []
    for f in sorted(os.listdir(output_dir)):
        fp = os.path.join(output_dir, f)
        if os.path.isfile(fp):
            files.append({
                "name": f,
                "size": os.path.getsize(fp),
                "modified": os.path.getmtime(fp),
            })
    return jsonify({"files": files})

@app.route("/api/output/<filename>")
def output_download(filename):
    """Download an output file."""
    output_dir = str(BASE_DIR / "output")
    return send_from_directory(output_dir, filename, as_attachment=True)


# ===============================================================
# MAIN
# ===============================================================

if __name__ == "__main__":
    os.makedirs(str(BASE_DIR / "output"), exist_ok=True)
    os.makedirs(str(BASE_DIR / "uploads"), exist_ok=True)

    port = int(os.environ.get("PORT", 5055))
    log.info("=" * 50)
    log.info("  ElevenLabs Voice Pro")
    log.info("  http://127.0.0.1:%d", port)
    log.info("=" * 50)

    # Integrated VoiceStudio starts this file as a background service. Only open the
    # system browser when explicitly requested for standalone development.
    if os.environ.get("VOICE_PRO_OPEN_BROWSER", "").strip().lower() in ("1", "true", "yes"):
        threading.Timer(1.5, lambda: webbrowser.open(f"http://localhost:{port}")).start()

    def _keep_captcha_warm():
        """Restore the saved Camoufox session and keep one token prefetched."""
        time.sleep(2.0)  # let /captcha-page start listening first
        status = captcha_solver.get_status()
        if status.get("has_saved_login") and not status.get("has_api_key"):
            captcha_solver._headless = False
            captcha_solver.start()
            log.info("Persistent captcha page auto-started from saved login")

    threading.Thread(
        target=_keep_captcha_warm,
        daemon=True,
        name="captcha-auto-start",
    ).start()

    # 127.0.0.1 chứ KHÔNG phải 0.0.0.0: dịch vụ này không có xác thực, mở ra
    # 0.0.0.0 nghĩa là cả LAN gọi được TTS/upload/trạng thái API key.
    host = os.environ.get("VOICE_PRO_HOST", "127.0.0.1")
    app.run(host=host, port=port, debug=False, threaded=True)
