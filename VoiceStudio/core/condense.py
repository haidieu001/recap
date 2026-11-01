# -*- coding: utf-8 -*-
"""Video dài -> SHORT recap thuyết minh (dạng "rebuild/restoration recap").

Chu trình: nguồn (file/URL) -> Gemini đọc hiểu hình ảnh (video_understand)
-> LLM viết kịch bản storytelling (mỗi câu gắn đoạn nguồn + hệ số tua nhanh)
-> TTS từng câu -> cắt clip từ BẢN GỐC khớp độ dài giọng đọc -> chuyển cảnh
crossfade (không chớp đen) -> caption từng-từ -> nhạc nền (tuỳ chọn).

Chống trùng lặp nội dung (originality): mọi clip đều được zoom nhẹ xen kẽ,
chỉnh màu nhẹ, tốc độ thay đổi theo lời kể, khung được crop lại theo tỉ lệ
đích và metadata gốc bị xoá — bản ra khác hẳn nguồn về mặt tín hiệu.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import time
import uuid
from dataclasses import dataclass, field

from . import downloader
from . import ffmpeg_utils as ff
from . import llm as _llm
from . import subtitles as subs
from . import transcribe as stt
from . import tts as tts_mod
from . import video_understand as vu


@dataclass
class CondenseJob:
    source: str                       # file local hoặc URL (yt/tiktok/...)
    out_path: str
    # --- nội dung ---
    context: str = ""                 # 1 câu mô tả video (giúp Gemini bám chủ đề)
    language: str = "en"              # ngôn ngữ thuyết minh ("en", "vi", ...)
    target_sec: int = 90              # độ dài short mong muốn
    dramatize: bool = True            # thêm lớp kể chuyện cảm xúc kiểu viral
    # --- giọng đọc ---
    tts_provider: str = "edge"
    tts_voice: str = "en-US-ChristopherNeural"
    tts_rate: str = "+12%"            # nhịp kể nhanh (edge)
    # --- hình ---
    aspect: str = "9:16"              # "9:16" | "16:9" | "keep"
    width: int = 1080
    height: int = 1920
    fps: int = 30
    xfade: float = 0.22               # crossfade giữa các cảnh (giây)
    speed_min: float = 1.3            # cảnh thao tác luôn có cảm giác nhanh
    speed_max: float = 8.0
    speed_slowmo: float = 0.75        # sàn cho money-shot (chậm nhẹ được phép)
    captions: bool = True             # caption từng-từ burn-in
    caption_font: str = "Impact"
    originality: bool = True          # zoom/màu nhẹ chống trùng lặp
    flip: bool = False                # lật gương (cẩn thận chữ trong hình)
    bgm_path: str = ""                # nhạc nền tuỳ chọn
    bgm_volume: float = 0.10
    # --- API ---
    gemini_key: str = ""              # đọc hiểu video (bắt buộc)
    llm_provider: str = "gemini"      # viết kịch bản
    llm_api_key: str = ""
    llm_model: str = ""
    # --- khác ---
    workdir: str = ""
    cookies_browser: str = ""
    cookies_file: str = ""


_SCRIPT_PROMPT = """You are a senior US short-form story editor. Write a
high-retention vertical-video recap in the style naturally suggested by the
subject and EVENT MAP: {style}. The narration must feel written by a sharp
human storyteller, not translated, templated, or generated.

Below is a machine-generated EVENT MAP of a long video{ctx}.
Each event has a stable event_id, exact timestamps, action/detail, visual_score,
hook_score, hook_reason and best_moment.

Write a narration script in language "{lang}" for a ~{target}s recap short.

STORY ARCHITECTURE — make every beat cause or motivate the next:
1. COLD OPEN (first 1-2 sentences): a concrete visual question, tension or
   consequence. Open a curiosity gap without spoiling the payoff.
2. SETUP: quickly establish who/what, the goal, and why this attempt matters.
3. ESCALATION: select only meaningful obstacles or discoveries. Use causal
   bridges such as "but," "so," "which meant," and "until" where natural.
4. TURN: the decisive choice, discovery, failure, or breakthrough.
5. PAYOFF: clearly answer the hook using the strongest reveal/result shots.
6. BUTTON: end on one satisfying observation or short organic CTA. Use
   "Follow for part two" only when the event map truly leaves the story open.

COHESION AND PACING:
- Each sentence must add new information, raise/answer a question, or change
  the situation. Remove repeated facts, filler, generic praise and play-by-play.
- Maintain consistent subjects and pronouns. A viewer must always understand
  what "he," "she," "they," or "it" refers to.
- Preserve cause and effect and rough chronology, except for the cold open.
- Vary sentence length and rhythm: short punches around major turns, slightly
  longer lines for essential context. Read naturally aloud.{audience}{drama}
- {nmin}-{nmax} sentences, each <= 20 words, natural spoken rhythm,
  no hashtags, no emoji, no quotes inside sentences.
- The FIRST sentence is the cold-open hook. Select the event with the strongest
  combination of hook_score, immediate visual clarity and story relevance.
  Its words MUST describe or tease what is visibly happening in that event.
  Start with tension, surprise, a bold unresolved question, or a striking
  consequence; never start with greetings, setup, or generic phrases such as
  "you won't believe". Do not reveal the entire payoff in the narration.
- The first hook image must be understandable without prior context. Prefer an
  event whose hook_reason names a concrete visible curiosity. A later payoff
  may be used as a cold open; after the first 1-2 lines, return to story order.
- EVERY sentence maps to exactly ONE event using its event_id. Copy event_id
  exactly from the EVENT MAP; never invent an ID or timestamp.
  Prefer high visual_score events; keep rough chronology; skip boring
  stretches entirely; NEVER invent visuals that are not in the event map.
- speed: how much that source segment should be sped up on screen
  (1.0 = realtime; up to 8.0 timelapse for repetitive work; money shots
  and reveals 1.0-1.5).
Return STRICT JSON:
{{"title": "...", "hook_event_id": "E0001", "sentences": [{{"text": "...",
  "event_id": "E0001", "role": "hook|setup|escalation|turn|payoff|button",
  "speed": 1.0}}]}}
JSON only."""

_DRAMA_EXTRA = """
- Strengthen the emotional through-line using only evidence in the event map.
  You may frame visible difficulty or relief, but never invent motives, doubt,
  backstory, relationships, stakes, names, facts, dialogue, or reactions."""

_US_AUDIENCE = """

US VOICE AND CULTURAL FIT (mandatory because the output language is English):
- Use contemporary, conversational American English and natural contractions.
  Favor direct, concrete wording over formal or translated-sounding prose.
- Add 1-3 light, dry, distinctly American-style witty asides across the entire
  script when the footage creates an opening. Keep each aside brief and let the
  visual remain the joke. Good modes: understatement, a clean comparison, or a
  playful reversal. Never force a joke into danger, injury, grief, or hardship.
- No dated catchphrases, meme spam, canned hype, sarcasm aimed at a person,
  stereotypes, regional caricatures, politics, profanity, or culture-specific
  claims unsupported by the footage. Humor must not obscure story clarity.
- Avoid AI clichés such as "little did they know," "against all odds," "game
  changer," "journey," "masterpiece," and "what happened next."""


def _build_script(job: CondenseJob, events: list[dict], total: float,
                  progress) -> dict:
    # Cache cũ chưa có ID: bổ sung ổn định để LLM không phải tự đoán timestamp.
    for i, event in enumerate(events):
        event.setdefault("event_id", f"E{i + 1:04d}")
        event.setdefault("hook_score", 1)
        event.setdefault("hook_reason", "")
        event.setdefault("best_moment", event.get("start", 0.0))
    event_by_id = {str(e["event_id"]): e for e in events}
    max_hook_score = max((int(e.get("hook_score") or 1) for e in events), default=1)
    n_min = max(8, int(job.target_sec / 5.5))
    n_max = max(n_min + 4, int(job.target_sec / 3.8))
    prompt = _SCRIPT_PROMPT.format(
        style="a genre-appropriate American recap, documentary, or transformation story",
        ctx=f' ("{job.context.strip()}")' if job.context.strip() else "",
        lang=job.language, target=job.target_sec,
        audience=_US_AUDIENCE if job.language.lower().startswith("en") else "",
        drama=_DRAMA_EXTRA if job.dramatize else "",
        nmin=n_min, nmax=n_max,
    ) + "\n\nEVENT MAP:\n" + json.dumps(events, ensure_ascii=False)

    feedback = ""
    last_err = "?"
    for attempt in range(3):
        progress(f"✍ Viết kịch bản thuyết minh (lượt {attempt + 1})…")
        model = job.llm_model or (
            "gemini-2.5-flash" if job.llm_provider == "gemini" else None)
        out = _llm._chat(prompt + feedback, provider=job.llm_provider,
                         api_key=job.llm_api_key, model=model)
        try:
            data = vu._loads_salvage(_strip_fence(out))
        except json.JSONDecodeError:
            last_err = "JSON không hợp lệ"
            feedback = "\n\nPREVIOUS OUTPUT WAS INVALID JSON. Return JSON only."
            continue
        if isinstance(data, list):
            data = {"title": "", "sentences": data}
        sents = [s for s in data.get("sentences", [])
                 if isinstance(s, dict) and str(s.get("text", "")).strip()]
        declared_hook = str(data.get("hook_event_id") or "").strip()
        if sents and declared_hook:
            sents[0]["event_id"] = declared_hook
        chosen_hook = event_by_id.get(str(sents[0].get("event_id", ""))) if sents else None
        if not chosen_hook:
            last_err = "hook không tham chiếu event_id hợp lệ"
            feedback = ("\n\nPREVIOUS ATTEMPT FAILED: the hook_event_id was not "
                        "an exact ID from EVENT MAP. Choose a valid event_id.")
            continue
        chosen_score = int(chosen_hook.get("hook_score") or 1)
        if chosen_score < max_hook_score - 1:
            last_err = f"hook_score quá thấp ({chosen_score}/{max_hook_score})"
            feedback = (f"\n\nPREVIOUS ATTEMPT FAILED: its hook event scored only "
                        f"{chosen_score}, while the best score is {max_hook_score}. "
                        "Choose a top hook candidate and rewrite the opening words "
                        "to match its visible action.")
            continue
        clean = []
        for index, s in enumerate(sents):
            event_id = str(s.get("event_id") or "").strip()
            event = event_by_id.get(event_id)
            if not event:
                continue
            a = max(0.0, min(float(event["start"]), total - 1))
            b = min(float(event["end"]), total)
            # Cảnh đầu mở ngay tại khoảnh khắc Gemini chấm là mạnh nhất, thay
            # vì chạy từ đầu một event dài và bỏ lỡ đúng hình hook.
            if index == 0:
                best = max(a, min(float(event.get("best_moment", a)), b - 0.2))
                a = max(a, best - 0.25)
                b = min(b, a + 8.0)  # giữ hook tập trung, không tua cả event dài
            if b <= a:
                b = min(a + 6.0, total)
            try:
                sp = float(s.get("speed", 2.0))
            except (TypeError, ValueError):
                sp = 2.0
            clean.append({"text": str(s["text"]).strip(),
                          "src_start": a, "src_end": b,
                          "event_id": event_id,
                          "role": "hook" if index == 0 else str(s.get("role", "story")).lower(),
                          "speed": max(0.5, min(10.0, sp))})
        if len(clean) >= max(6, n_min - 4):
            roles = {s["role"] for s in clean}
            required = {"hook", "setup", "escalation", "payoff"}
            if not required.issubset(roles):
                missing = ", ".join(sorted(required - roles))
                last_err = f"kết cấu thiếu beat: {missing}"
                feedback = (f"\n\nPREVIOUS ATTEMPT FAILED: the story structure "
                            f"is missing these required roles: {missing}. Rewrite "
                            "for a clear hook, setup, escalation, turn, payoff, "
                            "and button while keeping valid EVENT MAP IDs.")
                continue
            data["sentences"] = clean
            progress(f"🪝 Hook: {clean[0]['event_id']} tại "
                     f"{clean[0]['src_start']:.1f}s — "
                     f"{chosen_hook.get('hook_reason') or chosen_hook.get('action', '')}")
            return data
        last_err = f"chỉ {len(clean)} câu hợp lệ (cần >= {n_min - 4})"
        feedback = (f"\n\nPREVIOUS ATTEMPT FAILED: {last_err}. "
                    f"Return {n_min}-{n_max} sentences, all fields required.")
    raise RuntimeError(f"LLM không viết được kịch bản hợp lệ: {last_err}")


def _strip_fence(txt: str) -> str:
    t = txt.strip()
    t = re.sub(r"^```(?:json)?\s*", "", t)
    return re.sub(r"\s*```$", "", t)


def _tts_sentences(job: CondenseJob, sents: list[dict], vdir: str,
                   progress) -> None:
    os.makedirs(vdir, exist_ok=True)
    prov = tts_mod.get_provider(job.tts_provider)
    kw: dict = {}
    if job.tts_provider == "edge":
        kw = {"voice": job.tts_voice or "en-US-ChristopherNeural",
              "rate": job.tts_rate}
    elif job.tts_provider in ("kokoro", "openai", "elevenlabs", "minimax", "vixtts"):
        kw = {"voice": job.tts_voice}
    for i, s in enumerate(sents):
        out = os.path.join(vdir, f"v{i:02d}.mp3")
        if not (os.path.isfile(out) and os.path.getsize(out) > 0):
            try:
                prov.synth(s["text"], out, **kw)
            except Exception:
                time.sleep(2.0)         # blip mạng -> thử lại 1 lần
                prov.synth(s["text"], out, **kw)
        s["voice"] = out
        s["vdur"] = ff.get_duration(out)
        if s["vdur"] <= 0:
            raise RuntimeError(f"TTS câu {i + 1} không ra audio")
        progress(f"🔊 Giọng đọc {i + 1}/{len(sents)} ({s['vdur']:.1f}s)")


def _crop_vf(job: CondenseJob, zoom: float) -> str:
    """Chuỗi filter: crop tỉ lệ đích (kèm zoom nhẹ chống trùng) -> scale."""
    parts = []
    if job.aspect != "keep":
        w, h = (9, 16) if job.aspect == "9:16" else (16, 9)
        # vùng crop = khung đích / zoom (zoom>1 -> lấy vùng nhỏ hơn = phóng to)
        parts.append(
            f"crop='min(iw,ih*{w}/{h})/{zoom:.4f}':"
            f"'min(ih,iw*{h}/{w})/{zoom:.4f}'")
        parts.append(f"scale={job.width}:{job.height}:flags=lanczos")
    elif zoom > 1.001:
        parts.append(f"crop='iw/{zoom:.4f}':'ih/{zoom:.4f}'")
        parts.append("scale=trunc(iw/2)*2:trunc(ih/2)*2")
    parts.append("setsar=1")
    return ",".join(parts)


def _cut_clips(job: CondenseJob, src: str, sents: list[dict], cdir: str,
               total: float, progress) -> list[str]:
    """Cắt từng cảnh từ bản gốc: tua nhanh khớp giọng đọc + đuôi thừa cho
    crossfade. Encode ĐỒNG NHẤT (x264/fps/pixfmt) -> nối không chớp đen."""
    os.makedirs(cdir, exist_ok=True)
    fmpg = ff.find_ffmpeg()
    gap = 0.12
    clips = []
    n = len(sents)
    for i, s in enumerate(sents):
        d = s["vdur"] + gap                       # thời lượng hiển thị của câu
        span = max(0.5, s["src_end"] - s["src_start"])
        lo = job.speed_slowmo if s.get("speed", 2.0) <= 1.2 else job.speed_min
        speed = max(lo, min(job.speed_max, span / d))
        tail = job.xfade if i < n - 1 else 0.0    # đuôi thừa cho crossfade
        need = (d + tail) * speed                 # số giây nguồn cần lấy
        start = min(s["src_start"], max(0.0, total - need - 0.5))
        eq = ""
        if job.originality:
            zoom = 1.05 if i % 2 else 1.02        # zoom xen kẽ chống trùng lặp
            eq = ",eq=saturation=1.06:contrast=1.03,unsharp=3:3:0.4"
        else:
            zoom = 1.0
        vf = (f"setpts=PTS/{speed:.4f},fps={job.fps},"
              f"{_crop_vf(job, zoom)}{eq}")
        if job.flip:
            vf = "hflip," + vf
        clip = os.path.join(cdir, f"c{i:02d}.mp4")
        p = subprocess.run(
            [fmpg, "-y", "-ss", f"{start:.3f}", "-t", f"{need:.3f}",
             "-i", src, "-an", "-vf", vf, "-t", f"{d + tail:.3f}",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
             "-pix_fmt", "yuv420p", clip],
            capture_output=True, text=True, encoding="utf-8", errors="replace")
        if p.returncode != 0:
            raise RuntimeError(f"Cắt cảnh {i + 1} thất bại:\n{p.stderr[-800:]}")
        s["show_dur"] = d
        clips.append(clip)
        progress(f"🎬 Cảnh {i + 1}/{n}: nguồn {start:.0f}s x{speed:.1f} "
                 f"-> {d:.1f}s")
    return clips


def _xfade_concat(job: CondenseJob, clips: list[str], sents: list[dict],
                  out: str) -> str:
    """Nối video-only bằng xfade. Mỗi clip đã có sẵn đuôi thừa = xfade nên
    phần hiển thị của từng câu GIỮ NGUYÊN độ dài -> đồng bộ thuyết minh,
    không chớp đen (crossfade trộn khung hình, không chèn frame trống)."""
    if len(clips) == 1:
        import shutil
        shutil.copy2(clips[0], out)
        return out
    fmpg = ff.find_ffmpeg()
    x = job.xfade
    args = [fmpg, "-y"]
    for c in clips:
        args += ["-i", c]
    fc = []
    prev = "[0:v]"
    offset = sents[0]["show_dur"]
    for i in range(1, len(clips)):
        lab = f"[v{i}]"
        fc.append(f"{prev}[{i}:v]xfade=transition=fade:duration={x:.3f}:"
                  f"offset={offset:.3f}{lab}")
        prev = lab
        offset += sents[i]["show_dur"]
    args += ["-filter_complex", ";".join(fc), "-map", prev,
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
             "-pix_fmt", "yuv420p", "-r", str(job.fps), out]
    p = subprocess.run(args, capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    if p.returncode != 0:
        raise RuntimeError(f"Nối crossfade thất bại:\n{p.stderr[-1200:]}")
    return out


def _build_narration(job: CondenseJob, sents: list[dict], adir: str,
                     out_m4a: str) -> str:
    """Ghép giọng đọc: mỗi câu pad đúng bằng thời lượng hiển thị của cảnh,
    thêm khoảng dẫn xfade/2 ở đầu để lời rơi giữa điểm chuyển cảnh."""
    os.makedirs(adir, exist_ok=True)
    fmpg = ff.find_ffmpeg()
    padded = []
    for i, s in enumerate(sents):
        w = os.path.join(adir, f"p{i:02d}.wav")
        p = subprocess.run(
            [fmpg, "-y", "-i", s["voice"],
             "-af", "apad,aformat=sample_rates=44100:channel_layouts=stereo",
             "-t", f"{s['show_dur']:.3f}", w],
            capture_output=True, text=True, encoding="utf-8", errors="replace")
        if p.returncode != 0:
            raise RuntimeError(f"Pad audio câu {i + 1} lỗi:\n{p.stderr[-500:]}")
        padded.append(w)
    lst = os.path.join(adir, "list.txt")
    with open(lst, "w", encoding="utf-8") as f:
        f.writelines(f"file '{x.replace(chr(92), '/')}'\n" for x in padded)
    lead_ms = int(job.xfade * 500)
    p = subprocess.run(
        [fmpg, "-y", "-f", "concat", "-safe", "0", "-i", lst,
         "-af", f"adelay={lead_ms}|{lead_ms},apad=pad_dur={job.xfade:.3f}",
         "-c:a", "aac", "-b:a", "160k", out_m4a],
        capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        raise RuntimeError(f"Ghép thuyết minh lỗi:\n{p.stderr[-800:]}")
    return out_m4a


def _burn_word_captions(job: CondenseJob, video: str, narration: str,
                        workdir: str, out: str, progress) -> str:
    words = stt.transcribe_words(narration, language=job.language,
                                 progress=progress)
    if not words:
        progress("⚠ Không lấy được mốc từng từ — bỏ qua caption")
        import shutil
        shutil.copy2(video, out)
        return out
    ass = os.path.join(workdir, "captions.ass")
    if job.aspect == "keep":
        info = ff.probe_video(video)
        pw, phh = int(info.get("width") or 1080), int(info.get("height") or 1920)
    else:
        pw, phh = job.width, job.height
    subs.build_word_ass(words, ass, play_w=pw, play_h=phh,
                        font=job.caption_font,
                        font_size=max(48, int(pw * 0.085)))
    fmpg = ff.find_ffmpeg()
    esc = ass.replace("\\", "/").replace(":", "\\:").replace("'", "'\\''")
    p = subprocess.run(
        [fmpg, "-y", "-i", video, "-vf", f"ass='{esc}'",
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
         "-pix_fmt", "yuv420p", "-an", out],
        capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        raise RuntimeError(f"Burn caption lỗi:\n{p.stderr[-800:]}")
    return out


def condense(job: CondenseJob, progress=None) -> str:
    progress = progress or (lambda *_: None)
    t0 = time.time()
    # Timestamp theo giây có thể làm hai request dùng chung cache/file trung gian.
    # UUID tách biệt workdir nhưng vẫn giữ workdir truyền vào để resume có chủ đích.
    workdir = job.workdir or os.path.join(
        os.path.expanduser("~"), "VoiceStudio", "work",
        f"condense_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:8]}")
    os.makedirs(workdir, exist_ok=True)
    os.makedirs(os.path.dirname(os.path.abspath(job.out_path)), exist_ok=True)

    # 1) Nguồn
    src = job.source
    if re.match(r"^https?://", src.strip(), re.I):
        progress("⬇ Tải video nguồn…")
        files = downloader.download(
            src.strip(), os.path.join(workdir, "src"), mode="video",
            max_height=1080, cookies_browser=job.cookies_browser,
            cookies_file=job.cookies_file, progress=progress)
        if not files:
            raise RuntimeError("Không tải được video nguồn")
        src = files[0]
    if not os.path.isfile(src):
        raise RuntimeError(f"Không thấy file nguồn: {src}")
    total = ff.get_duration(src)
    progress(f"Nguồn: {os.path.basename(src)} ({total / 60:.1f} phút)")

    # 2) Gemini đọc hiểu video (bước ĐẮT nhất -> resume nếu đã có bản đồ:
    #    job chết ở bước sau chạy lại không tốn tiền/thời gian phân tích lại)
    ev_cache = os.path.join(workdir, "event_map.json")
    if os.path.isfile(ev_cache):
        events = json.load(open(ev_cache, encoding="utf-8"))
        progress(f"🧠 Dùng lại bản đồ sự kiện đã có ({len(events)} mục)")
    else:
        events = vu.analyze_video(
            src, job.gemini_key, context=job.context,
            workdir=os.path.join(workdir, "analyze"), progress=progress)
        progress(f"🧠 Bản đồ sự kiện: {len(events)} mục")
        _dump(workdir, "event_map.json", events)

    # 3) Kịch bản
    script = _build_script(job, events, total, progress)
    sents = script["sentences"]
    _dump(workdir, "script.json", script)
    progress(f"📝 Kịch bản: {len(sents)} câu")

    # 4) TTS
    _tts_sentences(job, sents, os.path.join(workdir, "voice"), progress)

    # 5) Cắt cảnh + nối crossfade
    clips = _cut_clips(job, src, sents, os.path.join(workdir, "clips"),
                       total, progress)
    progress("🔗 Nối cảnh (crossfade)…")
    video = _xfade_concat(job, clips, sents,
                          os.path.join(workdir, "video_nocap.mp4"))

    # 6) Caption từng-từ
    narration = _build_narration(job, sents, os.path.join(workdir, "audio"),
                                 os.path.join(workdir, "narration.m4a"))
    if job.captions:
        progress("💬 Caption từng-từ…")
        video = _burn_word_captions(job, video, narration, workdir,
                                    os.path.join(workdir, "video_cap.mp4"),
                                    progress)

    # 7) Ghép tiếng (+ BGM) và xoá metadata nguồn
    progress("🎚 Ghép thuyết minh…")
    fmpg = ff.find_ffmpeg()
    merged = os.path.join(workdir, "merged.mp4")
    p = subprocess.run(
        [fmpg, "-y", "-i", video, "-i", narration, "-map", "0:v", "-map", "1:a",
         "-c:v", "copy", "-c:a", "copy", "-map_metadata", "-1",
         "-shortest", merged],
        capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        raise RuntimeError(f"Ghép tiếng lỗi:\n{p.stderr[-800:]}")
    if job.bgm_path and os.path.isfile(job.bgm_path):
        progress("🎵 Nhạc nền…")
        ff.add_background_music(merged, job.bgm_path, job.out_path,
                                music_volume=job.bgm_volume)
    else:
        import shutil
        shutil.copy2(merged, job.out_path)

    # 8) Lưu kịch bản cạnh video
    txt = os.path.splitext(job.out_path)[0] + "_script.txt"
    with open(txt, "w", encoding="utf-8") as f:
        f.write((script.get("title", "") or "") + "\n\n")
        f.writelines(s["text"] + "\n" for s in sents)

    progress(f"✅ Xong sau {(time.time() - t0) / 60:.1f} phút: {job.out_path}")
    return job.out_path


def _dump(workdir: str, name: str, obj) -> None:
    with open(os.path.join(workdir, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
