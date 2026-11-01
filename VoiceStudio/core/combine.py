"""Ghép / kết hợp nhiều clip thành 1 video, và dựng cảnh AI đơn để chèn vào.

- combine_videos(spec): chuẩn hoá từng clip về khung chung rồi nối (cut hoặc
  crossfade) + nhạc nền — dùng cho: trộn video AI với clip quay thật, ghép nhiều
  video AI thành 1 tập dài, chèn cảnh AI vào giữa video có sẵn.
- render_ai_scene(spec): sinh 1 cảnh AI (ảnh + giọng đọc) thành 1 clip mp4, dùng
  chung render_scene_clip với luồng AI Studio để không lệch hình/giọng.
"""
from __future__ import annotations

import hashlib
import os
import shutil
import tempfile
import time
import uuid

from . import ffmpeg_utils as ff


def _noop(*_a):
    pass


def _num(v, default: float) -> float:
    """float() an toàn: None / chuỗi rỗng / rác -> default (không crash job)."""
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _default_out(kind: str = "combined") -> str:
    # Timestamp theo giây làm 2 job đồng thời ghi đè nhau. UUID vẫn giữ tên dễ đọc
    # nhưng bảo đảm mỗi request có đường dẫn riêng, kể cả cùng tiến trình/thread.
    stamp = time.strftime("%Y%m%d_%H%M%S")
    suffix = uuid.uuid4().hex[:8]
    d = os.path.join(os.path.expanduser("~"), "VoiceStudio", "combine")
    return os.path.join(d, f"{kind}_{stamp}_{suffix}.mp4")


def _raw_engine():
    """Engine tối giản (không style) cho cảnh AI khi không chọn engine kênh."""
    from . import aistudio as A
    return A.Engine(id="", name="raw", meta={}, system_prompt="")


def combine_videos(spec: dict, progress=None) -> str:
    """Ghép danh sách clip thành 1 video.

    spec = {
      clips: [{path, start?, end?, mute?, volume?}, ...]  # theo thứ tự
      out_path?: str
      width?, height?: int   # khung đích; bỏ trống -> lấy theo clip đầu
      fps?: int = 30
      transition?: 'cut' | 'fade'   # 'fade' = crossfade giữa các clip
      xfade_dur?: float = 0.5
      bgm?: str                # đường dẫn nhạc nền
      bgm_volume?: float = 0.12
    }
    Trả về out_path.
    """
    p = progress or _noop
    raw = spec.get("clips") or []
    clips = []
    for c in raw:
        c = c if isinstance(c, dict) else {"path": c}
        cp = c.get("path")
        if cp and os.path.exists(cp):
            clips.append(c)
    if not clips:
        raise ValueError("Không có clip hợp lệ để ghép.")

    # spec là JSON thô từ UI: null/chuỗi rác không được làm nổ int()/float()
    fps = int(_num(spec.get("fps"), 30) or 30)
    W = int(_num(spec.get("width"), 0))
    H = int(_num(spec.get("height"), 0))
    if not W or not H:
        info = ff.probe_video(clips[0]["path"])
        W = W or info["width"] or 1280
        H = H or info["height"] or 720
    W -= W % 2
    H -= H % 2

    tmp = tempfile.mkdtemp(prefix="combine_")
    try:
        norm = []
        for i, c in enumerate(clips):
            p(f"Chuẩn hoá clip {i+1}/{len(clips)}…")
            src = c["path"]
            vol = 0.0 if c.get("mute") else _num(c.get("volume"), 1.0)
            # cắt đoạn nếu clip có start/end (kiểm tra hợp lệ, không nuốt lỗi)
            start = c.get("start")
            end = c.get("end")
            if start is not None or end is not None:
                full = ff.get_duration(src)
                if full <= 0:
                    raise ValueError(f"Không đọc được độ dài clip để cắt: {src}")
                s = _num(start, 0.0)
                e = _num(end, full) if end is not None else full
                if s < 0 or s >= full:
                    raise ValueError(
                        f"Mốc cắt start ({s:.2f}s) nằm ngoài độ dài clip ({full:.2f}s).")
                if e <= s:
                    raise ValueError(
                        f"Vùng cắt không hợp lệ: end ({e:.2f}s) phải lớn hơn start ({s:.2f}s).")
                e = min(e, full)
                cutp = os.path.join(tmp, f"cut{i:03d}.mp4")
                ff.cut_segment(src, s, e - s, cutp, fps=fps)
                src = cutp
            outp = os.path.join(tmp, f"n{i:03d}.mp4")
            ff.normalize_clip(src, outp, width=W, height=H, fps=fps,
                              audio_volume=vol)
            norm.append(outp)

        stitched = os.path.join(tmp, "stitched.mp4")
        transition = (spec.get("transition") or "cut").lower()
        if transition in ("fade", "crossfade", "xfade") and len(norm) >= 2:
            p("Nối các clip (chuyển cảnh mờ)…")
            ff.concat_clips_xfade(norm, stitched,
                                  xfade_dur=_num(spec.get("xfade_dur"), 0.5))
        else:
            p("Nối các clip…")
            ff.concat_scenes(norm, stitched)
        cur = stitched

        bgm = spec.get("bgm")
        if bgm and os.path.exists(bgm):
            p("Ghép nhạc nền…")
            withbg = os.path.join(tmp, "bg.mp4")
            ff.add_background_music(cur, bgm, withbg,
                                    music_volume=_num(spec.get("bgm_volume"), 0.12))
            cur = withbg

        out_path = spec.get("out_path") or _default_out()
        os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
        shutil.copy(cur, out_path)
        p(f"✅ Hoàn tất: {out_path}")
        return out_path
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def render_ai_scene(spec: dict, progress=None) -> str:
    """Sinh 1 cảnh AI (ảnh + giọng đọc) -> 1 clip mp4 để chèn vào danh sách ghép.

    spec = {narration, visual|image_prompt, engine_id?, image_provider?,
            image_api_key?, tts_provider?, tts_voice?, tts_api_key?,
            width?, height?, fps?, transitions?, anchor?, out_path?}
    Trả về out_path.
    """
    from . import aistudio as A
    p = progress or _noop

    narration = (spec.get("narration") or "").strip()
    visual = (spec.get("visual") or spec.get("image_prompt") or "").strip()
    if not narration:
        raise ValueError("Cảnh AI cần lời đọc (narration).")

    engine_id = spec.get("engine_id") or ""
    try:
        engine = A.load_engine(engine_id) if engine_id else _raw_engine()
    except Exception:  # noqa: BLE001
        engine = _raw_engine()

    if spec.get("width") and spec.get("height"):
        w, h = int(spec["width"]), int(spec["height"])
    else:
        w, h = engine.size()
    w -= w % 2
    h -= h % 2

    job = A.AiStudioJob(
        engine_id=engine_id, idea=narration[:60], out_path="",
        image_provider=spec.get("image_provider", "pollinations"),
        image_api_key=spec.get("image_api_key"),
        tts_provider=spec.get("tts_provider", "edge"),
        tts_voice=spec.get("tts_voice", "vi-VN-NamMinhNeural"),
        tts_api_key=spec.get("tts_api_key"),
        transitions=bool(spec.get("transitions", True)),
    )
    sc = A.Scene(narration=narration, visual=visual)
    fade = 0.18 if job.transitions else 0.0
    # seed ỔN ĐỊNH giữa các lần chạy (hash() built-in bị salt theo tiến trình
    # -> cùng text lại ra ảnh khác sau khi khởi động lại).
    seed_base = int(hashlib.md5((visual or narration).encode("utf-8")).hexdigest(), 16) % 100000

    out_path = spec.get("out_path") or _default_out("scene")
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    p("Đang dựng cảnh AI (ảnh + giọng)…")
    tmpdir = tempfile.mkdtemp(prefix="scene_")
    try:
        A.render_scene_clip(sc, out_path, engine=engine, job=job,
                            anchor=spec.get("anchor", ""), size=(w, h),
                            index=0, seed_base=seed_base, fade=fade,
                            tmpdir=tmpdir, progress=p)
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)
    p(f"✅ Xong cảnh AI: {out_path}")
    return out_path
