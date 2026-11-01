# -*- coding: utf-8 -*-
"""Đọc hiểu NỘI DUNG HÌNH ẢNH của video dài bằng Gemini (Files API).

Dùng cho các nguồn ít/không có lời thoại (restoration, build, chế tác...)
mà transcript Whisper không nói lên được gì — Gemini "xem" trực tiếp video
và trả về BẢN ĐỒ SỰ KIỆN (event map) có timestamp tuyệt đối:

    [{"start": 119.0, "end": 126.0, "action": "...", "detail": "...",
      "stage": "teardown", "visual_score": 4, "milestone": true}, ...]

Quy trình: nén bản phân tích 480p -> tách chunk ~11 phút -> upload Files API
-> generateContent từng chunk -> ghép map theo offset. Các luật rút từ chạy
thật (PoC 26/07/2026):
  - Prompt PHẢI ép độ phủ (nêu thời lượng chunk + sự kiện cuối chạm cuối
    chunk), nếu không model hay "xem tắt" — chỉ tả vài phút đầu.
  - Output JSON có thể cụt do chạm trần token -> cứu về phần tử hoàn chỉnh
    cuối cùng thay vì fail.
  - Hình dạng JSON thất thường (mảng trần hoặc {"events": [...]}) -> nhận
    cả hai.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import time

import requests

from . import ffmpeg_utils as ff

_BASE = "https://generativelanguage.googleapis.com"
DEFAULT_MODEL = "gemini-2.5-flash"
CHUNK_SEC = 660          # ~11 phút/chunk — dài hơn dễ bị "xem tắt"/lệch mốc
_ANALYZE_HEIGHT = 480    # bản phân tích: hiểu nội dung không cần full-res

_MAP_PROMPT = """You are analyzing one chunk of a long video. {context}
This chunk is EXACTLY {dur} long. Watch it FROM START TO END — do NOT stop early.
Your LAST event's end must be within 60 seconds of {dur}. Coverage of the full
duration is the single most important requirement.
Return STRICT JSON:
{{"events": [{{"start": "MM:SS", "end": "MM:SS", "action": "...", "detail": "...",
             "stage": "...", "visual_score": 1, "milestone": false,
             "hook_score": 1, "hook_reason": "...", "best_moment": "MM:SS"}}]}}
Rules:
- Timestamps are RELATIVE TO THIS CHUNK, chronological, covering the whole chunk
  (no gap > 40 seconds).
- One event per distinct work step or notable moment.
- action: short verb phrase (what physically happens). detail: notable objects,
  condition or result. stage: one-word phase label of the overall process.
- visual_score 1-5; 5 = spectacular money shot (big reveal, before/after,
  first start, satisfying transformation).
- milestone=true only for major turning points.
- hook_score 1-5 measures whether THIS EXACT SHOT can stop a scrolling viewer
  in the first 1-3 seconds. Reward immediate visual clarity, surprise, danger,
  emotion, dramatic before/after contrast, an unresolved question, or a striking
  result. Do not give a high hook score merely because the event is important.
- hook_reason: one short, concrete explanation of what the viewer sees and why
  it creates curiosity. best_moment: the precise timestamp inside this event
  where its strongest hook frame/action begins (relative to this chunk).
JSON only, no commentary."""


# ---------- HTTP helpers (key qua header, KHÔNG nhét vào URL) ----------

def _upload_file(path: str, api_key: str) -> str:
    """Upload 1 file lên Files API (resumable). Trả về name (files/xxx)."""
    size = os.path.getsize(path)
    r = requests.post(
        f"{_BASE}/upload/v1beta/files",
        headers={"x-goog-api-key": api_key,
                 "X-Goog-Upload-Protocol": "resumable",
                 "X-Goog-Upload-Command": "start",
                 "X-Goog-Upload-Header-Content-Length": str(size),
                 "X-Goog-Upload-Header-Content-Type": "video/mp4",
                 "Content-Type": "application/json"},
        json={"file": {"display_name": os.path.basename(path)}}, timeout=60)
    r.raise_for_status()
    up_url = r.headers.get("X-Goog-Upload-URL")
    if not up_url:
        raise RuntimeError("Files API không trả URL upload")
    with open(path, "rb") as f:
        r2 = requests.post(up_url,
                           headers={"X-Goog-Upload-Command": "upload, finalize",
                                    "X-Goog-Upload-Offset": "0"},
                           data=f, timeout=3600)
    r2.raise_for_status()
    return r2.json()["file"]["name"]


def _wait_active(name: str, api_key: str, timeout_s: int = 600) -> str:
    """Chờ Google xử lý xong file. Trả về file_uri."""
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        r = requests.get(f"{_BASE}/v1beta/{name}",
                         headers={"x-goog-api-key": api_key}, timeout=30)
        r.raise_for_status()
        j = r.json()
        state = j.get("state")
        if state == "ACTIVE":
            return j["uri"]
        if state == "FAILED":
            raise RuntimeError(f"Gemini xử lý file thất bại: {name}")
        time.sleep(5)
    raise RuntimeError("Hết thời gian chờ Gemini xử lý video")


def _delete_file(name: str, api_key: str) -> None:
    try:
        requests.delete(f"{_BASE}/v1beta/{name}",
                        headers={"x-goog-api-key": api_key}, timeout=30)
    except requests.RequestException:
        pass  # dọn rác best-effort — Google tự xoá sau 48h


def _generate(parts: list, api_key: str, model: str,
              temperature: float = 0.3) -> str:
    r = requests.post(
        f"{_BASE}/v1beta/models/{model}:generateContent",
        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
        json={"contents": [{"parts": parts}],
              "generationConfig": {"temperature": temperature,
                                   "maxOutputTokens": 32768,
                                   "responseMimeType": "application/json"}},
        timeout=900)
    r.raise_for_status()
    j = r.json()
    cands = j.get("candidates") or []
    if not cands:
        raise RuntimeError(f"Gemini không trả kết quả: {str(j)[:300]}")
    return "".join(p.get("text", "")
                   for p in cands[0].get("content", {}).get("parts", []))


# ---------- Parse ----------

def _loads_salvage(txt: str):
    """json.loads chịu được JSON cụt (chạm trần output): cắt về object
    hoàn chỉnh cuối cùng rồi đóng mảng."""
    try:
        return json.loads(txt)
    except json.JSONDecodeError:
        cut = txt.rfind("},")
        if cut == -1:
            raise
        head = txt[:cut + 1]
        a = head.find("[")
        if a == -1:
            raise
        return json.loads(head[a:] + "]")


def _mmss(ts) -> float | None:
    m = re.match(r"(\d+):(\d+)(?::(\d+))?$", str(ts).strip())
    if not m:
        return None
    g = [int(x) for x in m.groups() if x is not None]
    return g[0] * 60 + g[1] if len(g) == 2 else g[0] * 3600 + g[1] * 60 + g[2]


def _parse_events(txt: str, offset: float, chunk_dur: float) -> list[dict]:
    data = _loads_salvage(txt)
    raw = data if isinstance(data, list) else data.get("events", [])
    if not isinstance(raw, list):
        return []
    evs: list[dict] = []
    for e in raw:
        if not isinstance(e, dict):
            continue
        s0 = _mmss(e.get("start"))
        if s0 is None or s0 > chunk_dur + 90:   # mốc vượt xa chunk -> rác
            continue
        s1 = _mmss(e.get("end"))
        if s1 is None or s1 <= s0:
            s1 = s0 + 8.0
        best = _mmss(e.get("best_moment"))
        if best is None or best < s0 or best > s1:
            best = s0
        evs.append({"start": round(offset + s0, 1),
                    "end": round(offset + min(s1, chunk_dur + 5), 1),
                    "action": str(e.get("action", ""))[:200],
                    "detail": str(e.get("detail", ""))[:300],
                    "stage": str(e.get("stage", ""))[:40],
                    "visual_score": int(e.get("visual_score") or 3),
                    "milestone": bool(e.get("milestone")),
                    "hook_score": max(1, min(5, int(e.get("hook_score") or 1))),
                    "hook_reason": str(e.get("hook_reason", ""))[:300],
                    "best_moment": round(offset + best, 1)})
    evs.sort(key=lambda x: x["start"])
    return evs


def _coverage_ratio(evs: list[dict], offset: float, dur: float) -> float:
    if not evs:
        return 0.0
    return max(0.0, min(1.0, (evs[-1]["end"] - offset) / max(1.0, dur)))


# ---------- Pipeline ----------

def _make_analysis_copy(src: str, workdir: str, progress) -> str:
    """Bản 480p để upload nhanh — hiểu nội dung không cần độ phân giải gốc."""
    info = ff.probe_video(src)
    h = int(info.get("height") or 0)
    if 0 < h <= _ANALYZE_HEIGHT:
        return src
    out = os.path.join(workdir, "analyze_480p.mp4")
    if os.path.isfile(out):
        return out
    progress(f"Nén bản phân tích {_ANALYZE_HEIGHT}p…")
    fmpg = ff.find_ffmpeg()
    p = subprocess.run(
        [fmpg, "-y", "-i", src, "-vf", f"scale=-2:{_ANALYZE_HEIGHT}",
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
         "-c:a", "aac", "-b:a", "64k", "-ac", "1", out],
        capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        raise RuntimeError(f"Nén bản phân tích thất bại:\n{p.stderr[-1200:]}")
    return out


def _split_chunks(src: str, workdir: str, chunk_sec: float) -> list[dict]:
    total = ff.get_duration(src)
    if total <= 0:
        raise RuntimeError("Không đọc được thời lượng video nguồn")
    fmpg = ff.find_ffmpeg()
    chunks = []
    t, i = 0.0, 0
    while t < total - 1:
        d = min(chunk_sec, total - t)
        out = os.path.join(workdir, f"an_chunk_{i}.mp4")
        if not os.path.isfile(out):
            p = subprocess.run(
                [fmpg, "-y", "-ss", f"{t:.2f}", "-i", src, "-t", f"{d:.2f}",
                 "-c", "copy", out],
                capture_output=True, text=True, encoding="utf-8", errors="replace")
            if p.returncode != 0:
                raise RuntimeError(f"Tách chunk thất bại:\n{p.stderr[-800:]}")
        chunks.append({"path": out, "offset": t, "dur": d})
        t += d
        i += 1
    return chunks


def analyze_video(
    source_path: str,
    api_key: str,
    *,
    model: str = DEFAULT_MODEL,
    context: str = "",           # 1 câu mô tả video giúp model bám chủ đề
    chunk_sec: float = CHUNK_SEC,
    workdir: str | None = None,
    progress=None,
) -> list[dict]:
    """Trả về event map tuyệt đối (giây) của toàn bộ video."""
    progress = progress or (lambda *_: None)
    if not api_key:
        raise RuntimeError("Cần Gemini API key để đọc hiểu video")
    workdir = workdir or tempfile.mkdtemp(prefix="vs_vu_")
    os.makedirs(workdir, exist_ok=True)

    ana = _make_analysis_copy(source_path, workdir, progress)
    chunks = _split_chunks(ana, workdir, chunk_sec)
    progress(f"Video {ff.get_duration(ana):.0f}s -> {len(chunks)} chunk phân tích")

    ctx = context.strip() or "General long-form video."
    all_events: list[dict] = []
    for i, c in enumerate(chunks):
        progress(f"⬆ Upload chunk {i + 1}/{len(chunks)} lên Gemini…")
        name = _upload_file(c["path"], api_key)
        try:
            uri = _wait_active(name, api_key)
            dur_txt = f"{int(c['dur']) // 60}:{int(c['dur']) % 60:02d}"
            prompt = _MAP_PROMPT.format(context=ctx, dur=dur_txt)
            progress(f"👁 Gemini đang xem chunk {i + 1}/{len(chunks)}…")
            evs: list[dict] = []
            for attempt in (1, 2):
                txt = _generate(
                    [{"file_data": {"mime_type": "video/mp4", "file_uri": uri}},
                     {"text": prompt}], api_key, model)
                evs = _parse_events(txt, c["offset"], c["dur"])
                cov = _coverage_ratio(evs, c["offset"], c["dur"])
                if evs and cov >= 0.75:
                    break
                # Phủ thiếu ("xem tắt") -> nhắc lại 1 lần, gắt hơn
                progress(f"⚠ Chunk {i + 1} chỉ phủ {cov * 100:.0f}% — thử lại…")
                prompt = (_MAP_PROMPT.format(context=ctx, dur=dur_txt)
                          + f"\nPREVIOUS ATTEMPT FAILED: it stopped at "
                          f"{(evs[-1]['end'] - c['offset']) if evs else 0:.0f}s "
                          f"out of {dur_txt}. You MUST describe events all the "
                          f"way to {dur_txt}.")
            if not evs:
                raise RuntimeError(f"Gemini không trả sự kiện cho chunk {i + 1}")
            progress(f"✓ Chunk {i + 1}: {len(evs)} sự kiện")
            all_events.extend(evs)
        finally:
            _delete_file(name, api_key)

    all_events.sort(key=lambda x: x["start"])
    for i, event in enumerate(all_events):
        event["event_id"] = f"E{i + 1:04d}"
    return all_events
