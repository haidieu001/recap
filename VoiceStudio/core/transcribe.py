"""Nhận dạng giọng nói (speech-to-text) bằng faster-whisper, chạy local."""
from __future__ import annotations

import gc
import os
import tempfile
import threading

from .ffmpeg_utils import extract_audio
from .subtitles import Segment

_MODEL_CACHE: dict = {}
_MODEL_LOCK = threading.Lock()


def _get_model(model_size: str, device: str, compute_type: str):
    key = (model_size, device, compute_type)
    # Lock: nhiều thread cùng gọi lần đầu -> nạp N bản model song song (OOM).
    with _MODEL_LOCK:
        if key not in _MODEL_CACHE:
            from faster_whisper import WhisperModel
            # Giới hạn cpu_threads để tránh MKL/OpenMP cấp phát quá nhiều buffer song song gây tràn RAM (mkl_malloc)
            threads = min(4, os.cpu_count() or 4) if device == "cpu" else 0
            _MODEL_CACHE[key] = WhisperModel(
                model_size, device=device, compute_type=compute_type,
                cpu_threads=threads, num_workers=1
            )
        return _MODEL_CACHE[key]


def _clear_model(model_size: str, device: str, compute_type: str):
    with _MODEL_LOCK:
        _MODEL_CACHE.pop((model_size, device, compute_type), None)
    gc.collect()


def transcribe(
    media_path: str,
    *,
    model_size: str = "small",      # tiny/base/small/medium/large-v3
    language: str | None = None,    # None = tự nhận diện
    device: str = "auto",           # "cuda" nếu có GPU, "cpu" nếu không
    compute_type: str | None = None,
    word_timestamps: bool = False,
    progress=None,
) -> tuple[list[Segment], str]:
    """Trả về (danh sách Segment, mã ngôn ngữ nhận diện được)."""
    if device == "auto":
        try:
            import torch
            device = "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:
            device = "cpu"
    if compute_type is None:
        compute_type = "float16" if device == "cuda" else "int8"

    tmp_wav = os.path.join(tempfile.gettempdir(),
                           f"vs_{os.getpid()}_{abs(hash(media_path)) % 99999}.wav")

    # Danh sách model thử nghiệm (tự động hạ cấp nếu RAM không đủ / mkl_malloc lỗi)
    models_to_try = [model_size]
    if model_size in ("large-v3", "large-v2", "large", "medium"):
        if "small" not in models_to_try:
            models_to_try.append("small")
        if "base" not in models_to_try:
            models_to_try.append("base")

    try:
        extract_audio(media_path, tmp_wav)

        for attempt_idx, cur_model in enumerate(models_to_try):
            try:
                if attempt_idx > 0 and progress:
                    progress(f"⚠ RAM không đủ cho mô hình {model_size}, tự động chuyển sang mô hình '{cur_model}' nhẹ hơn…")
                elif progress:
                    progress(f"Đang nhận dạng giọng nói với Whisper ({cur_model}, {device})…")

                model = _get_model(cur_model, device, compute_type)
                seg_iter, info = model.transcribe(
                    tmp_wav, language=language, word_timestamps=word_timestamps,
                    vad_filter=True,
                )

                segments: list[Segment] = []
                for s in seg_iter:
                    segments.append(Segment(start=s.start, end=s.end, text=s.text.strip()))
                    if progress and len(segments) % 5 == 0:
                        progress(f"Đã nhận dạng {len(segments)} câu… ({s.end:.0f}s)")

                return segments, info.language

            except Exception as e:
                err_msg = str(e).lower()
                is_oom = ("mkl_malloc" in err_msg or "allocate memory" in err_msg or
                          "out of memory" in err_msg or "std::bad_alloc" in err_msg or
                          isinstance(e, MemoryError))
                if is_oom and attempt_idx < len(models_to_try) - 1:
                    _clear_model(cur_model, device, compute_type)
                    continue
                raise
    finally:
        try:
            os.remove(tmp_wav)
        except OSError:
            pass

    return [], "vi"


def transcribe_words(
    media_path: str,
    *,
    model_size: str = "base",
    language: str | None = None,
    device: str = "auto",
    progress=None,
) -> list[tuple[float, float, str]]:
    """Mốc thời gian TỪNG TỪ [(start, end, word), ...] — dùng cho caption
    word-by-word kiểu video short (chạy trên file TTS nên rất chính xác)."""
    if device == "auto":
        try:
            import torch
            device = "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:
            device = "cpu"
    compute_type = "float16" if device == "cuda" else "int8"
    if progress:
        progress(f"Đang lấy mốc từng từ (Whisper {model_size})…")

    tmp_wav = os.path.join(tempfile.gettempdir(),
                           f"vs_w_{os.getpid()}_{abs(hash(media_path)) % 99999}.wav")
    words: list[tuple[float, float, str]] = []
    try:
        extract_audio(media_path, tmp_wav)
        model = _get_model(model_size, device, compute_type)
        seg_iter, _info = model.transcribe(
            tmp_wav, language=language, word_timestamps=True, vad_filter=False,
        )
        for s in seg_iter:
            for w in (s.words or []):
                token = (w.word or "").strip()
                if token:
                    words.append((float(w.start), float(w.end), token))
    finally:
        try:
            os.remove(tmp_wav)
        except OSError:
            pass
    return words
