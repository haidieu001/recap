"""Tách nhạc nền khỏi giọng nói bằng Demucs (như `separate_audio` của Revo).

Dùng cho DUB SẠCH: bỏ giọng gốc, GIỮ nhạc nền, rồi lồng tiếng mới lên nhạc —
thay vì hạ nhỏ tiếng gốc (vẫn nghe lẫn giọng gốc).
"""
from __future__ import annotations

import glob
import os
import subprocess
import sys

from . import ffmpeg_utils as ff


def has_demucs() -> bool:
    try:
        import demucs  # noqa: F401
        return True
    except Exception:  # noqa: BLE001
        return False


def separate_music(src_path: str, out_dir: str, *, progress=None) -> str:
    """Tách audio của `src_path` (video/audio) → trả đường dẫn no_vocals.wav
    (nhạc nền, đã bỏ giọng). Raise nếu Demucs chưa cài / tách lỗi."""
    p = progress or (lambda *_: None)
    if not has_demucs():
        raise RuntimeError("Chưa cài Demucs — pip install demucs.")
    os.makedirs(out_dir, exist_ok=True)
    # Demucs cần audio; trích 44.1k stereo trước.
    wav = os.path.join(out_dir, "for_demucs.wav")
    r0 = ff._run([ff.find_ffmpeg(), "-y", "-i", src_path, "-vn",
                  "-ar", "44100", "-ac", "2", wav])
    if r0.returncode != 0:
        raise RuntimeError(f"Trích audio để tách thất bại:\n{r0.stderr[-800:]}")

    p("Đang tách giọng/nhạc (Demucs)…")
    flags = 0x08000000 if os.name == "nt" else 0
    r = subprocess.run(
        [sys.executable, "-m", "demucs", "--two-stems=vocals", "-d", "cpu",
         "-o", out_dir, wav],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        creationflags=flags)
    if r.returncode != 0:
        raise RuntimeError(f"Demucs tách thất bại:\n{(r.stderr or '')[-1000:]}")

    hits = glob.glob(os.path.join(out_dir, "**", "no_vocals.wav"), recursive=True)
    if not hits:
        raise RuntimeError("Demucs không tạo được no_vocals.wav")
    p("Đã tách xong — giữ nhạc nền, bỏ giọng gốc.")
    return hits[0]
