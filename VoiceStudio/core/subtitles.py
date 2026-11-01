"""Đọc/ghi phụ đề SRT & VTT và mô hình Segment dùng chung toàn app."""
from __future__ import annotations

import re
from dataclasses import dataclass, field


@dataclass
class Segment:
    start: float           # giây
    end: float             # giây
    text: str
    translated: str = ""   # bản dịch (nếu có)
    speaker: str = ""      # nhãn người nói (phân vai — gán giọng theo nhân vật)

    @property
    def duration(self) -> float:
        return max(0.0, self.end - self.start)

    @property
    def out_text(self) -> str:
        """Văn bản dùng để đọc: ưu tiên bản dịch nếu có."""
        return self.translated.strip() or self.text.strip()


def _parse_ts(ts: str) -> float | None:
    # Lấy token mốc thời gian đầu tiên, BỎ cue-settings VTT phía sau
    # (vd "00:00:03.456 align:start position:0%"). Chịu cả dạng mm:ss (VTT bỏ giờ).
    # Trả None nếu mốc không parse được (block đó sẽ bị bỏ, KHÔNG âm thầm về 0s).
    tok = (ts or "").strip().split()
    if not tok:
        return None
    parts = tok[0].replace(",", ".").split(":")
    try:
        if len(parts) == 3:
            h, m, s = parts
        elif len(parts) == 2:
            h, m, s = "0", parts[0], parts[1]
        else:
            return None
        return int(h) * 3600 + int(m) * 60 + float(s)
    except (ValueError, TypeError):
        return None


def _fmt_ts(sec: float, comma: bool = True) -> str:
    # Làm tròn TỔNG mili-giây TRƯỚC rồi mới tách h/m/s — tránh 59.9996s bị
    # format thành "60.000" sinh mốc SRT không hợp lệ "00:00:60,000".
    ms = max(0, round(sec * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1_000)
    sep = "," if comma else "."
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}"


def parse_srt(text: str) -> list[Segment]:
    segs: list[Segment] = []
    blocks = re.split(r"\n\s*\n", text.strip())
    for block in blocks:
        lines = [ln for ln in block.splitlines() if ln.strip()]
        # tìm dòng chứa mốc thời gian (bỏ qua số thứ tự SRT hoặc cue-id VTT phía trên)
        tsi = next((k for k, ln in enumerate(lines) if "-->" in ln), -1)
        if tsi < 0:
            continue
        ab = lines[tsi].split("-->")
        if len(ab) < 2:
            continue
        start, end = _parse_ts(ab[0]), _parse_ts(ab[1])
        if start is None or end is None:
            continue  # mốc thời gian hỏng -> bỏ block (không nhận 0s sai lệch)
        content = " ".join(lines[tsi + 1:]).strip()
        if content:
            segs.append(Segment(start, end, content))
    return segs


def parse_vtt(text: str) -> list[Segment]:
    text = re.sub(r"^WEBVTT.*?\n", "", text, flags=re.S)
    return parse_srt(text)


def load_subtitles(path: str) -> list[Segment]:
    raw = open(path, "r", encoding="utf-8-sig", errors="replace").read()
    if path.lower().endswith(".vtt"):
        return parse_vtt(raw)
    return parse_srt(raw)


def _ass_ts(sec: float) -> str:
    """Mốc ASS h:mm:ss.cc (centi-giây). Làm tròn tổng trước, tránh tràn 60."""
    cs = max(0, round(sec * 100))
    h, cs = divmod(cs, 360_000)
    m, cs = divmod(cs, 6_000)
    s, cs = divmod(cs, 100)
    return f"{h:d}:{m:02d}:{s:02d}.{cs:02d}"


def build_word_ass(
    words: list[tuple[float, float, str]],
    out_path: str,
    *,
    play_w: int = 1080,
    play_h: int = 1920,
    font: str = "Impact",
    font_size: int = 92,
    uppercase: bool = True,
    pos_frac: float = 0.62,     # tâm chữ theo chiều dọc (0 = đỉnh, 1 = đáy)
) -> str:
    """Sinh file ASS hiện TỪNG TỪ một (kiểu video short viral): chữ to giữa
    khung, viền đen dày, pop nhẹ khi xuất hiện. words = [(start, end, word)]."""
    x, y = play_w // 2, int(play_h * pos_frac)
    head = (
        "[Script Info]\nScriptType: v4.00+\n"
        f"PlayResX: {play_w}\nPlayResY: {play_h}\nWrapStyle: 2\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
        "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
        "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
        "Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Word,{font},{font_size},&H00FFFFFF,&H00FFFFFF,"
        "&H00000000,&H96000000,-1,0,0,0,100,100,1,0,1,7,2,5,30,30,30,1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, "
        "MarginV, Effect, Text\n"
    )
    lines = [head]
    for i, (s, e, w) in enumerate(words):
        # kéo hiển thị tới khi từ kế xuất hiện (không nháy trống giữa 2 từ)
        e2 = words[i + 1][0] if i + 1 < len(words) else e
        e2 = max(e2, s + 0.06)
        txt = w.upper() if uppercase else w
        txt = txt.replace("{", "").replace("}", "").replace("\n", " ")
        fx = (f"{{\\pos({x},{y})\\an5\\fscx82\\fscy82"
              f"\\t(0,70,\\fscx100\\fscy100)}}")
        lines.append(f"Dialogue: 0,{_ass_ts(s)},{_ass_ts(e2)},Word,,0,0,0,,"
                     f"{fx}{txt}\n")
    open(out_path, "w", encoding="utf-8").write("".join(lines))
    return out_path


def write_srt(segments: list[Segment], path: str, use_translated: bool = False) -> str:
    lines = []
    for i, s in enumerate(segments, 1):
        txt = (s.translated or s.text) if use_translated else s.text
        lines.append(str(i))
        lines.append(f"{_fmt_ts(s.start)} --> {_fmt_ts(s.end)}")
        lines.append(txt.strip())
        lines.append("")
    open(path, "w", encoding="utf-8").write("\n".join(lines))
    return path
