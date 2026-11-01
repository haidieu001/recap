"""PHÂN VAI — gán nhãn người nói cho từng câu thoại (để lồng tiếng đa giọng).

Điểm VƯỢT Revo: Revo dùng MỘT giọng cho cả video. Ở đây mỗi nhân vật/đoạn có
thể một giọng khác nhau. Cách nhận diện: nhờ LLM đọc thoại (có ngữ cảnh) và suy
ra người nói — không cần model diarization nặng, chạy được offline-CPU.
"""
from __future__ import annotations

from .subtitles import Segment
from . import llm as _llm
from .recap import _extract_json_array


def detect_speakers(
    segments: list[Segment],
    *,
    max_speakers: int = 4,
    provider: str = "deepseek",
    api_key: str | None = None,
    model: str | None = None,
    progress=None,
) -> list[Segment]:
    """Gán segment.speaker qua LLM. Nhãn ngắn, nhất quán (Người kể, Nam 1, Nữ 1…)."""
    p = progress or (lambda *_: None)
    if not segments:
        return segments

    known: list[str] = []
    CH = 50
    for i in range(0, len(segments), CH):
        batch = segments[i:i + CH]
        lines = []
        for j, s in enumerate(batch):
            idx = i + j
            t = (s.text or "").strip()
            tr = (s.translated or "").strip()
            line = f"{idx}. {t}"
            if tr and tr != t:
                line += f"   → {tr}"
            lines.append(line)
        known_hint = (f"Các nhân vật đã xác định: {', '.join(known)}. "
                      "Ưu tiên dùng lại nhãn này khi hợp lý. " if known else "")
        prompt = (
            "Đây là thoại của một video/phim, mỗi dòng bắt đầu bằng CHỈ SỐ. "
            "Hãy xác định NGƯỜI NÓI của từng dòng dựa vào ngữ cảnh (xưng hô, "
            "đối đáp, tên được nhắc, lời dẫn truyện). "
            f"Dùng nhãn NGẮN, nhất quán (ví dụ: Người kể, Nam 1, Nữ 1, Ông lão). "
            f"Tối đa {max_speakers} nhân vật. {known_hint}"
            "CHỈ trả về một mảng JSON, mỗi phần tử {\"i\": <chỉ số dòng>, "
            "\"speaker\": \"<nhãn>\"}. Không giải thích.\n\n"
            + "\n".join(lines)
        )
        try:
            out = _llm._chat(prompt, provider=provider, api_key=api_key, model=model)
        except Exception as e:  # noqa: BLE001
            p(f"⚠ Phân vai lỗi ở lô {i}: {e}")
            continue
        for item in _extract_json_array(out):
            try:
                k = int(item.get("i"))
                sp = str(item.get("speaker", "")).strip()
            except (TypeError, ValueError, AttributeError):
                continue  # phần tử không phải object {i,speaker} → bỏ qua
            # k là chỉ số GLOBAL nhưng chỉ nhận trong PHẠM VI LÔ hiện tại —
            # LLM ảo giác index lô khác sẽ không ghi đè kết quả đã gán đúng.
            if i <= k < i + len(batch) and sp:
                segments[k].speaker = sp
                if sp not in known:
                    known.append(sp)
        p(f"Phân vai {min(i + CH, len(segments))}/{len(segments)} câu, "
          f"{len(known)} nhân vật.")

    # điền các câu chưa gán = nhân vật gần nhất (hoặc 'Người kể')
    last = known[0] if known else "Người kể"
    for s in segments:
        if s.speaker:
            last = s.speaker
        else:
            s.speaker = last
    return segments


def unique_speakers(segments: list[Segment]) -> list[str]:
    """Danh sách nhân vật xuất hiện, theo thứ tự gặp."""
    seen: list[str] = []
    for s in segments:
        sp = (s.speaker or "").strip()
        if sp and sp not in seen:
            seen.append(sp)
    return seen


# ---------- PHÂN VAI ÂM HỌC (theo cao độ giọng, không cần model nặng) ----------

def _seg_f0(sig, sr: int):
    """Ước lượng cao độ (F0, Hz) một đoạn tín hiệu bằng tự tương quan.
    Trả None nếu đoạn không đủ dữ liệu hữu thanh."""
    import numpy as np
    frame = int(0.04 * sr)
    hop = int(0.02 * sr)
    if len(sig) < frame:
        return None
    lo, hi = int(sr / 350), int(sr / 80)      # dải lag ~ 80–350 Hz (giọng người)
    f0s = []
    for i in range(0, len(sig) - frame, hop):
        w = sig[i:i + frame]
        if np.sqrt(np.mean(w * w)) < 0.015:   # bỏ khung im lặng
            continue
        w = w - w.mean()
        ac = np.correlate(w, w, "full")[frame - 1:]
        if len(ac) <= hi or ac[0] <= 0:
            continue
        lag = lo + int(np.argmax(ac[lo:hi]))
        if ac[lag] < 0.3 * ac[0]:             # đỉnh không đủ rõ -> không tin
            continue
        f0s.append(sr / lag)
    return float(np.median(f0s)) if f0s else None


def _kmeans_1d(vals, k: int, iters: int = 25):
    import numpy as np
    vals = np.asarray(vals, dtype=float)
    k = max(1, min(k, len(np.unique(vals))))
    cs = np.quantile(vals, np.linspace(0, 1, k + 2)[1:-1]) if k > 1 else np.array([vals.mean()])
    lab = np.zeros(len(vals), dtype=int)
    for _ in range(iters):
        lab = np.abs(vals[:, None] - cs[None, :]).argmin(1)
        new = np.array([vals[lab == j].mean() if np.any(lab == j) else cs[j] for j in range(k)])
        if np.allclose(new, cs):
            break
        cs = new
    return lab, cs


def detect_speakers_acoustic(
    video_path: str,
    segments: list[Segment],
    *,
    max_speakers: int = 4,
    progress=None,
) -> list[Segment]:
    """Gán segment.speaker theo CAO ĐỘ GIỌNG (gom nhóm giọng trầm/cao). Nhanh,
    chạy local-CPU, không cần model. Nhãn 'Giọng 1' (trầm) … theo thứ tự cao độ."""
    import os
    import tempfile
    import wave
    import numpy as np
    from . import ffmpeg_utils as ff
    p = progress or (lambda *_: None)
    if not segments:
        return segments

    p("Đang tách âm thanh để phân tích cao độ giọng…")
    # WAV tạm vào thư mục temp — KHÔNG ghi cạnh video nguồn (thư mục nguồn có
    # thể read-only: ổ mạng/thẻ khoá; 2 job cùng video cũng hết giẫm chân nhau).
    fd, wav = tempfile.mkstemp(prefix="vs_diar_", suffix=".wav")
    os.close(fd)
    try:
        ff.extract_audio(video_path, wav, sr=16000)
        with wave.open(wav, "rb") as w:
            sr = w.getframerate()
            raw = w.readframes(w.getnframes())
        sig = np.frombuffer(raw, dtype=np.int16).astype(np.float32)
        if sig.size:
            sig /= (np.abs(sig).max() or 1.0)
    finally:
        try:
            os.remove(wav)
        except OSError:
            pass

    f0s = []
    for s in segments:
        a, b = int(s.start * sr), int(s.end * sr)
        f0s.append(_seg_f0(sig[a:b], sr) if b > a else None)
    valid_idx = [i for i, f in enumerate(f0s) if f]
    if len(valid_idx) < 2:
        for s in segments:
            s.speaker = s.speaker or "Giọng 1"
        return segments

    vals = [f0s[i] for i in valid_idx]
    lab, cs = _kmeans_1d(vals, max_speakers)
    order = list(np.argsort(cs))                    # cluster trầm -> cao
    rank = {c: r for r, c in enumerate(order)}
    label = {}
    for j, i in enumerate(valid_idx):
        label[i] = f"Giọng {rank[int(lab[j])] + 1}"
    # điền đoạn không đo được = nhãn gần nhất trước đó (hoặc Giọng 1)
    last = f"Giọng 1"
    for i, s in enumerate(segments):
        if i in label:
            last = label[i]
        s.speaker = last
    n = len({s.speaker for s in segments})
    p(f"Phân vai âm học: {n} nhóm giọng.")
    return segments


def name_clusters_llm(segments: list[Segment], *, provider: str, api_key: str | None,
                      model: str | None = None, progress=None) -> list[Segment]:
    """HYBRID: sau khi gom nhóm âm học, nhờ LLM đặt tên gợi cảm cho từng nhóm
    dựa trên vài câu mẫu (Nam/Nữ + vai trò). Lỗi thì giữ nguyên nhãn cũ."""
    p = progress or (lambda *_: None)
    groups: dict[str, list[str]] = {}
    for s in segments:
        if s.speaker:
            groups.setdefault(s.speaker, [])
            if len(groups[s.speaker]) < 5:
                groups[s.speaker].append((s.out_text or s.text).strip())
    if not groups:
        return segments
    lines = "\n".join(f"[{g}] " + " | ".join(v) for g, v in groups.items())
    prompt = (
        "Mỗi nhóm dưới đây là lời của MỘT nhân vật (đã gom theo giọng). Đặt cho "
        "mỗi nhóm một NHÃN ngắn gợi cảm (ví dụ: Nam chính, Bà lão, Cô gái). "
        "CHỈ trả JSON [{\"group\":\"<nhãn cũ>\",\"name\":\"<nhãn mới>\"}].\n\n" + lines
    )
    try:
        out = _llm._chat(prompt, provider=provider, api_key=api_key, model=model)
    except Exception as e:  # noqa: BLE001
        p(f"⚠ Đặt tên nhóm lỗi: {e}")
        return segments
    rename = {}
    for it in _extract_json_array(out):
        if not isinstance(it, dict):
            continue  # phần tử không phải object {group,name} → bỏ qua
        g, nm = str(it.get("group", "")).strip(), str(it.get("name", "")).strip()
        if g and nm:
            rename[g] = nm
    if rename:
        for s in segments:
            s.speaker = rename.get(s.speaker, s.speaker)
    return segments
