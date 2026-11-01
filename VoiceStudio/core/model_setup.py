"""Kiểm tra & TẢI model nặng khi thiếu — để gói app KHÔNG kèm model 1.8GB, tự
tải lần đầu ở máy mới.

- viXTTS (giọng clone Việt): model.pth ~1.8GB từ HuggingFace `capleaf/viXTTS`.
- Kokoro / faster-whisper: thư viện TỰ tải về HF cache khi dùng lần đầu (không
  cần quản ở đây).

Thư mục model ghi-được lấy từ env VOICESTUDIO_MODELS (app đóng gói set sang
%USERPROFILE%/VoiceStudio/models); các file nhỏ (config/vocab/refs) được 'gieo'
từ bản đóng gói read-only (env VOICESTUDIO_BUNDLED_MODELS) nếu có.
"""
from __future__ import annotations

import os
import shutil
from pathlib import Path

VIXTTS_REPO = "capleaf/viXTTS"
VIXTTS_FILES = ["config.json", "vocab.json", "model.pth"]   # model.pth là file lớn
VIXTTS_BIG = "model.pth"


def models_root() -> Path:
    env = os.environ.get("VOICESTUDIO_MODELS")
    if env:
        return Path(env)
    return Path(__file__).resolve().parent.parent / "models"


def vixtts_dir() -> Path:
    return models_root() / "viXTTS"


def vixtts_ready() -> bool:
    d = vixtts_dir()
    return all((d / f).is_file() for f in VIXTTS_FILES)


def _seed(progress) -> None:
    """Copy file nhỏ (config/vocab/refs) từ bản đóng gói sang thư mục ghi-được."""
    src = os.environ.get("VOICESTUDIO_BUNDLED_MODELS")
    if not src:
        return
    src_vix = Path(src) / "viXTTS"
    if not src_vix.is_dir():
        return
    dst = vixtts_dir()
    dst.mkdir(parents=True, exist_ok=True)
    for name in ("config.json", "vocab.json"):
        s = src_vix / name
        if s.is_file() and not (dst / name).is_file():
            shutil.copy2(s, dst / name)
    srefs, drefs = src_vix / "refs", dst / "refs"
    if srefs.is_dir():
        drefs.mkdir(parents=True, exist_ok=True)
        for f in srefs.iterdir():
            if f.is_file() and not (drefs / f.name).is_file():
                shutil.copy2(f, drefs / f.name)


def download_vixtts(progress=None) -> str:
    """Tải các file viXTTS còn thiếu từ HuggingFace vào thư mục model ghi-được."""
    p = progress or (lambda *_: None)
    _seed(p)
    d = vixtts_dir()
    d.mkdir(parents=True, exist_ok=True)
    (d / "refs").mkdir(exist_ok=True)
    need = [f for f in VIXTTS_FILES if not (d / f).is_file()]
    if not need:
        p("✓ Model viXTTS đã đầy đủ.")
        return str(d)
    try:
        from huggingface_hub import hf_hub_download
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"Thiếu huggingface_hub để tải model: {e}")
    for i, f in enumerate(need, 1):
        extra = " (~1.8GB, chờ vài phút)" if f == VIXTTS_BIG else ""
        p(f"⬇ Đang tải {f} ({i}/{len(need)}){extra}…")
        hf_hub_download(repo_id=VIXTTS_REPO, filename=f, local_dir=str(d))
    if not vixtts_ready():
        raise RuntimeError("Tải model viXTTS chưa đủ file — thử lại.")
    p("✅ Đã tải xong model viXTTS.")
    return str(d)


def status() -> dict:
    return {
        "vixtts": {
            "ready": vixtts_ready(),
            "dir": str(vixtts_dir()),
            "size_mb": 1790,
            "repo": VIXTTS_REPO,
            "note": "Giọng clone Việt. Kokoro/Whisper tự tải khi dùng lần đầu.",
        }
    }
