"""Điều phối 4 chế độ:
  1. narrate  — thuyết minh/kể lại video (AI viết kịch bản mới)
  2. dub      — lồng tiếng dịch, khớp thời gian từng câu
  3. subtitle — đọc phụ đề/kịch bản có sẵn
  4. (ducking là tuỳ chọn chung khi ghép)
"""
from __future__ import annotations

import os
import re
import shutil
import tempfile
from dataclasses import dataclass, field

from . import ffmpeg_utils as ff
from . import llm, separate, tts
from .subtitles import Segment, load_subtitles


@dataclass
class Job:
    video_path: str
    out_path: str
    mode: str                       # narrate | dub | subtitle | recap
    # nguồn văn bản cho chế độ subtitle
    subtitle_path: str | None = None
    script_text: str | None = None
    # RECAP (tóm tắt/review video dài -> video ngắn có giọng kể mới)
    recap_minutes: float = 8.0      # độ dài recap mong muốn (phút)
    recap_style: str = "kể chuyện lôi cuốn, giọng review phim, có cao trào"
    recap_sources: list = field(default_factory=list)  # nhiều tập -> gộp thành 1 recap (rỗng = 1 video)
    # KHỚP HÌNH (conform_video) — co/giãn video cho khớp giọng thay vì cắt cứng
    conform_mode: bool = True       # bật khớp hình cho recap
    conform_method: str = "piecewise"   # piecewise (nhanh) | mci (mượt, nặng CPU)
    global_speedup: int = 0         # tăng tốc toàn video cuối cùng: 0..20 (%)
    # LỒNG TIẾNG DỊCH (dub) — kiểu Revo "film": khớp hình từng dòng, giữ khoảng lặng
    dub_keep_gaps: bool = True      # giữ tiếng gốc ở khoảng lặng giữa các câu
    dub_keep_timing: bool = True    # GIỮ NHỊP GỐC: hình chạy tốc độ thật, nén giọng vừa đoạn (thay vì kéo chậm hình)
    separate_audio: bool = False    # Demucs: bỏ giọng gốc, GIỮ nhạc nền (dub sạch)
    subtitle_burn: str = "none"     # none | translated | bilingual (ghi phụ đề vào video)
    genre: str = ""                 # gợi ý thể loại cho dịch (phim/review/thể thao…)
    original_audio_volume: float = 0.15  # tiếng gốc dưới giọng lồng (mode mix)
    original_region_volume: float = 1.0  # tiếng gốc ở khoảng lặng / trong vùng giữ
    original_audio_regions: list = field(default_factory=list)  # [{start,end}] giữ tiếng gốc (timeline)
    # PHÂN VAI — gán giọng theo nhân vật (vượt Revo: Revo 1 giọng/video)
    auto_cast: bool = False         # tự nhận diện người nói bằng LLM
    cast_method: str = "llm"        # llm (ngữ cảnh) | acoustic (cao độ giọng) | hybrid
    max_speakers: int = 4
    cast: dict = field(default_factory=dict)  # {speaker: {provider, voice, rate, api_key?}}
    voiceover_volume: float = 1.0   # âm lượng giọng đọc (mixer)
    # HẬU KỲ (editor): nhạc nền, chỉnh màu, hiệu ứng, kiểu phụ đề, bản quyền
    background_music: str = ""      # đường dẫn nhạc nền (rỗng = không)
    bgm_volume: float = 0.12
    color_grade: dict = field(default_factory=dict)   # brightness/contrast/…/lut_path
    effects: dict = field(default_factory=dict)       # vignette/grain/blur/sharpen/letterbox/fade
    subtitle_style: dict = field(default_factory=dict)  # font/màu/vị trí phụ đề
    originality: dict = field(default_factory=dict)   # {flip, strip_metadata}
    remove_hardsub: dict = field(default_factory=dict)  # {enabled, mode, band_frac} xóa phụ đề gốc
    # TTS
    tts_provider: str = "edge"
    tts_voice: str = tts.DEFAULT_EDGE_VOICE
    tts_rate: str = "+0%"
    tts_api_key: str | None = None
    # LLM (dịch + viết thuyết minh)
    llm_provider: str = "gemini"
    llm_api_key: str | None = None
    target_lang: str = "Tiếng Việt"
    narrate_style: str = "kể lại hấp dẫn, ngắn gọn, giọng thuyết minh phim"
    # Whisper
    whisper_model: str = "small"   # mặc định nhẹ & chuẩn xác, tránh tràn RAM (mkl_malloc)
    source_lang: str | None = None
    # Ghép audio
    mix_mode: str = "duck"          # duck | replace | mix
    music_volume: float = 0.18


@dataclass
class Prepared:
    """Kịch bản đã chuẩn bị, có thể cho người dùng xem/sửa trước khi đọc."""
    kind: str                       # "plain" | "timed"
    total: float                    # độ dài video (giây)
    text: str = ""                  # dùng cho kind="plain"
    segments: list = field(default_factory=list)  # dùng cho kind="timed"
    edit_translated: bool = False   # timed: sửa/đọc field .translated (True) hay .text
    source_lang: str = ""           # ngôn ngữ nhận diện được (thông tin)


def _tmp(suffix: str) -> str:
    fd, path = tempfile.mkstemp(suffix=suffix, prefix="vs_")
    os.close(fd)
    return path


def run(job: Job, progress=None) -> str:
    """Chạy toàn bộ không dừng (không xem trước)."""
    p = progress or (lambda *_: None)
    prepared = prepare(job, p)
    return synthesize(job, prepared, p)


# ---------- GIAI ĐOẠN 1: CHUẨN BỊ KỊCH BẢN ----------

def prepare(job: Job, progress=None) -> Prepared:
    """Nhận dạng + dịch/viết kịch bản, trả về nội dung để xem/sửa. CHƯA đọc TTS."""
    p = progress or (lambda *_: None)
    if job.mode == "subtitle":
        return _prepare_subtitle(job, p)
    if job.mode == "dub":
        return _prepare_dub(job, p)
    if job.mode == "narrate":
        return _prepare_narrate(job, p)
    if job.mode == "recap":
        return _prepare_recap(job, p)
    raise ValueError(f"Chế độ không hợp lệ: {job.mode}")


def _prepare_subtitle(job: Job, p) -> Prepared:
    total = ff.get_duration(job.video_path)
    if job.subtitle_path:
        segs = load_subtitles(job.subtitle_path)
        p(f"Đã nạp {len(segs)} câu phụ đề.")
        return Prepared(kind="timed", total=total, segments=segs,
                        edit_translated=False)
    if job.script_text:
        return Prepared(kind="plain", total=total, text=job.script_text)
    raise ValueError("Chế độ 'đọc phụ đề' cần file phụ đề hoặc đoạn kịch bản.")


def _prepare_dub(job: Job, p) -> Prepared:
    from .transcribe import transcribe
    total = ff.get_duration(job.video_path)
    segs, lang = transcribe(job.video_path, model_size=job.whisper_model,
                            language=job.source_lang, progress=p)
    p(f"Nhận dạng xong ({lang}), {len(segs)} câu. Đang dịch sang {job.target_lang}…")
    llm.translate_segments(segs, job.target_lang, provider=job.llm_provider,
                           api_key=job.llm_api_key, genre=job.genre, progress=p)
    if job.auto_cast:
        from . import casting
        p("Đang phân vai (nhận diện người nói)…")
        if job.cast_method in ("acoustic", "hybrid"):
            casting.detect_speakers_acoustic(job.video_path, segs,
                                             max_speakers=job.max_speakers, progress=p)
            if job.cast_method == "hybrid":
                casting.name_clusters_llm(segs, provider=job.llm_provider,
                                          api_key=job.llm_api_key, progress=p)
        else:
            casting.detect_speakers(segs, max_speakers=job.max_speakers,
                                    provider=job.llm_provider, api_key=job.llm_api_key,
                                    progress=p)
    return Prepared(kind="timed", total=total, segments=segs,
                    edit_translated=True, source_lang=lang)


def _prepare_narrate(job: Job, p) -> Prepared:
    from .transcribe import transcribe
    total = ff.get_duration(job.video_path)
    segs, lang = transcribe(job.video_path, model_size=job.whisper_model,
                            language=job.source_lang, progress=p)
    p(f"Nhận dạng xong ({lang}). Đang viết kịch bản thuyết minh…")
    script = llm.write_narration(
        segs, style=job.narrate_style, target_lang=job.target_lang,
        provider=job.llm_provider, api_key=job.llm_api_key, progress=p,
    )
    return Prepared(kind="plain", total=total, text=script, source_lang=lang)


def _recap_sources(job: Job) -> list[str]:
    """Danh sách file nguồn recap (nhiều tập), rỗng -> chỉ video_path."""
    srcs = [s for s in (job.recap_sources or []) if s and os.path.exists(s)]
    return srcs or [job.video_path]


def _prepare_recap(job: Job, p) -> Prepared:
    """Nhận dạng có mốc thời gian -> LLM chọn cảnh + viết lời recap (snowball).
    Nhiều tập: nhận dạng từng tập, DỜI mốc về timeline TOÀN CỤC (nối tiếp), gộp
    thành 1 bản đồ cốt truyện -> arc chọn cảnh xuyên các tập."""
    from .transcribe import transcribe
    from . import recap
    sources = _recap_sources(job)
    multi = len(sources) > 1
    all_segs: list[Segment] = []
    lang = job.source_lang or ""
    offset = 0.0
    for k, src in enumerate(sources):
        if multi:
            p(f"Tập {k + 1}/{len(sources)}: nhận dạng…")
        segs, lang = transcribe(src, model_size=job.whisper_model,
                                language=job.source_lang, progress=p)
        for s in segs:                     # dời về timeline toàn cục (nối tiếp các tập)
            s.start += offset
            s.end += offset
        all_segs.extend(segs)
        offset += ff.get_duration(src)
    p(f"Nhận dạng xong ({lang}), {len(all_segs)} câu"
      f"{f' / {len(sources)} tập' if multi else ''}. Đang chọn cảnh & viết recap…")
    beats = recap.make_recap_beats(
        all_segs, target_minutes=job.recap_minutes, style=job.recap_style,
        language=job.target_lang, provider=job.llm_provider,
        api_key=job.llm_api_key, progress=p,
    )
    p(f"Đã có {len(beats)} cảnh recap. Xem/sửa lời rồi bấm dựng.")
    # kind="timed" để UI cho sửa từng cảnh; job.mode='recap' quyết định cách dựng.
    return Prepared(kind="timed", total=offset, segments=beats,
                    edit_translated=False, source_lang=lang)


# ---------- GIAI ĐOẠN 2: ĐỌC & GHÉP ----------

def synthesize(job: Job, prepared: Prepared, progress=None) -> str:
    """Từ kịch bản (đã có thể chỉnh sửa) -> đọc TTS -> ghép vào video."""
    p = progress or (lambda *_: None)
    tmpdir = tempfile.mkdtemp(prefix="voicestudio_")
    try:
        return _synthesize_impl(job, prepared, tmpdir, p)
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)   # dọn intermediate + WAV Demucs to


def _synthesize_impl(job: Job, prepared: Prepared, tmpdir: str, p) -> str:
    if job.mode == "recap":
        return _synthesize_recap(job, prepared, tmpdir, p)
    if job.mode == "dub" and job.conform_mode:
        return _synthesize_dub_conform(job, prepared, tmpdir, p)

    subs = None
    if prepared.kind == "plain":
        if job.mode == "narrate":
            # lưu kịch bản (bản cuối, sau khi sửa) ra cạnh video
            script_out = os.path.splitext(job.out_path)[0] + "_kichban.txt"
            sd = os.path.dirname(script_out)
            if sd:
                os.makedirs(sd, exist_ok=True)   # thư mục xuất có thể chưa tồn tại
            with open(script_out, "w", encoding="utf-8") as f:
                f.write(prepared.text)
            p(f"Đã lưu kịch bản: {script_out}")
        p("Đang tạo giọng đọc…")
        voice = _tts_plain(job, prepared.text, tmpdir, p)
    else:
        p("Đang tạo giọng đọc khớp thời gian từng câu…")
        voice = _tts_segments_timed(job, prepared.segments, prepared.total,
                                    tmpdir, p, use_translated=prepared.edit_translated)
        # phụ đề theo timeline gốc (video không bị dựng lại ở path này)
        subs = []
        for s in prepared.segments:
            spoken = (s.out_text if prepared.edit_translated else s.text).strip()
            if not spoken:
                continue
            if job.subtitle_burn == "bilingual" and prepared.edit_translated and s.text.strip():
                spoken = s.text.strip() + "\n" + spoken
            subs.append((s.start, s.end, spoken))

    p("Đang ghép giọng đọc vào video…")
    muxed = os.path.join(tmpdir, "muxed.mp4")
    regions = [(float(r["start"]), float(r["end"]))
               for r in (job.original_audio_regions or [])
               if r.get("end", 0) > r.get("start", 0)]
    if regions:
        base = 0.0 if job.mix_mode == "replace" else job.original_audio_volume
        ff.mux_with_regions(job.video_path, voice, muxed, regions=regions,
                            base_volume=base, region_volume=job.original_region_volume,
                            voice_gain=job.voiceover_volume, progress=p)
    else:
        ff.mux_voiceover(
            job.video_path, voice, muxed,
            mode=job.mix_mode, music_volume=job.music_volume,
            voice_gain=job.voiceover_volume, progress=p,
        )
    _finalize(job, muxed, tmpdir, p, subs=subs)   # phụ đề/nhạc nền/màu/hiệu ứng/bản quyền/tăng tốc
    p(f"✅ Hoàn tất: {job.out_path}")
    return job.out_path


def _finalize(job: Job, video_in: str, tmpdir: str, p, subs=None) -> str:
    """Chuỗi HẬU KỲ dùng chung cho recap & dub. THỨ TỰ QUAN TRỌNG: các biến đổi
    HÌNH (lật gương, màu, hiệu ứng) chạy TRƯỚC, rồi mới GHI PHỤ ĐỀ lên trên
    (để chữ không bị lật/không bị màu làm sai), rồi nhạc nền -> tăng tốc."""
    import shutil as _sh
    cur = video_in
    step = [0]

    def nxt() -> str:
        step[0] += 1
        return os.path.join(tmpdir, f"fin_{step[0]}.mp4")

    # 0) XÓA PHỤ ĐỀ GỐC (hardsub, vd tiếng Trung ở đáy) — TRƯỚC mọi thứ để phụ đề
    #    mới ghi vào vùng đã sạch.
    rh = job.remove_hardsub or {}
    if rh.get("enabled"):
        p("Đang xóa phụ đề gốc…")
        o = nxt()
        ff.remove_hardsub_band(cur, o, mode=rh.get("mode", "crop_pad"),
                               band_frac=float(rh.get("band_frac", 0.14)),
                               band_px=int(rh.get("band_px", 0)))
        cur = o

    # 1) biến thể bản quyền (lật gương + xoá metadata) — trước khi ghi chữ
    orig = job.originality or {}
    if orig.get("flip") or orig.get("strip_metadata"):
        p("Đang tạo biến thể (bản quyền)…")
        o = nxt()
        ff.apply_originality(cur, o, flip=bool(orig.get("flip")),
                             strip_metadata=bool(orig.get("strip_metadata", True)))
        cur = o

    # 2) màu & hiệu ứng (letterbox…) — trước khi ghi chữ
    if ff.build_look_vf(job.color_grade, job.effects, duration=1e9):
        p("Đang áp màu & hiệu ứng…")
        o = nxt()
        ff.apply_look(cur, o, color_grade=job.color_grade, effects=job.effects)
        cur = o

    # 3) ghi phụ đề LÊN TRÊN cùng (không bị lật gương / letterbox che)
    collapse = job.subtitle_burn != "bilingual"
    if job.subtitle_burn in ("translated", "bilingual") and subs:
        srt = os.path.join(tmpdir, "final.srt")
        ff.build_srt(subs, srt, collapse=collapse)
        p("Đang ghi phụ đề vào video…")
        o = nxt(); ff.burn_subtitles(cur, srt, o, style=job.subtitle_style); cur = o
        spd = 1.0 + (job.global_speedup or 0) / 100.0     # .srt ngoài khớp video xuất
        try:
            ff.build_srt([(a / spd, b / spd, t) for a, b, t in subs],
                         os.path.splitext(job.out_path)[0] + ".srt", collapse=collapse)
        except OSError:
            pass

    # 4) nhạc nền (audio)
    if job.background_music and os.path.exists(job.background_music):
        p("Đang thêm nhạc nền…")
        o = nxt()
        ff.add_background_music(cur, job.background_music, o, music_volume=job.bgm_volume)
        cur = o

    # 5) tăng tốc toàn video (hình + tiếng), cuối cùng
    out_dir = os.path.dirname(job.out_path)
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    if job.global_speedup and job.global_speedup > 0:
        p(f"Đang tăng tốc toàn video +{job.global_speedup}%…")
        ff.change_speed(cur, job.out_path, 1.0 + job.global_speedup / 100.0)
    elif cur != job.out_path:
        _sh.move(cur, job.out_path)
    return job.out_path


def _recap_source_map(job: Job) -> list[tuple[float, str, float]]:
    """[(offset toàn cục, file tập, độ dài)] để map mốc toàn cục -> đúng tập."""
    m: list[tuple[float, str, float]] = []
    off = 0.0
    for src in _recap_sources(job):
        d = ff.get_duration(src)
        m.append((off, src, d))
        off += d
    return m


def _recap_locate(smap, g: float) -> tuple[str, float, float]:
    """Mốc toàn cục g -> (file tập, mốc cục bộ trong tập, thời lượng CÒN LẠI của tập)."""
    for off, src, d in smap:
        if g < off + d:
            local = max(0.0, g - off)
            return src, local, max(0.4, d - local)
    off, src, d = smap[-1]                       # quá cuối -> tập cuối
    local = min(max(0.0, g - off), max(0.0, d - 0.4))
    return src, local, max(0.4, d - local)


def _synthesize_recap(job: Job, prepared: Prepared, tmpdir: str, p) -> str:
    """Với mỗi cảnh: đọc lời recap -> cắt đúng đoạn video nguồn (dài bằng giọng)
    -> nối tất cả thành một video recap ngắn. Nhiều tập: cắt từ đúng tập theo mốc."""
    prov = tts.get_provider(job.tts_provider)
    kwargs = _tts_kwargs(job)
    beats = [s for s in prepared.segments if (s.text or "").strip()]
    if not beats:
        raise ValueError("Không có lời recap nào để dựng.")

    # lưu kịch bản recap ra cạnh video
    script_out = os.path.splitext(job.out_path)[0] + "_recap.txt"
    sd = os.path.dirname(script_out)
    if sd:
        os.makedirs(sd, exist_ok=True)   # thư mục xuất có thể chưa tồn tại
    with open(script_out, "w", encoding="utf-8") as f:
        for s in beats:
            f.write(f"[{s.start:.0f}s] {s.text.strip()}\n")
    p(f"Đã lưu kịch bản recap: {script_out}")

    # TTS dự phòng Kokoro-VN (giống dub): Edge/cloud bị chặn khi gọi HÀNG LOẠT,
    # tránh 1 lỗi TTS làm hỏng cả recap. Chính lỗi liên tục -> chuyển hẳn local.
    fb_prov = None
    fb_kwargs = {"voice": tts.DEFAULT_KOKORO_VOICE}
    if job.tts_provider != "kokoro":
        try:
            fb_prov = tts.get_provider("kokoro")
        except Exception:  # noqa: BLE001
            fb_prov = None
    cb = {"consec": 0, "only_fb": False}

    def synth_seg(text: str, out: str):
        if cb["only_fb"] and fb_prov is not None:
            fb_prov.synth(text, out, **fb_kwargs); return
        try:
            prov.synth(text, out, **kwargs)
            cb["consec"] = 0
        except Exception:  # noqa: BLE001
            if fb_prov is None:
                raise
            cb["consec"] += 1
            if cb["consec"] >= 3 and not cb["only_fb"]:
                cb["only_fb"] = True
                p("⚠ TTS chính lỗi liên tục — chuyển sang giọng LOCAL (Kokoro-VN).")
            fb_prov.synth(text, out, **fb_kwargs)

    clip_mode = "replace" if job.mix_mode == "replace" else "mix"
    smap = _recap_source_map(job)               # map mốc toàn cục -> đúng tập
    # nhiều tập KHÁC độ phân giải -> chuẩn hoá clip về khung tập đầu để nối sạch
    norm_target = None
    if len(smap) > 1:
        sizes = {(ff.probe_video(f)["width"], ff.probe_video(f)["height"])
                 for _, f, _ in smap}
        if len(sizes) > 1:
            iv = ff.probe_video(smap[0][1])
            norm_target = (int(iv["width"]) - int(iv["width"]) % 2,
                           int(iv["height"]) - int(iv["height"]) % 2)
    smooth = job.conform_method == "mci"
    MAX_SLOW, MAX_SPEED = 2.5, 2.2               # giới hạn co giãn để không méo/giật
    clips: list[str] = []
    subs: list[tuple[float, float, str]] = []
    t_out = 0.0
    for i, s in enumerate(beats):
        voice = os.path.join(tmpdir, f"rc_{i:04d}.mp3")
        clip = os.path.join(tmpdir, f"rc_{i:04d}.mp4")
        try:
            synth_seg(s.text.strip(), voice)             # có dự phòng Kokoro
            vdur = ff.get_duration(voice) + 0.25         # chừa nhịp thở cuối câu
            # mốc toàn cục -> file tập nào + mốc cục bộ + thời lượng còn lại của tập
            src_file, src_start, remain = _recap_locate(smap, s.start)
            if job.conform_mode:
                # KHỚP HÌNH: kéo/nén cảnh nguồn cho vừa độ dài giọng, giữ trọn lời.
                L0 = max(0.4, s.end - s.start)       # độ dài cảnh LLM chọn
                factor = vdur / L0
                if factor > MAX_SLOW:                # giọng dài hơn cảnh nhiều -> hạn chế kéo chậm
                    src_len = vdur / MAX_SLOW
                elif factor < 1.0 / MAX_SPEED:       # cảnh dài hơn giọng nhiều -> cắt bớt, tua vừa phải
                    src_len = vdur * MAX_SPEED
                else:
                    src_len = L0
                src_len = min(src_len, remain)       # không vượt sang tập kế
                ff.conform_clip(src_file, src_start, src_len, vdur, voice, clip,
                                mode=clip_mode, orig_volume=job.music_volume,
                                voice_gain=job.voiceover_volume, smooth=smooth)
            else:
                ff.make_recap_clip(src_file, src_start, vdur, voice, clip,
                                   mode=clip_mode, orig_volume=job.music_volume,
                                   voice_gain=job.voiceover_volume)
            if norm_target:                     # tập khác khung -> đưa về 1 khung
                nclip = os.path.join(tmpdir, f"rcn_{i:04d}.mp4")
                ff.normalize_clip(clip, nclip, width=norm_target[0],
                                  height=norm_target[1], fps=30)
                clip = nclip
            clips.append(clip)
            subs.append((t_out, t_out + vdur, s.text.strip()))
            t_out += vdur
        except Exception as e:  # noqa: BLE001
            p(f"⚠ Bỏ qua cảnh {i + 1}: {e}")
        p(f"Đã dựng cảnh {i + 1}/{len(beats)}…")

    if not clips:
        raise RuntimeError("Không dựng được cảnh recap nào.")
    p("Đang nối các cảnh thành video recap…")
    joined = os.path.join(tmpdir, "recap_joined.mp4")
    ff.concat_scenes(clips, joined)
    _finalize(job, joined, tmpdir, p, subs)
    p(f"✅ Hoàn tất recap: {job.out_path}")
    return job.out_path


def _synthesize_dub_conform(job: Job, prepared: Prepared, tmpdir: str, p) -> str:
    """LỒNG TIẾNG DỊCH kiểu Revo 'film': mỗi câu -> đọc bản dịch -> KHỚP HÌNH
    (co/giãn đúng đoạn video của câu cho khít giọng, giữ trọn lời) -> giữ khoảng
    lặng (tiếng gốc) giữa các câu -> nối. Tuỳ chọn ghi phụ đề & tăng tốc."""
    prov_cache: dict = {}
    segs = [s for s in prepared.segments if s.out_text.strip()]
    if not segs:
        raise ValueError("Không có câu thoại nào để lồng tiếng.")
    multi = bool(job.cast)
    if multi:
        p(f"Lồng tiếng ĐA GIỌNG: {len(job.cast)} nhân vật.")
    total = prepared.total or ff.get_duration(job.video_path)
    smooth = job.conform_method == "mci"
    clip_mode = "replace" if job.mix_mode == "replace" else "mix"
    MAX_SLOW, MAX_SPEED = 2.5, 2.2
    MAX_FIT = 1.6   # nén giọng tối đa khi giữ nhịp gốc (atempo, giữ cao độ)

    # DEMUCS: tách BỎ giọng gốc, GIỮ nhạc nền -> dub SẠCH (như Revo separate_audio).
    # Mỗi câu/khoảng lặng dùng nhạc này làm nền, conform đồng bộ theo hình -> hết
    # cảnh "đục" (nghe lẫn giọng gốc) mà VẪN còn nhạc/hiệu ứng.
    music_path = ""
    if job.separate_audio:
        try:
            music_path = separate.separate_music(
                job.video_path, os.path.join(tmpdir, "sep"), progress=p)
        except Exception as e:  # noqa: BLE001
            p(f"⚠ Không tách được nhạc nền ({e}); dùng cách thường.")
            music_path = ""
    MUSIC_UNDER_VOICE = 0.55   # âm lượng nhạc nền dưới giọng đọc trong câu

    # TTS LOCAL DỰ PHÒNG (Kokoro-VN): TTS cloud như Edge bị Microsoft chặn khi
    # gọi HÀNG LOẠT (đây chính là lý do Revo dùng TTS local cho dub). Khi TTS
    # chính lỗi -> đọc bằng Kokoro local để KHÔNG mất câu; nếu chính chết liên
    # tục -> chuyển hẳn sang local cho phần còn lại (khỏi grind + giọng nhất quán).
    fb_prov = None
    fb_kwargs = {"voice": tts.DEFAULT_KOKORO_VOICE}
    if job.tts_provider != "kokoro":
        try:
            fb_prov = tts.get_provider("kokoro")
        except Exception:  # noqa: BLE001
            fb_prov = None
    cb = {"consec": 0, "only_fb": False}

    # PRE-FLIGHT: engine local nặng (viXTTS/OmniVoice…) có thể SEGFAULT khi nạp
    # model (crash native, try/except không cứu được — giết cả job). Test trước
    # trong tiến trình con; hỏng thì chuyển sang Kokoro ngay (pattern Revo).
    if job.tts_provider in tts.RISKY_LOCAL_TTS and fb_prov is not None:
        p(f"Đang kiểm tra engine giọng '{job.tts_provider}'…")
        ok, why = tts.probe_provider(job.tts_provider, job.tts_voice)
        if not ok:
            cb["only_fb"] = True
            p(f"⚠ Engine '{job.tts_provider}' không dùng được ({why}). "
              f"Chuyển sang giọng LOCAL Kokoro-VN cho cả video.")

    def synth_seg(text: str, out: str, prov, kwargs: dict):
        if cb["only_fb"] and fb_prov is not None:
            fb_prov.synth(text, out, **fb_kwargs); return
        try:
            prov.synth(text, out, **kwargs)
            cb["consec"] = 0
        except Exception as e:  # noqa: BLE001
            if fb_prov is None:
                raise
            cb["consec"] += 1
            if cb["consec"] >= 3 and not cb["only_fb"]:
                cb["only_fb"] = True
                p("⚠ TTS chính lỗi liên tục — chuyển sang giọng LOCAL (Kokoro-VN) cho phần còn lại.")
            fb_prov.synth(text, out, **fb_kwargs)

    pieces: list[str] = []
    subs: list[tuple[float, float, str]] = []       # (out_start, out_end, text) theo timeline mới
    t_out = 0.0
    pi = 0

    def add_gap(a: float, b: float):
        nonlocal t_out, pi
        gap = b - a
        if gap > 0.25:
            gclip = os.path.join(tmpdir, f"gap_{pi:04d}.mp4"); pi += 1
            try:
                # có nhạc tách -> khoảng lặng phát NHẠC (full), bỏ giọng gốc;
                # không -> giữ tiếng gốc theo cấu hình.
                # nhạc ở khoảng lặng chỉ hơn dưới-giọng chút (0.75 vs 0.55) để
                # không "phập" to lên 11dB mỗi lần hết câu.
                # tách nhạc mà THẤT BẠI -> khoảng lặng CÂM (đừng lòi giọng gốc).
                keep = bool(music_path) or (job.dub_keep_gaps and not job.separate_audio)
                ff.cut_segment(job.video_path, a, gap, gclip,
                               keep_audio=keep,
                               audio_volume=0.75 if music_path else job.original_region_volume,
                               bg_audio_path=music_path)
                pieces.append(gclip)
                t_out += gap
            except Exception as e:  # noqa: BLE001
                p(f"⚠ Bỏ qua khoảng lặng {a:.1f}s: {e}")

    add_gap(0.0, segs[0].start)                     # đoạn mở đầu trước câu đầu
    fails = 0
    for i, s in enumerate(segs):
        nxt = segs[i + 1].start if i + 1 < len(segs) else total
        text = (s.out_text or "").strip()
        # câu không có nội dung đọc được (nhạc/tiếng động -> dịch rỗng/chỉ dấu):
        # giữ nguyên tiếng gốc đoạn đó thay vì gọi TTS (Edge sẽ lỗi 'no audio').
        if not re.search(r"\w", text, re.UNICODE):
            add_gap(s.start, nxt)
            continue
        voice = os.path.join(tmpdir, f"dub_{i:04d}.mp3")
        prov_id, kwargs = _seg_voice(job, s.speaker)
        prov = prov_cache.get(prov_id) or prov_cache.setdefault(
            prov_id, tts.get_provider(prov_id))
        gap_from = s.start   # mặc định (nếu bỏ câu): giữ tiếng gốc từ đầu câu
        try:
            synth_seg(text, voice, prov, kwargs)
            vdur = ff.get_duration(voice) + 0.15
            L0 = max(0.4, s.end - s.start)
            voice_use = voice
            if job.dub_keep_timing:
                # GIỮ NHỊP GỐC: hình chạy ~tốc độ THẬT (factor≈1), NÉN giọng cho
                # vừa đoạn gốc (atempo ≤1.6x). Giọng dài hơn 1.6x đoạn -> cho hình
                # dài thêm chút (vay khoảng lặng) thay vì kéo chậm hình.
                seg_dur = max(L0, vdur / MAX_FIT)
                if vdur > seg_dur + 0.05:
                    vfit = os.path.join(tmpdir, f"vf_{i:04d}.mp3")
                    voice_use = ff.fit_audio_to_duration(voice, seg_dur, vfit,
                                                         max_speedup=MAX_FIT)
                    seg_dur = ff.get_duration(voice_use) + 0.05
                src_len = min(seg_dur, max(0.4, total - s.start))
            else:
                factor = vdur / L0
                if factor > MAX_SLOW:
                    src_len = vdur / MAX_SLOW
                elif factor < 1.0 / MAX_SPEED:
                    src_len = vdur * MAX_SPEED
                else:
                    src_len = L0
                src_len = min(src_len, max(0.4, total - s.start))
                seg_dur = vdur
            clip = os.path.join(tmpdir, f"dub_{i:04d}.mp4")
            # có nhạc tách -> trộn giọng Việt TRÊN nhạc nền (bỏ giọng gốc);
            # yêu cầu tách nhưng THẤT BẠI -> replace (giọng sạch, KHÔNG lòi lại
            # giọng gốc); còn lại -> theo mix_mode.
            if music_path:
                seg_mode = "mix"
            elif job.separate_audio:
                seg_mode = "replace"
            else:
                seg_mode = clip_mode
            seg_bg_vol = MUSIC_UNDER_VOICE if music_path else job.original_audio_volume
            ff.conform_clip(job.video_path, s.start, src_len, seg_dur, voice_use, clip,
                            mode=seg_mode, orig_volume=seg_bg_vol,
                            voice_gain=job.voiceover_volume, smooth=smooth,
                            bg_audio_path=music_path)
            pieces.append(clip)
            btext = text
            if job.subtitle_burn == "bilingual" and s.text.strip():
                btext = s.text.strip() + "\n" + btext
            subs.append((t_out, t_out + seg_dur, btext))
            t_out += seg_dur
            # nếu conform đã 'mượn' hình quá s.end (kéo chậm mạnh) thì bắt đầu
            # khoảng lặng từ đó để không chiếu lại cảnh đã dùng.
            gap_from = max(s.end, s.start + src_len)
        except Exception as e:  # noqa: BLE001 — 1 câu lỗi (TTS/khớp hình) KHÔNG được giết cả video
            fails += 1
            p(f"⚠ Bỏ qua câu {i + 1} (giữ tiếng gốc): {e}")
        # khoảng lặng/đoạn giữ tiếng gốc tới câu kế (câu cuối -> giữ nốt đuôi video)
        add_gap(gap_from, nxt)
        if i % 5 == 0:
            p(f"Đã lồng tiếng {i + 1}/{len(segs)} câu…")
    if fails:
        p(f"⚠ Có {fails}/{len(segs)} câu bị bỏ (giữ tiếng gốc).")

    if not pieces:
        raise RuntimeError("Không dựng được đoạn lồng tiếng nào.")
    p("Đang nối các đoạn đã khớp hình…")
    joined = os.path.join(tmpdir, "dub_joined.mp4")
    ff.concat_scenes(pieces, joined)
    _finalize(job, joined, tmpdir, p, subs)
    p(f"✅ Hoàn tất lồng tiếng: {job.out_path}")
    return job.out_path


# ---------- Trợ giúp TTS ----------

def _tts_plain(job: Job, text: str, tmpdir: str, p) -> str:
    """Đọc liền một mạch (không cần khớp thời gian)."""
    prov = tts.get_provider(job.tts_provider)
    mp3 = os.path.join(tmpdir, "voice_full.mp3")
    kwargs = _tts_kwargs(job)
    prov.synth(text, mp3, **kwargs)
    return mp3


def _tts_segments_timed(job: Job, segs: list[Segment], total: float,
                        tmpdir: str, p, use_translated: bool = False) -> str:
    """Đọc từng câu rồi đặt vào đúng mốc start; nén vừa khung nếu tràn.
    Tôn trọng dàn phân vai (job.cast): mỗi câu đọc bằng giọng nhân vật của nó."""
    prov_cache: dict = {}
    placed: list[tuple[float, str]] = []

    # TTS LOCAL DỰ PHÒNG (Kokoro-VN) — cùng pattern đường dub-conform: TTS
    # cloud (Edge) hay bị chặn khi gọi HÀNG LOẠT; 1 câu lỗi KHÔNG được giết
    # cả job, lỗi liên tục -> chuyển hẳn sang local cho phần còn lại.
    fb_prov = None
    fb_kwargs = {"voice": tts.DEFAULT_KOKORO_VOICE}
    if job.tts_provider != "kokoro":
        try:
            fb_prov = tts.get_provider("kokoro")
        except Exception:  # noqa: BLE001
            fb_prov = None
    cb = {"consec": 0, "only_fb": False}

    def synth_seg(text: str, out: str, prov, kwargs: dict):
        if cb["only_fb"] and fb_prov is not None:
            fb_prov.synth(text, out, **fb_kwargs); return
        try:
            prov.synth(text, out, **kwargs)
            cb["consec"] = 0
        except Exception:  # noqa: BLE001
            if fb_prov is None:
                raise
            cb["consec"] += 1
            if cb["consec"] >= 3 and not cb["only_fb"]:
                cb["only_fb"] = True
                p("⚠ TTS chính lỗi liên tục — chuyển sang giọng LOCAL (Kokoro-VN) cho phần còn lại.")
            fb_prov.synth(text, out, **fb_kwargs)

    fails = 0
    for i, s in enumerate(segs):
        text = (s.out_text if use_translated else s.text).strip()
        if not text:
            continue
        prov_id, kwargs = _seg_voice(job, s.speaker)
        prov = prov_cache.get(prov_id) or prov_cache.setdefault(
            prov_id, tts.get_provider(prov_id))
        raw = os.path.join(tmpdir, f"seg_{i:04d}.mp3")
        try:
            synth_seg(text, raw, prov, kwargs)
        except Exception as e:  # noqa: BLE001 — 1 câu lỗi không giết cả job
            fails += 1
            p(f"⚠ Bỏ qua câu {i + 1} (TTS lỗi): {e}")
            continue
        # khớp thời gian: nếu câu tiếp theo tới sớm hơn khi đọc xong -> nén.
        nxt = segs[i + 1].start if i + 1 < len(segs) else total
        budget = max(0.4, nxt - s.start)
        fitted = os.path.join(tmpdir, f"seg_{i:04d}_fit.wav")
        try:
            ff.fit_audio_to_duration(raw, budget, fitted)
            placed.append((s.start, fitted if os.path.exists(fitted) else raw))
        except Exception:
            placed.append((s.start, raw))
        if i % 5 == 0:
            p(f"Đã tạo giọng {i + 1}/{len(segs)} câu…")
    if fails:
        p(f"⚠ Có {fails}/{len(segs)} câu bị bỏ (TTS lỗi).")
    if not placed:
        raise RuntimeError("Không đọc được câu nào (TTS lỗi toàn bộ).")
    out = os.path.join(tmpdir, "voice_timed.wav")
    ff.concat_audio_segments(placed, total, out)
    return out


def _rate_to_speed(rate: str) -> float:
    """'+10%' -> 1.10 ; '-20%' -> 0.80 (dùng cho Kokoro)."""
    try:
        pct = int(str(rate).replace("%", "").replace("+", "").strip())
        return max(0.5, min(2.0, 1.0 + pct / 100.0))
    except (ValueError, TypeError):
        return 1.0


def _tts_kwargs_for(provider: str, voice: str, rate: str,
                    api_key: str | None) -> dict:
    kw: dict = {"api_key": api_key}
    if provider == "edge":
        kw.update(voice=voice, rate=rate)
        kw.pop("api_key", None)
    elif provider == "kokoro":
        kw.update(voice=voice or tts.DEFAULT_KOKORO_VOICE,
                  speed=_rate_to_speed(rate))
        kw.pop("api_key", None)
    elif provider == "vixtts":
        kw.update(voice=voice or "", speed=_rate_to_speed(rate))
    elif provider == "openai":
        kw.update(voice=voice or "alloy")
    elif provider == "elevenlabs":
        kw.update(voice_id=voice or "21m00Tcm4TlvDq8ikWAM", speed=_rate_to_speed(rate))
    elif provider == "minimax":
        kw.update(voice_id=voice or "male-qn-qingse", speed=_rate_to_speed(rate))
    return kw


def _tts_kwargs(job: Job) -> dict:
    return _tts_kwargs_for(job.tts_provider, job.tts_voice, job.tts_rate,
                           job.tts_api_key)


def _seg_voice(job: Job, speaker: str):
    """Chọn (provider, đối tượng provider, kwargs) cho một nhân vật.
    Không có trong dàn cast -> dùng giọng chung của job."""
    c = (job.cast or {}).get(speaker or "")
    if c and c.get("voice"):
        prov_id = c.get("provider") or job.tts_provider
        kwargs = _tts_kwargs_for(prov_id, c["voice"], c.get("rate", job.tts_rate),
                                 c.get("api_key") or job.tts_api_key)
    else:
        prov_id = job.tts_provider
        kwargs = _tts_kwargs(job)
    return prov_id, kwargs
