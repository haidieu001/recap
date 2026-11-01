"""Tiện ích ffmpeg: tìm ffmpeg, tách/ghép audio, hạ tiếng nền (ducking)."""
from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
from pathlib import Path

# Ưu tiên ffmpeg đi kèm, rồi ffmpeg trong PATH, rồi một vài vị trí quen thuộc.
_CANDIDATES = [
    os.environ.get("VOICESTUDIO_FFMPEG"),
    str(Path(__file__).resolve().parent.parent / "bin" / "ffmpeg.exe"),
    r"C:\ffmpeg\ffmpeg.exe",
    r"C:\Users\USA\Downloads\RecapVid-v1.3.1\RecapVid\ffmpeg\ffmpeg.exe",
]


def find_ffmpeg() -> str:
    for c in _CANDIDATES:
        if c and Path(c).exists():
            return c
    found = shutil.which("ffmpeg")
    if found:
        return found
    raise FileNotFoundError(
        "Không tìm thấy ffmpeg. Cài ffmpeg hoặc đặt biến môi trường VOICESTUDIO_FFMPEG."
    )


def _ffprobe() -> str | None:
    ff = find_ffmpeg()
    probe = str(Path(ff).with_name("ffprobe.exe"))
    if Path(probe).exists():
        return probe
    return shutil.which("ffprobe")


_ML_ENV_PREFIXES = ("OMP_", "KMP_", "MKL_", "OPENBLAS_", "GOMP_",
                    "NUMEXPR_", "CT2_", "VECLIB_", "BLIS_")


def _ffmpeg_env() -> dict:
    """Env cho ffmpeg đã GỠ biến runtime ML (Intel OpenMP/MKL/ctranslate2).

    Sau khi faster-whisper (ctranslate2) / torch nạp trong tiến trình, các biến
    threading này khiến libx264 trong ffmpeg-con báo 'malloc failed' dù thừa RAM
    -> mọi câu conform/cắt đoạn thất bại (giọng biến mất -> chỉ còn hum 'réo').
    """
    e = dict(os.environ)
    for k in list(e):
        if k.startswith(_ML_ENV_PREFIXES):
            e.pop(k, None)
    return e


def _run(args: list[str]) -> subprocess.CompletedProcess:
    # creationflags để không bật cửa sổ console trên Windows.
    flags = 0x08000000 if os.name == "nt" else 0
    return subprocess.run(
        args, capture_output=True, text=True, encoding="utf-8",
        errors="replace", creationflags=flags, env=_ffmpeg_env(),
    )


def get_duration(media_path: str) -> float:
    """Trả về độ dài (giây) của video/audio."""
    probe = _ffprobe()
    if probe:
        p = _run([probe, "-v", "quiet", "-print_format", "json",
                  "-show_format", media_path])
        try:
            return float(json.loads(p.stdout)["format"]["duration"])
        except Exception:
            pass
    # fallback: đọc từ stderr của ffmpeg
    ff = find_ffmpeg()
    p = _run([ff, "-i", media_path])
    for line in p.stderr.splitlines():
        if "Duration" in line:
            t = line.split("Duration:")[1].split(",")[0].strip()
            parts = t.split(":")
            try:                      # "N/A" (container hỏng/stream thô) -> 0.0
                if len(parts) != 3:
                    return 0.0
                h, m, s = parts
                return int(h) * 3600 + int(m) * 60 + float(s)
            except (ValueError, TypeError):
                return 0.0
    return 0.0


def has_audio_stream(media_path: str) -> bool:
    probe = _ffprobe()
    if probe:
        p = _run([probe, "-v", "quiet", "-select_streams", "a",
                  "-show_entries", "stream=index", "-of", "csv=p=0", media_path])
        return bool(p.stdout.strip())
    # Không có ffprobe -> đọc từ stderr ffmpeg (thay vì giả định True, tránh map
    # '0:a:0' vào stream không tồn tại làm ffmpeg vỡ trên video câm).
    p = _run([find_ffmpeg(), "-i", media_path])
    return ": Audio:" in p.stderr


def extract_audio(video_path: str, out_wav: str, sr: int = 16000) -> str:
    """Tách audio ra WAV mono (dùng cho nhận dạng giọng)."""
    ff = find_ffmpeg()
    p = _run([ff, "-y", "-i", video_path, "-vn", "-ac", "1",
              "-ar", str(sr), "-c:a", "pcm_s16le", out_wav])
    if p.returncode != 0:
        raise RuntimeError(f"Tách audio thất bại:\n{p.stderr[-1500:]}")
    return out_wav


def mux_voiceover(
    video_path: str,
    voice_path: str,
    out_path: str,
    *,
    mode: str = "duck",        # "duck" | "replace" | "mix"
    music_volume: float = 0.18,  # âm lượng tiếng gốc khi mode=mix
    voice_gain: float = 1.0,
    duck_threshold: float = 0.03,
    duck_ratio: float = 8.0,
    progress=None,
) -> str:
    """Ghép giọng đọc (voice_path) vào video.

    mode:
      - "replace": bỏ hoàn toàn tiếng gốc, chỉ còn giọng đọc.
      - "mix": trộn giọng đọc với tiếng gốc đã giảm cố định (music_volume).
      - "duck": tự động hạ tiếng gốc mỗi khi có giọng đọc (sidechaincompress).
    """
    ff = find_ffmpeg()
    orig_has_audio = has_audio_stream(video_path)

    if mode == "replace" or not orig_has_audio:
        args = [ff, "-y", "-i", video_path, "-i", voice_path,
                "-map", "0:v:0", "-map", "1:a:0",
                "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
                "-shortest", out_path]
    else:
        if mode == "mix":
            fc = (
                f"[0:a]volume={music_volume}[bg];"
                f"[1:a]volume={voice_gain}[vo];"
                f"[bg][vo]amix=inputs=2:duration=first:dropout_transition=0[a]"
            )
        else:  # duck
            fc = (
                f"[1:a]volume={voice_gain},asplit=2[vo][sc];"
                f"[0:a][sc]sidechaincompress=threshold={duck_threshold}:"
                f"ratio={duck_ratio}:attack=5:release=300[bgd];"
                f"[bgd][vo]amix=inputs=2:duration=first:dropout_transition=0:"
                f"weights=1 2[a]"
            )
        args = [ff, "-y", "-i", video_path, "-i", voice_path,
                "-filter_complex", fc,
                "-map", "0:v:0", "-map", "[a]",
                "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
                "-shortest", out_path]

    if progress:
        progress("Đang ghép giọng đọc vào video…")
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Ghép video thất bại:\n{p.stderr[-1500:]}")
    return out_path


def mux_with_regions(
    video_path: str,
    voice_path: str,
    out_path: str,
    *,
    regions: list[tuple[float, float]],
    base_volume: float = 0.0,
    region_volume: float = 1.0,
    voice_gain: float = 1.0,
    progress=None,
) -> str:
    """Ghép giọng vào video NHƯNG giữ tiếng gốc TO ở các VÙNG chỉ định (timeline).
    Ngoài vùng: tiếng gốc = base_volume (0 = tắt như 'replace'). Trong vùng:
    region_volume. Dùng cho 'kéo chọn vùng bật tiếng gốc' của trình biên tập."""
    ff = find_ffmpeg()
    if progress:
        progress("Đang ghép giọng + giữ tiếng gốc theo vùng…")
    if not has_audio_stream(video_path) or not regions:
        return mux_voiceover(video_path, voice_path, out_path,
                             mode="replace", progress=progress)
    conds = "+".join(f"between(t,{a:.3f},{b:.3f})" for a, b in regions)
    expr = f"if(gt({conds},0),{region_volume},{base_volume})"
    fc = (f"[0:a]volume='{expr}':eval=frame[bg];"
          f"[1:a]volume={voice_gain}[vo];"
          f"[bg][vo]amix=inputs=2:duration=first:dropout_transition=0[a]")
    args = [ff, "-y", "-i", video_path, "-i", voice_path,
            "-filter_complex", fc, "-map", "0:v:0", "-map", "[a]",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Ghép theo vùng thất bại:\n{p.stderr[-1500:]}")
    return out_path


def concat_audio_segments(segments: list[tuple[float, str]], total_dur: float,
                          out_path: str) -> str:
    """Đặt nhiều đoạn audio vào đúng mốc thời gian trên một track im lặng.

    segments: danh sách (start_seconds, audio_file).
    total_dur: độ dài tổng của track (giây).
    """
    ff = find_ffmpeg()
    if not segments:
        raise ValueError("Không có đoạn audio nào để ghép.")

    inputs: list[str] = []
    for _, f in segments:
        inputs += ["-i", f]

    parts = []
    labels = []
    for i, (start, _) in enumerate(segments):
        ms = int(start * 1000)
        parts.append(f"[{i}:a]adelay={ms}|{ms}[a{i}]")
        labels.append(f"[a{i}]")
    mix = "".join(labels) + f"amix=inputs=len:duration=longest:dropout_transition=0[m]"
    # amix chuẩn hoá âm lượng theo số input -> bù lại bằng volume.
    fc = ";".join(parts) + ";" + mix.replace("len", str(len(segments))) + \
        f";[m]volume={len(segments)},apad=whole_dur={total_dur}[out]"

    args = [ff, "-y", *inputs, "-filter_complex", fc,
            "-map", "[out]", "-t", str(total_dur),
            "-c:a", "pcm_s16le", out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Ghép các đoạn giọng thất bại:\n{p.stderr[-1500:]}")
    return out_path


def fit_audio_to_duration(audio_path: str, target_dur: float, out_path: str,
                          max_speedup: float = 1.6) -> str:
    """Co/giãn tốc độ một đoạn audio để vừa với target_dur (dùng cho dubbing).

    Giữ cao độ giọng nói bằng atempo. Không kéo chậm quá 1.0 để tránh méo,
    chỉ tăng tốc tối đa max_speedup.
    """
    ff = find_ffmpeg()
    cur = get_duration(audio_path)
    if cur <= 0 or target_dur <= 0:
        return audio_path
    tempo = cur / target_dur
    tempo = max(1.0, min(max_speedup, tempo))  # chỉ nén khi giọng dài hơn khung
    if abs(tempo - 1.0) < 0.02:
        return audio_path
    args = [ff, "-y", "-i", audio_path, "-filter:a", f"atempo={tempo:.4f}",
            out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Co giãn audio thất bại:\n{p.stderr[-1500:]}")
    return out_path


def make_recap_clip(
    video_path: str,
    start: float,
    dur: float,
    voice_path: str,
    out_path: str,
    *,
    mode: str = "replace",       # "replace" (chỉ giọng recap) | "mix" (giữ tiếng gốc nhỏ)
    orig_volume: float = 0.12,
    voice_gain: float = 1.0,
    fps: int = 30,
) -> str:
    """Cắt đoạn [start, start+dur] của video gốc và gắn giọng recap của cảnh đó.

    Độ dài clip = dur (thường = độ dài giọng đọc), giữ nguyên độ phân giải video
    gốc, chuẩn hoá codec (h264+aac) để nối liền với các cảnh khác.
    """
    ff = find_ffmpeg()
    ss = f"{max(0.0, start):.3f}"
    t = f"{max(0.3, dur):.3f}"
    vg = "" if abs(voice_gain - 1.0) < 0.01 else f"volume={voice_gain:.3f},"
    common_v = ["-c:v", "libx264", "-preset", "veryfast", "-r", str(fps),
                "-pix_fmt", "yuv420p"]

    if mode == "mix" and has_audio_stream(video_path):
        # giọng recap (apad) làm chuẩn độ dài; tiếng gốc trộn dưới. duration=longest
        # + apad để KHÔNG cắt cụt giọng khi đoạn cuối video ngắn hơn giọng (-t cắt dư).
        fc = (f"[0:a]volume={orig_volume}[bg];"
              f"[1:a]{vg}apad[vo];"
              f"[bg][vo]amix=inputs=2:duration=longest:dropout_transition=0[a]")
        args = [ff, "-y", "-ss", ss, "-i", video_path, "-i", voice_path,
                "-t", t, "-filter_complex", fc,
                "-map", "0:v:0", "-map", "[a]",
                *common_v, "-c:a", "aac", "-b:a", "192k", out_path]
    else:  # replace: bỏ tiếng gốc, chỉ còn giọng recap
        args = [ff, "-y", "-ss", ss, "-i", video_path, "-i", voice_path,
                "-t", t, "-map", "0:v:0", "-map", "1:a:0",
                "-af", f"{vg}apad",
                *common_v, "-c:a", "aac", "-b:a", "192k", out_path]

    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Cắt cảnh recap thất bại:\n{p.stderr[-1500:]}")
    return out_path


def _atempo_chain(ratio: float) -> str:
    """Chuỗi atempo cho tỉ lệ tốc độ bất kỳ (atempo chỉ nhận 0.5–2.0 mỗi tầng)."""
    ratio = max(0.25, min(4.0, ratio))
    parts = []
    r = ratio
    while r > 2.0:
        parts.append("atempo=2.0"); r /= 2.0
    while r < 0.5:
        parts.append("atempo=0.5"); r /= 0.5
    parts.append(f"atempo={r:.4f}")
    return ",".join(parts)


def conform_clip(
    video_path: str,
    src_start: float,
    src_len: float,
    target_dur: float,
    voice_path: str,
    out_path: str,
    *,
    mode: str = "replace",       # replace | mix
    orig_volume: float = 0.12,
    voice_gain: float = 1.0,     # âm lượng giọng đọc (mixer)
    fps: int = 30,
    smooth: bool = False,        # mci: nội suy khung khi kéo chậm (mượt, nặng CPU)
    bg_audio_path: str = "",     # nhạc đã tách (Demucs) làm nền thay tiếng gốc
) -> str:
    """KHỚP HÌNH: co/giãn đoạn video [src_start, src_start+src_len] cho khớp độ dài
    giọng đọc (target_dur), giữ NGUYÊN lời (không cắt tiếng). Đây là bản dựng của
    bước conform_video (Revo). factor>1 = kéo chậm video, factor<1 = tua nhanh.
    Nếu video sau co giãn vẫn ngắn hơn giọng -> đóng băng khung cuối (tpad)."""
    ff = find_ffmpeg()
    src_len = max(0.2, src_len)
    target_dur = max(0.3, target_dur)
    factor = target_dur / src_len                       # hệ số setpts
    vg = "" if abs(voice_gain - 1.0) < 0.01 else f"volume={voice_gain:.3f},"

    vfilters = [f"setpts={factor:.5f}*PTS"]
    # NỘI SUY KHUNG khi KÉO CHẬM (factor>1) để hết giật — 3 tầng:
    #   mci (mượt nhất, nặng) / blend nhẹ tự bật khi chậm mạnh / fps thường.
    if factor > 1.08:
        if smooth:
            vfilters.append(
                f"minterpolate=fps={fps}:mi_mode=mci:mc_mode=aobmc:"
                f"me_mode=bidir:vsbmc=1:scd=none")
        elif factor > 1.6:      # chậm >1.6x mà không bật mci -> blend nhẹ (rẻ, đỡ giật)
            vfilters.append(f"minterpolate=fps={fps}:mi_mode=blend")
        else:
            vfilters.append(f"fps={fps}")
    else:
        vfilters.append(f"fps={fps}")
    # đóng băng khung cuối để lấp đủ target nếu thiếu; -t sẽ cắt nếu dư
    vfilters.append(f"tpad=stop_mode=clone:stop_duration={target_dur:.3f}")
    vfilters.append("format=yuv420p")
    vf = ",".join(vfilters)
    common_v = ["-c:v", "libx264", "-preset", "veryfast", "-r", str(fps)]

    use_music = bool(bg_audio_path) and os.path.exists(bg_audio_path)
    if mode == "mix" and (use_music or has_audio_stream(video_path)):
        # nền của đoạn (nhạc đã tách NẾU có, KHÔNG thì tiếng gốc) -> atempo cho
        # vừa target -> chỉnh âm lượng -> trộn dưới giọng đọc.
        a_ratio = src_len / target_dur                  # tốc độ audio để dài = target
        bg_stream = "[2:a]" if use_music else "[0:a]"
        # ÉP nền dài ĐÚNG target_dur (apad + atrim) rồi mới amix: nếu nhạc bị
        # cắt ngắn (seek quá cuối) hoặc atempo bị kẹp sàn 0.25 (kéo chậm cực),
        # nền vẫn phủ đủ -> KHÔNG cắt cụt giọng đọc. Voice đứng đầu để duration
        # theo giọng; nền đã = target nên không rút ngắn.
        fc = (f"[0:v]{vf}[v];"
              f"{bg_stream}{_atempo_chain(a_ratio)},volume={orig_volume},"
              f"apad,atrim=0:{target_dur:.3f}[bg];"
              f"[1:a]{vg}apad,atrim=0:{target_dur:.3f}[vo];"
              f"[vo][bg]amix=inputs=2:duration=longest:dropout_transition=0[a]")
        args = [ff, "-y", "-ss", f"{src_start:.3f}", "-t", f"{src_len:.3f}",
                "-i", video_path, "-i", voice_path]
        if use_music:   # input 2 = nhạc, cùng đoạn [src_start, src_len]
            args += ["-ss", f"{src_start:.3f}", "-t", f"{src_len:.3f}", "-i", bg_audio_path]
        args += ["-filter_complex", fc, "-map", "[v]", "-map", "[a]",
                 "-t", f"{target_dur:.3f}", *common_v,
                 "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2", out_path]
    else:  # replace: chỉ giọng đọc
        args = [ff, "-y", "-ss", f"{src_start:.3f}", "-t", f"{src_len:.3f}",
                "-i", video_path, "-i", voice_path,
                "-vf", vf, "-map", "0:v:0", "-map", "1:a:0", "-af", f"{vg}apad",
                "-t", f"{target_dur:.3f}", *common_v,
                "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2", out_path]

    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Khớp hình cảnh thất bại:\n{p.stderr[-1500:]}")
    return out_path


def change_speed(video_path: str, out_path: str, speed: float, *,
                 fps: int = 30) -> str:
    """Đổi tốc độ TOÀN video + audio (giữ cao độ). speed>1 = nhanh hơn.
    Dùng cho 'Làm chậm video' (speed=0.85/0.90) và 'Tăng tốc toàn video'."""
    ff = find_ffmpeg()
    speed = max(0.5, min(2.0, speed))
    if abs(speed - 1.0) < 0.01:
        if out_path != video_path:
            shutil.copy(video_path, out_path)
        return out_path
    pts = 1.0 / speed
    v = f"setpts={pts:.5f}*PTS,format=yuv420p"
    fc = f"[0:v]{v}[v]"
    maps = ["-map", "[v]"]
    if has_audio_stream(video_path):
        fc += f";[0:a]{_atempo_chain(speed)}[a]"
        maps += ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"]
    args = [ff, "-y", "-i", video_path, "-filter_complex", fc, *maps,
            "-c:v", "libx264", "-preset", "veryfast", "-r", str(fps), out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Đổi tốc độ video thất bại:\n{p.stderr[-1500:]}")
    return out_path


def cut_segment(video_path: str, start: float, dur: float, out_path: str,
                *, fps: int = 30, keep_audio: bool = True,
                audio_volume: float = 1.0, bg_audio_path: str = "") -> str:
    """Cắt đoạn [start, start+dur] giữ NGUYÊN tốc độ; audio gốc (hoặc câm nếu
    keep_audio=False / video không tiếng). Chuẩn hoá codec để nối với clip khác.
    Dùng cho khoảng lặng giữa các câu khi lồng tiếng theo dòng (film dubbing).
    bg_audio_path: nếu có -> dùng NHẠC đã tách (Demucs, bỏ giọng gốc) làm audio
    đoạn này thay tiếng gốc (giữ nhạc, bỏ giọng nói)."""
    ff = find_ffmpeg()
    common = ["-c:v", "libx264", "-preset", "veryfast", "-r", str(fps),
              "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
              "-ar", "44100", "-ac", "2"]
    use_music = bool(bg_audio_path) and os.path.exists(bg_audio_path)
    if use_music:
        # nhạc tách làm audio; apad để nếu nhạc ngắn hơn đoạn thì đệm im lặng
        # (KHÔNG dùng -shortest — nó để nhạc ngắn cắt cụt VIDEO). -t giữ đúng dur.
        vol = f"volume={audio_volume}," if audio_volume != 1.0 else ""
        args = [ff, "-y", "-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", video_path,
                "-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", bg_audio_path,
                "-map", "0:v:0", "-map", "1:a:0", "-af", f"{vol}apad", "-t", f"{dur:.3f}",
                *common, out_path]
    elif keep_audio and has_audio_stream(video_path):
        af = [] if audio_volume == 1.0 else ["-af", f"volume={audio_volume}"]
        args = [ff, "-y", "-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", video_path,
                "-map", "0:v:0", "-map", "0:a:0", *af, "-t", f"{dur:.3f}",
                *common, out_path]
    else:  # ghép track im lặng để nối clip đồng nhất
        args = [ff, "-y", "-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", video_path,
                "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
                "-map", "0:v:0", "-map", "1:a:0", "-t", f"{dur:.3f}", "-shortest",
                *common, out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Cắt đoạn thất bại:\n{p.stderr[-1500:]}")
    return out_path


# ==================== DỰNG VIDEO FACELESS (AI Studio) ====================

def ken_burns_scene(
    image_path: str,
    audio_path: str,
    out_path: str,
    *,
    duration: float,
    size: tuple[int, int] = (1280, 720),
    fps: int = 30,
    zoom_in: bool = True,
    fade: float = 0.0,
) -> str:
    """1 cảnh: ảnh tĩnh + hiệu ứng Ken Burns (pan/zoom chậm), dài = duration,
    kèm audio (giọng đọc của cảnh). fade>0 = mờ dần vào/ra ở 2 đầu cảnh
    (transition dip-to-black, không lệch tiếng). Xuất mp4 h264+aac."""
    ff = find_ffmpeg()
    w, h = size
    frames = max(1, int(duration * fps))
    # phóng to nền để zoom mượt, zoompan trên khung lớn rồi scale về size.
    if zoom_in:
        z = "min(zoom+0.0010,1.35)"
    else:
        z = "if(lte(zoom,1.0),1.35,max(1.001,zoom-0.0010))"
    vf = (
        f"scale={w*3}:{h*3}:force_original_aspect_ratio=increase,"
        f"crop={w*3}:{h*3},"
        f"zoompan=z='{z}':d={frames}:s={w}x{h}:fps={fps}:"
        f"x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)',"
        f"setsar=1"
    )
    if fade > 0 and duration > 2 * fade + 0.1:
        vf += (f",fade=t=in:st=0:d={fade:.2f}"
               f",fade=t=out:st={duration - fade:.2f}:d={fade:.2f}")
    vf += ",format=yuv420p"
    args = [ff, "-y", "-loop", "1", "-i", image_path, "-i", audio_path,
            "-vf", vf, "-t", f"{duration:.3f}",
            "-c:v", "libx264", "-preset", "veryfast", "-r", str(fps),
            "-c:a", "aac", "-b:a", "192k", "-pix_fmt", "yuv420p",
            "-shortest", out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Dựng cảnh thất bại:\n{p.stderr[-1500:]}")
    return out_path


def concat_scenes(scene_paths: list[str], out_path: str) -> str:
    """Nối nhiều cảnh mp4 (cùng codec) thành 1 video."""
    ff = find_ffmpeg()
    listfile = out_path + ".txt"
    with open(listfile, "w", encoding="utf-8") as f:
        for p in scene_paths:
            # escape dấu nháy đơn cho concat demuxer ('\'' ) — vd user 'O\'Brien'
            safe = p.replace(chr(92), "/").replace("'", "'\\''")
            f.write(f"file '{safe}'\n")
    args = [ff, "-y", "-f", "concat", "-safe", "0", "-i", listfile,
            "-c", "copy", out_path]
    p = _run(args)
    if p.returncode != 0:
        # thử re-encode nếu copy lỗi (khác param nhỏ)
        args = [ff, "-y", "-f", "concat", "-safe", "0", "-i", listfile,
                "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", out_path]
        p = _run(args)
    try:
        os.remove(listfile)
    except OSError:
        pass
    if p.returncode != 0:
        raise RuntimeError(f"Nối cảnh thất bại:\n{p.stderr[-1500:]}")
    return out_path


def add_background_music(video_path: str, music_path: str, out_path: str,
                         *, music_volume: float = 0.12) -> str:
    """Trộn nhạc nền (âm lượng nhỏ) dưới giọng đọc đã có sẵn trong video."""
    ff = find_ffmpeg()
    fc = (
        f"[1:a]volume={music_volume},aloop=loop=-1:size=2e9[bg];"
        f"[0:a][bg]amix=inputs=2:duration=first:dropout_transition=0[a]"
    )
    args = [ff, "-y", "-i", video_path, "-i", music_path,
            "-filter_complex", fc, "-map", "0:v", "-map", "[a]",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Ghép nhạc nền thất bại:\n{p.stderr[-1500:]}")
    return out_path


# ==================== GHÉP / KẾT HỢP NHIỀU CLIP ====================

def probe_video(media_path: str) -> dict:
    """Thông tin nhanh của 1 video: {width,height,fps,duration,has_audio}."""
    info = {"width": 0, "height": 0, "fps": 30.0,
            "duration": 0.0, "has_audio": True}
    probe = _ffprobe()
    if probe:
        p = _run([probe, "-v", "quiet", "-print_format", "json",
                  "-show_streams", "-show_format", media_path])
        try:
            data = json.loads(p.stdout)
            for st in data.get("streams", []):
                if st.get("codec_type") == "video" and not info["width"]:
                    info["width"] = int(st.get("width") or 0)
                    info["height"] = int(st.get("height") or 0)
                    fr = st.get("avg_frame_rate") or st.get("r_frame_rate") or "30/1"
                    try:
                        num, den = fr.split("/")
                        info["fps"] = (float(num) / float(den)) if float(den) else 30.0
                    except Exception:
                        pass
            info["has_audio"] = any(
                s.get("codec_type") == "audio" for s in data.get("streams", []))
            info["duration"] = float(data.get("format", {}).get("duration") or 0.0)
        except Exception:
            pass
    if not info["duration"]:
        info["duration"] = get_duration(media_path)
    return info


def normalize_clip(video_path: str, out_path: str, *, width: int, height: int,
                   fps: int = 30, audio_volume: float = 1.0) -> str:
    """Chuẩn hoá 1 clip về khung width×height (scale giữ tỉ lệ + pad nền đen),
    setsar=1, fps cố định, h264/yuv420p + aac 44100/2ch. Clip câm sẽ được chèn
    track im lặng để nối/crossfade không lỗi. Chạy TRƯỚC khi ghép nhiều clip
    lệch kích thước / tốc độ khung (vì concat_scenes không tự chuẩn hoá)."""
    ff = find_ffmpeg()
    vf = (f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
          f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black,"
          f"setsar=1,fps={fps},format=yuv420p")
    if has_audio_stream(video_path):
        args = [ff, "-y", "-i", video_path, "-vf", vf]
        if abs(audio_volume - 1.0) > 1e-3:
            args += ["-af", f"volume={audio_volume:.3f}"]
    else:
        args = [ff, "-y", "-i", video_path,
                "-f", "lavfi", "-i",
                "anullsrc=channel_layout=stereo:sample_rate=44100",
                "-vf", vf, "-map", "0:v", "-map", "1:a", "-shortest"]
    args += ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
             "-r", str(fps), "-c:a", "aac", "-b:a", "192k",
             "-ar", "44100", "-ac", "2", out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Chuẩn hoá clip thất bại:\n{p.stderr[-1500:]}")
    return out_path


def concat_clips_xfade(clip_paths: list[str], out_path: str, *,
                       xfade_dur: float = 0.5, transition: str = "fade") -> str:
    """Nối các clip ĐÃ CHUẨN HOÁ (cùng WxH/fps/pixfmt/aac) bằng chuyển cảnh
    crossfade: xfade cho hình + acrossfade cho tiếng. Cần >=2 clip."""
    ff = find_ffmpeg()
    if len(clip_paths) < 2:
        raise ValueError("Cần ít nhất 2 clip để crossfade")
    durs = [get_duration(p) for p in clip_paths]
    # Không đọc được độ dài (probe lỗi) -> nối thẳng cho an toàn, tránh
    # offset âm / cắt cụt do tích luỹ sai.
    if any(x <= 0 for x in durs):
        return concat_scenes(clip_paths, out_path)
    d = max(0.05, float(xfade_dur))
    shortest = min(durs)
    # Có clip quá ngắn để crossfade 2 đầu (floor 0.1 cũ làm d > clip -> offset
    # âm/tiếng cụt) -> nối thẳng thay vì crossfade.
    if shortest <= d + 0.05:
        return concat_scenes(clip_paths, out_path)
    d = min(d, shortest - 0.05)
    inputs = []
    for p in clip_paths:
        inputs += ["-i", p]
    fc = []
    prev_v, prev_a = "[0:v]", "[0:a]"
    running = durs[0]
    for i in range(1, len(clip_paths)):
        offset = running - d
        vlab, alab = f"[v{i}]", f"[a{i}]"
        fc.append(f"{prev_v}[{i}:v]xfade=transition={transition}:"
                  f"duration={d:.3f}:offset={offset:.3f}{vlab}")
        fc.append(f"{prev_a}[{i}:a]acrossfade=d={d:.3f}{alab}")
        prev_v, prev_a = vlab, alab
        running = running + durs[i] - d
    args = [ff, "-y", *inputs, "-filter_complex", ";".join(fc),
            "-map", prev_v, "-map", prev_a,
            "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2", out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Chuyển cảnh crossfade thất bại:\n{p.stderr[-1500:]}")
    return out_path


# ==================== HẬU KỲ: MÀU, HIỆU ỨNG, BẢN QUYỀN ====================

_ASPECT = {"16:9": 16 / 9, "2.35": 2.35, "2.39": 2.39}


def _num(d: dict, k: str, default: float = 0.0) -> float:
    try:
        return float(d.get(k, default))
    except (TypeError, ValueError):
        return default


def build_look_vf(color_grade: dict | None, effects: dict | None,
                  *, duration: float | None = None) -> str:
    """Dựng chuỗi filter video cho chỉnh màu + hiệu ứng. Rỗng nếu không có gì.
    color_grade/effects theo model Revo (giá trị -100..100, hoặc 0..100 với FX)."""
    cg = color_grade or {}
    fx = effects or {}
    parts: list[str] = []

    # LUT (.cube) trước, rồi cân chỉnh màu
    lut = (cg.get("lut_path") or "").strip()
    if lut:
        parts.append(f"lut3d='{lut.replace(chr(92), '/').replace(':', chr(92) + ':')}'")

    b = _num(cg, "brightness"); c = _num(cg, "contrast")
    sat = _num(cg, "saturation"); gam = _num(cg, "gamma")
    if any(abs(x) > 0.5 for x in (b, c, sat, gam)):
        eq = (f"eq=brightness={b / 200:.4f}:contrast={1 + c / 100:.4f}"
              f":saturation={max(0.0, 1 + sat / 100):.4f}"
              f":gamma={min(3.0, max(0.3, 1 + gam / 100)):.4f}")
        parts.append(eq)

    temp = _num(cg, "temperature"); tint = _num(cg, "tint")
    sh = _num(cg, "shadows"); hi = _num(cg, "highlights")
    if any(abs(x) > 0.5 for x in (temp, tint, sh, hi)):
        cb = (f"colorbalance=rm={temp / 300:.4f}:bm={-temp / 300:.4f}"
              f":gm={tint / 300:.4f}"
              f":rs={sh / 300:.4f}:rh={hi / 300:.4f}:bh={-hi / 400:.4f}")
        parts.append(cb)

    # HIỆU ỨNG
    blur = _num(fx, "blur")
    if blur > 0.5:
        parts.append(f"gblur=sigma={blur / 20:.3f}")
    sharp = _num(fx, "sharpen")
    if sharp > 0.5:
        parts.append(f"unsharp=5:5:{sharp / 50:.3f}:5:5:0")
    grain = _num(fx, "grain")
    if grain > 0.5:
        parts.append(f"noise=alls={int(grain * 0.6)}:allf=t+u")
    vig = _num(fx, "vignette")
    if vig > 0.5:
        ang = math.pi / 2 - (vig / 100) * (math.pi / 2 - math.pi / 6)
        parts.append(f"vignette=a={ang:.4f}")
    lb = (fx.get("letterbox") or "none")
    if lb in _ASPECT:
        ar = _ASPECT[lb]
        bar = f"(ih-iw/{ar:.4f})/2"
        parts.append(f"drawbox=x=0:y=0:w=iw:h='{bar}':color=black@1:t=fill")
        parts.append(f"drawbox=x=0:y='ih-{bar}':w=iw:h='{bar}':color=black@1:t=fill")

    fi = _num(fx, "fade_in_ms"); fo = _num(fx, "fade_out_ms")
    if fi > 1:
        parts.append(f"fade=t=in:st=0:d={fi / 1000:.3f}")
    if fo > 1 and duration and duration > fo / 1000 + 0.1:
        parts.append(f"fade=t=out:st={duration - fo / 1000:.3f}:d={fo / 1000:.3f}")

    return ",".join(parts)


def apply_look(video_path: str, out_path: str, *, color_grade: dict | None = None,
               effects: dict | None = None, fps: int = 30) -> str:
    """Áp chỉnh màu + hiệu ứng lên video (re-encode). Copy nếu không có gì để áp."""
    vf = build_look_vf(color_grade, effects, duration=get_duration(video_path))
    if not vf:
        if out_path != video_path:
            shutil.copy(video_path, out_path)
        return out_path
    ff = find_ffmpeg()
    args = [ff, "-y", "-i", video_path, "-vf", vf + ",format=yuv420p",
            "-c:v", "libx264", "-preset", "veryfast", "-r", str(fps),
            "-c:a", "copy", out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Áp màu/hiệu ứng thất bại:\n{p.stderr[-1500:]}")
    return out_path


def apply_originality(video_path: str, out_path: str, *, flip: bool = False,
                      strip_metadata: bool = True, fps: int = 30) -> str:
    """Biến thể tránh trùng bản quyền: lật gương ngang + xoá metadata gốc."""
    ff = find_ffmpeg()
    args = [ff, "-y", "-i", video_path]
    if flip:
        args += ["-vf", "hflip", "-c:v", "libx264", "-preset", "veryfast",
                 "-r", str(fps), "-c:a", "copy"]
    else:
        args += ["-c", "copy"]
    if strip_metadata:
        args += ["-map_metadata", "-1"]
    args += [out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Tạo biến thể thất bại:\n{p.stderr[-1500:]}")
    return out_path


def remove_hardsub_band(video_path: str, out_path: str, *, band_frac: float = 0.14,
                        band_px: int = 0, mode: str = "crop_pad", fps: int = 30) -> str:
    """Xóa dải phụ đề gốc (hardsub) ở ĐÁY khung — dùng trước khi ghi phụ đề mới.

    mode:
      crop_pad (mặc định) — cắt bỏ dải đáy + chèn thanh đen (xóa sạch pixel, chỗ
                            trống để phụ đề Việt ngồi vào; không méo hình).
      box    — phủ hộp đen tại chỗ (giữ nguyên khung, nhanh nhất).
      scale  — cắt dải rồi phóng to lấp lại (không thanh đen, zoom nhẹ ~band_frac).
    band_frac: tỉ lệ chiều cao (0.14 = 14% đáy) — tự hợp mọi độ phân giải; hoặc
    đặt band_px cố định (px). Chỉ re-encode 1 lần (giữ tiếng -c:a copy)."""
    ff = find_ffmpeg()
    info = probe_video(video_path)
    H = int(info.get("height") or 720)
    W = int(info.get("width") or 1280)
    band = band_px if band_px > 0 else round(H * max(0.02, min(0.4, band_frac)))
    band = max(2, band - band % 2)
    keep = max(2, (H - band) - ((H - band) % 2))
    if mode == "box":
        vf = f"drawbox=x=0:y={keep}:w=iw:h={band}:color=black@1:t=fill"
    elif mode == "scale":
        vf = f"crop={W}:{keep}:0:0,scale={W}:{H}:flags=lanczos"
    else:  # crop_pad
        vf = f"crop={W}:{keep}:0:0,pad={W}:{H}:0:0:color=black"
    vf += ",format=yuv420p"
    args = [ff, "-y", "-i", video_path, "-vf", vf,
            "-c:v", "libx264", "-preset", "veryfast", "-r", str(fps),
            "-c:a", "copy", out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Xóa phụ đề gốc thất bại:\n{p.stderr[-1500:]}")
    return out_path


def _ass_color(hex_color: str, default: str = "&H00FFFFFF") -> str:
    """#RRGGBB -> mã màu ASS &H00BBGGRR."""
    h = (hex_color or "").lstrip("#")
    if len(h) != 6:
        return default
    try:
        r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    except ValueError:
        return default
    return f"&H00{b:02X}{g:02X}{r:02X}"


def build_srt(entries: list[tuple[float, float, str]], out_path: str,
              *, collapse: bool = True) -> str:
    """entries = [(start_giây, end_giây, text)] -> file .srt.
    collapse=False giữ xuống dòng trong text (dùng cho phụ đề song ngữ 2 dòng)."""
    def ts(sec: float) -> str:
        sec = max(0.0, sec)
        h = int(sec // 3600); m = int((sec % 3600) // 60)
        s = int(sec % 60); ms = int((sec - int(sec)) * 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"
    lines = []
    for i, (a, b, text) in enumerate(entries, 1):
        text = (text or "").strip()
        if collapse:
            text = text.replace("\n", " ")
        lines.append(f"{i}\n{ts(a)} --> {ts(b)}\n{text}\n")
    with open(out_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    return out_path


_SUB_ALIGN = {"bottom": 2, "center": 5, "top": 8}


def burn_subtitles(video_path: str, srt_path: str, out_path: str,
                   *, font_size: int = 22, style: dict | None = None) -> str:
    """Ghi (hardsub) phụ đề lên video. style: {font_name, font_size, bold,
    text_color(#hex), outline_color, outline_width, shadow, position, margin_v}."""
    ff = find_ffmpeg()
    st = style or {}
    esc = (srt_path.replace("\\", "/").replace(":", "\\:")
           .replace("'", "'\\''"))   # nháy đơn trong đường dẫn (vd user O'Brien)
    fs = int(st.get("font_size") or font_size)
    align = _SUB_ALIGN.get(st.get("position", "bottom"), 2)
    force = [
        f"FontName={st.get('font_name', 'Arial')}",
        f"FontSize={fs}",
        f"Bold={1 if st.get('bold') else 0}",
        f"PrimaryColour={_ass_color(st.get('text_color'), '&H00FFFFFF')}",
        f"OutlineColour={_ass_color(st.get('outline_color'), '&H00000000')}",
        "BorderStyle=1",
        f"Outline={st.get('outline_width', 2)}",
        f"Shadow={st.get('shadow', 1)}",
        f"Alignment={align}",
        f"MarginV={st.get('margin_v', 40)}",
    ]
    vf = f"subtitles='{esc}':force_style='{','.join(force)}'"
    args = [ff, "-y", "-i", video_path, "-vf", vf,
            "-c:v", "libx264", "-preset", "veryfast", "-c:a", "copy", out_path]
    p = _run(args)
    if p.returncode != 0:
        raise RuntimeError(f"Burn phụ đề thất bại:\n{p.stderr[-1500:]}")
    return out_path
