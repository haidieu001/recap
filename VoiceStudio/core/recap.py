"""RECAP phim/video có sẵn — biến video dài thành bản tóm tắt/review ngắn.

QUY TRÌNH 2 TẦNG (kiểu snowball của Revo — chất lượng cao hơn hẳn 1-lượt):
  TẦNG A — BẢN ĐỒ CỐT TRUYỆN: chia transcript thành khúc, mỗi khúc LLM rút
    NHÂN VẬT + các MỐC SỰ KIỆN (kèm giây + TRỌNG SỐ quan trọng 1-5), tích luỹ
    dần (progressive) để hiểu toàn bộ phim & giữ tên nhân vật nhất quán.
  TẦNG B — VIẾT RECAP THEO ARC: từ bản đồ, LLM CHỌN các mốc tạo mạch review có
    CAO TRÀO (hook → bối cảnh → mâu thuẫn → cao trào → đọng lại), viết lời kể
    hấp dẫn, đúng tên nhân vật, không bịa; có validator + gọi lại nếu lỗi.
Mỗi beat = (mốc thời gian nguồn, lời kể) → bước dựng cắt cảnh đó + khớp hình.
"""
from __future__ import annotations

import json
import re

from .subtitles import Segment
from . import llm as _llm

# Khối chống lặp khuôn (bệnh AI viết tiếng Việt) — dùng chung với AI Studio.
_ANTI = (
    "Nhịp câu ĐA DẠNG: CẤM mở nhiều câu liền cùng khuôn (\"Với …,\", "
    "\"Không chỉ … mà còn\", \"Có thể nói rằng\", \"Chính vì vậy\"); 2 câu liền kề "
    "phải khác kiểu mở. Khẩu ngữ cuốn, không sáo rỗng, không lộ giọng AI."
)


def _chunk_segments(segments: list[Segment], char_budget: int = 4500
                    ) -> list[list[Segment]]:
    """Gom các câu thành khúc, mỗi khúc ~char_budget ký tự lời thoại."""
    chunks: list[list[Segment]] = []
    cur: list[Segment] = []
    size = 0
    for s in segments:
        cur.append(s)
        size += len(s.text) + 1
        if size >= char_budget:
            chunks.append(cur)
            cur, size = [], 0
    if cur:
        chunks.append(cur)
    return chunks or [[]]


def _extract_json(raw: str):
    """Bóc JSON (array HOẶC object) từ output LLM (bỏ ```json, chữ thừa)."""
    txt = (raw or "").strip()
    txt = re.sub(r"^```(?:json)?", "", txt).strip()
    txt = re.sub(r"```$", "", txt).strip()
    # Thử loại ngoặc XUẤT HIỆN TRƯỚC trong text trước: object bọc ngoài thì
    # object trước (tránh trả nhầm MẢNG CON bên trong — vd {"beats":[...]}
    # thiếu key kia sẽ bị bóc thành list), mảng bọc ngoài thì mảng trước
    # (tránh trả nhầm OBJECT CON — vd [{"i":0,...}] bị bóc thành dict).
    pairs = [("[", "]"), ("{", "}")]
    a_arr, a_obj = txt.find("["), txt.find("{")
    if a_obj != -1 and (a_arr == -1 or a_obj < a_arr):
        pairs.reverse()
    for op, cl in pairs:
        a, b = txt.find(op), txt.rfind(cl)
        if a != -1 and b != -1 and b > a:
            try:
                return json.loads(txt[a:b + 1])
            except Exception:
                continue
    return None


def _extract_json_array(raw: str) -> list:
    """Tương thích ngược (casting.py dùng): chỉ trả mảng JSON, khác thì []."""
    data = _extract_json(raw)
    return data if isinstance(data, list) else []


# ── TẦNG A: bản đồ cốt truyện ──

def _map_prompt(lines: str, language: str, known: str,
                t_lo: float, t_hi: float) -> str:
    ctx = (f"ĐÃ BIẾT (từ các phần trước, dùng để giữ NHẤT QUÁN tên & mạch):\n{known}\n\n"
           if known else "")
    return (
        "Bạn là biên tập viên phân tích phim. Dưới đây là một PHẦN transcript "
        "(mỗi dòng có [giây] + lời thoại):\n\n"
        f"{ctx}{lines}\n\n"
        "NHIỆM VỤ: rút gọn phần này thành DỮ KIỆN cho bản đồ cốt truyện. Trả JSON:\n"
        '{"characters": ["Tên — mô tả/vai trò rất ngắn"], '
        '"beats": [{"start": <giây>, "event": "<sự kiện diễn ra, NGẮN, khách quan>", '
        '"weight": <1-5, 5 = bước ngoặt/cao trào then chốt>}]}\n'
        f"- CHỈ dùng sự kiện CÓ trong transcript, KHÔNG suy diễn/bịa.\n"
        f"- start phải nằm trong {t_lo:.0f}–{t_hi:.0f} giây.\n"
        "- Gộp các câu vụn thành 1 event; bỏ chi tiết lặt vặt. Chỉ trả JSON."
    )


def _build_story_map(segments, *, language, provider, api_key, model, p):
    chunks = _chunk_segments(segments)
    p(f"Tầng A — đọc hiểu cốt truyện: {len(chunks)} khúc…")
    story: list[dict] = []
    chars: list[str] = []
    for ci, chunk in enumerate(chunks):
        if not chunk:
            continue
        lines = "\n".join(f"[{s.start:.0f}s] {s.text}" for s in chunk)
        t_lo, t_hi = chunk[0].start, chunk[-1].end
        known = ("Nhân vật: " + "; ".join(chars[:12])) if chars else ""
        # 1 khúc lỗi (mạng/API) KHÔNG được giết cả job dài: retry 1 lần,
        # vẫn lỗi thì bỏ khúc đó và đi tiếp (như casting.py).
        out = None
        for att in range(2):
            try:
                out = _llm._chat(_map_prompt(lines, language, known, t_lo, t_hi),
                                 provider=provider, api_key=api_key, model=model)
                break
            except Exception as e:  # noqa: BLE001
                p(f"⚠ Khúc {ci + 1} lỗi LLM (lần {att + 1}/2): {e}")
        if out is None:
            continue
        data = _extract_json(out)
        if not isinstance(data, dict):
            data = {}  # LLM trả sai dạng -> bỏ khúc này, không crash
        for c in (data.get("characters") or []):
            c = str(c).strip()
            head = c.split("—")[0].split("-")[0].strip().lower()
            if c and not any(head and head in x.lower() for x in chars):
                chars.append(c)
        for b in (data.get("beats") or []):
            try:
                st = float(b.get("start"))
                ev = str(b.get("event", "")).strip()
                w = int(b.get("weight", 2))
            except Exception:
                continue
            if ev and t_lo - 1 <= st <= t_hi + 1:
                story.append({"start": max(0.0, st), "event": ev,
                              "weight": max(1, min(5, w))})
        p(f"  khúc {ci + 1}/{len(chunks)}: {len(story)} mốc, {len(chars)} nhân vật.")
    story.sort(key=lambda x: x["start"])
    return story, chars


# ── TẦNG B: viết recap theo arc ──

def _write_prompt(story, chars, *, language, style, target_minutes, n_beats):
    map_lines = "\n".join(f"[{b['start']:.0f}s] (w{b['weight']}) {b['event']}"
                          for b in story)
    char_txt = "; ".join(chars[:15]) or "(không rõ)"
    return (
        "Bạn là người viết RECAP/REVIEW phim triệu view. Đây là BẢN ĐỒ CỐT TRUYỆN "
        "(nhân vật + các mốc sự kiện, wN = độ quan trọng 1-5, kèm giây):\n\n"
        f"NHÂN VẬT: {char_txt}\n\nCÁC MỐC:\n{map_lines}\n\n"
        f"NHIỆM VỤ: viết KỊCH BẢN RECAP bằng {language}, dài ~{target_minutes:g} phút "
        f"(chọn ~{n_beats} mốc), phong cách: {style}.\n"
        "LUẬT:\n"
        "1) MỞ ĐẦU bằng 1 câu HOOK cực cuốn (giật gân/đảo kỳ vọng), KHÔNG spoil kết.\n"
        "2) Dựng MẠCH có CAO TRÀO: bối cảnh → đẩy mâu thuẫn → CAO TRÀO (mốc w cao) "
        "→ câu kết đọng lại. Ưu tiên mốc weight cao, BỎ mốc lặt vặt.\n"
        "3) Mỗi mốc: 1-3 câu KỂ LẠI diễn biến (không đọc lại thoại), NỐI MẠCH "
        "nhân-quả với mốc trước, dùng ĐÚNG tên nhân vật ở bản đồ.\n"
        "4) CHỈ kể sự kiện CÓ trong bản đồ — KHÔNG bịa tình tiết/tên/kết cục.\n"
        f"5) Viết HOÀN TOÀN bằng {language}. TUYỆT ĐỐI KHÔNG để lẫn chữ Hán / "
        "tiếng gốc — dịch/kể lại hết, kể cả tên riêng, thuật ngữ.\n"
        f"6) {_ANTI}\n"
        "TỰ KIỂM trước khi xuất: câu 1 đã là hook chưa? có nhắm đúng cao trào chưa? "
        "còn bịa gì ngoài bản đồ không? có lặp khuôn mở câu không? Sửa rồi mới xuất.\n\n"
        'TRẢ VỀ DUY NHẤT JSON: [{"start": <giây LẤY TỪ bản đồ>, "say": "<lời recap>"}]. '
        "Không giải thích, không markdown."
    )


def _valid_starts(story) -> list[float]:
    return [b["start"] for b in story]


def _snap(start: float, valid: list[float]) -> float:
    """Ép start về mốc gần nhất có trong bản đồ (LLM đôi khi lệch vài giây)."""
    if not valid:
        return start
    return min(valid, key=lambda v: abs(v - start))


def make_recap_beats(
    segments: list[Segment],
    *,
    target_minutes: float = 8.0,
    style: str = "kể chuyện lôi cuốn, giọng review phim, có cao trào",
    language: str = "Tiếng Việt",
    provider: str = "deepseek",
    api_key: str | None = None,
    model: str | None = None,
    progress=None,
) -> list[Segment]:
    """2 tầng: bản đồ cốt truyện → viết recap theo arc (+validator/gọi lại)."""
    p = progress or (lambda *_: None)
    if not segments:
        raise ValueError("Không có lời thoại nào để recap (video không có tiếng?).")

    story, chars = _build_story_map(segments, language=language, provider=provider,
                                    api_key=api_key, model=model, p=p)
    if not story:
        raise RuntimeError("Không dựng được bản đồ cốt truyện (LLM/transcript lỗi?).")

    n_beats = max(6, round(target_minutes * 4))
    valid = _valid_starts(story)
    target_cjk = _llm._has_cjk(language)   # đích là tiếng Trung/Nhật? thì cho phép chữ Hán
    p(f"Tầng B — viết recap theo arc (~{n_beats} cảnh, có cao trào)…")

    beats: list[tuple[float, str]] = []
    feedback = ""
    base = _write_prompt(story, chars, language=language, style=style,
                         target_minutes=target_minutes, n_beats=n_beats)
    for attempt in range(2):
        prompt = base + (f"\n\nLẦN TRƯỚC LỖI, SỬA rồi viết lại:\n{feedback}"
                         if feedback else "")
        out = _llm._chat(prompt, provider=provider, api_key=api_key, model=model)
        cand = []
        for item in (_extract_json(out) or []):
            try:
                st = _snap(float(item.get("start")), valid)
                say = str(item.get("say", "")).strip()
            except Exception:
                continue
            if say:
                cand.append((st, say))
        # validator nhẹ: đủ số cảnh + tổng lời không quá ngắn
        total_words = sum(len(s.split()) for _, s in cand)
        problems = []
        if len(cand) < max(4, n_beats * 0.6):
            problems.append(f"mới {len(cand)} cảnh, cần ~{n_beats} — thêm cho đủ.")
        if total_words < target_minutes * 90:      # ~90 âm tiết/phút tối thiểu
            problems.append("lời recap quá ngắn — kể chi tiết hơn theo bản đồ.")
        # nguồn phi-Việt (vd tiếng Trung): LLM đôi khi trả lời kể CÒN CHỮ HÁN
        # -> Kokoro đọc chữ Hán thành âm rác "réo". Bắt & gọi lại.
        if not target_cjk and any(_llm._has_cjk(s) for _, s in cand):
            problems.append(f"lời kể còn lẫn chữ Hán/tiếng gốc — viết LẠI HOÀN TOÀN "
                            f"bằng {language}, không để sót chữ Hán nào.")
        if cand:
            beats = cand
        if not problems:
            break
        feedback = " ".join(problems)

    if not beats:
        raise RuntimeError("LLM không viết được recap. Thử đổi nhà cung cấp LLM.")

    beats.sort(key=lambda b: b[0])
    # _snap có thể ép 2 beat về CÙNG một mốc -> dedup (giữ beat đầu) để không
    # sinh segment chồng lấn (end beat trước vượt qua start beat sau).
    dedup: list[tuple[float, str]] = []
    for st, say in beats:
        if dedup and abs(st - dedup[-1][0]) < 1e-6:
            continue
        dedup.append((st, say))
    beats = dedup
    out_segs: list[Segment] = []
    for i, (st, say) in enumerate(beats):
        end = beats[i + 1][0] if i + 1 < len(beats) else st + 8.0
        out_segs.append(Segment(start=st, end=max(st + 1.0, end), text=say))
    p(f"✅ Recap: {len(out_segs)} cảnh theo arc, {len(chars)} nhân vật nhất quán.")
    return out_segs
