"""Pipeline 'AI Studio' — tạo video faceless từ số 0, kiểu Revo.

Luồng: chọn engine (bộ não) -> sinh ý tưởng -> sinh kịch bản+cảnh (LLM) ->
mỗi cảnh: sinh ảnh + đọc TTS + Ken Burns -> nối -> (nhạc nền) -> xuất.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

import yaml

from . import ffmpeg_utils as ff
from . import images, tts
from .llm import _chat

ENGINES_DIR = Path(__file__).resolve().parent.parent / "engines"


# ---------- Nạp engine (bộ não) ----------

@dataclass
class Engine:
    id: str
    name: str
    meta: dict
    system_prompt: str

    @property
    def style_anchor(self) -> str:
        return self.meta.get("style_anchor", "").strip()

    @property
    def style_lock(self) -> str:
        return self.meta.get("style_lock", "").strip()

    @property
    def recurring_character(self) -> str:
        return self.meta.get("recurring_character", "").strip()

    @property
    def aspect(self) -> str:
        return str(self.meta.get("aspect_ratio", "16:9"))

    @property
    def engine_kind(self) -> str:
        return str(self.meta.get("engine_kind", ""))

    @property
    def avoid_phrases(self) -> list[str]:
        """Cụm/khuôn câu cần TRÁNH riêng cho kênh (khai báo ở frontmatter 'avoid')."""
        v = self.meta.get("avoid") or self.meta.get("avoid_phrases") or []
        return [str(x).strip() for x in v if str(x).strip()]

    @property
    def stock_keywords(self) -> list[str]:
        """Kho cụm tìm kiếm stock (cấp engine + mọi ngách con) — dùng để SNAP
        visual của storyboard về các cụm chắc chắn tìm được trên Pexels."""
        kws = list(self.meta.get("stock_keywords") or [])
        for n in (self.meta.get("niches") or []):
            kws += list(n.get("stock_keywords") or [])
        return kws

    def size(self) -> tuple[int, int]:
        return (720, 1280) if self.aspect.strip().startswith("9:16") else (1280, 720)


def list_engines() -> list[dict]:
    out = []
    for p in sorted(ENGINES_DIR.glob("*.md")):
        if p.stem.startswith("_") or p.stem.upper() == "README":
            continue
        try:
            e = load_engine(p.stem)
            out.append({"id": e.id, "name": e.name,
                        "niche": e.meta.get("niche", ""),
                        "aspect": e.aspect,
                        "visual": e.meta.get("visual_style", "")})
        except Exception:
            continue
    return out


def load_engine(engine_id: str) -> Engine:
    path = ENGINES_DIR / f"{engine_id}.md"
    if not path.exists():
        # cho phép truyền id trong FRONTMATTER thay vì tên file
        # (list_engines trả id frontmatter, vd 'stock-health-fitness'
        #  trong khi file là '17-stock-health-fitness.md')
        for p in sorted(ENGINES_DIR.glob("*.md")):
            try:
                m, _ = _split_frontmatter(p.read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                continue
            if m.get("id") == engine_id or p.stem == engine_id:
                path = p
                break
        else:
            raise FileNotFoundError(f"Không tìm thấy engine: {engine_id}")
    raw = path.read_text(encoding="utf-8")
    meta, body = _split_frontmatter(raw)
    return Engine(id=meta.get("id", path.stem), name=meta.get("name", path.stem),
                  meta=meta, system_prompt=body.strip())


def _split_frontmatter(raw: str) -> tuple[dict, str]:
    if raw.startswith("---"):
        parts = raw.split("---", 2)
        if len(parts) >= 3:
            try:
                meta = yaml.safe_load(parts[1]) or {}
            except Exception:
                meta = {}
            return meta, parts[2]
    return {}, raw


# ---------- LLM: ý tưởng / kịch bản / SEO ----------

def _json_from(text: str):
    """Trích JSON array/object từ output LLM (có thể lẫn markdown)."""
    m = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    if m:
        text = m.group(1)
    m = re.search(r"(\[.*\]|\{.*\})", text, re.S)
    if m:
        text = m.group(1)
    return json.loads(text)


def _coerce_list(data):
    """Chuẩn hoá kết quả JSON về list. Nếu LLM bọc mảng trong object
    ({"scenes":[...]} / {"ideas":[...]}), lấy mảng đầu tiên bên trong."""
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for v in data.values():
            if isinstance(v, list):
                return v
    return []


def generate_ideas(engine: Engine, *, niche: str = "", count: int = 5,
                   language: str = "Tiếng Việt", provider: str = "gemini",
                   api_key: str | None = None,
                   description: str = "", direction: str = "",
                   series_type: str = "anthology",
                   avoid: list[str] | None = None) -> list[str]:
    """Sinh ý tưởng theo 'bộ não' kênh + cấu hình kênh (mô tả/định hướng/kiểu
    chuỗi tập). anthology = mỗi tập một chủ đề KHÁC HẲN (chống trùng)."""
    ctx = []
    if description:
        ctx.append(f"MÔ TẢ KÊNH: {description}")
    if direction:
        ctx.append(f"ĐỊNH HƯỚNG (ưu tiên): {direction}")
    if series_type == "anthology":
        ctx.append("KIỂU CHUỖI TẬP = TUYỂN TẬP: mỗi ý tưởng phải là một CHỦ ĐỀ / "
                   "VỤ VIỆC / CÂU CHUYỆN KHÁC HẲN nhau, KHÔNG cùng một vụ; chỉ giữ "
                   "chung phong cách & giọng kênh.")
    else:
        ctx.append("KIỂU CHUỖI TẬP = NỐI TIẾP: các ý tưởng là các phần/tập nối tiếp "
                   "cùng một mạch chủ đề, có tính liên tục.")
    if avoid:
        ctx.append("TRÁNH TRÙNG (đã dùng, ĐỪNG lặp lại): " + " | ".join(avoid[:40]))
    ctx_txt = ("\n" + "\n".join(ctx)) if ctx else ""
    prompt = (
        f"{engine.system_prompt}\n\n---\n"
        f"NHIỆM VỤ: Dựa trên phong cách kênh trên, đề xuất {count} ý tưởng chủ đề "
        f"video viral{(' cho ngách: ' + niche) if niche else ''}.{ctx_txt}\n"
        f"Ngôn ngữ: {language}. Chỉ trả về JSON array các chuỗi tiêu đề, "
        f"không giải thích. Ví dụ: [\"Tiêu đề 1\", \"Tiêu đề 2\"]"
    )
    out = _chat(prompt, provider=provider, api_key=api_key, model=None)
    try:
        cleaned = []
        for x in _coerce_list(_json_from(out)):
            if isinstance(x, dict):  # model đôi khi trả [{"title":...}]
                x = next((v for v in x.values() if isinstance(v, str)), "")
            s = str(x).strip()
            if s:
                cleaned.append(s)
        if cleaned:
            return cleaned[:count]
    except Exception:  # noqa: BLE001
        pass
    # fallback: tách theo dòng
    return [re.sub(r"^\s*[\d.\-*]+\s*", "", ln).strip()
            for ln in out.splitlines() if ln.strip()][:count]


@dataclass
class Scene:
    narration: str
    visual: str            # mô tả hình (chưa gắn style)
    is_video: bool = False

    def image_prompt(self, engine: Engine, anchor: str = "") -> str:
        # anchor (nhân vật + phong cách cố định) đứng TRƯỚC để khoá nhất quán cả video
        parts = [anchor, engine.style_anchor, self.visual]
        if engine.recurring_character:
            parts.append(engine.recurring_character)
        parts.append(engine.style_lock)
        return ", ".join(p.strip().rstrip(",") for p in parts if p.strip())


# ---------- STAGE 2: viết kịch bản đầy đủ (theo Script DNA của engine) ----------

def generate_script(engine: Engine, idea: str, *, minutes: float = 4.0,
                    language: str = "Tiếng Việt", provider: str = "gemini",
                    api_key: str | None = None,
                    description: str = "", direction: str = "",
                    hook: str = "", fmt: str = "youtube_long") -> str:
    """Viết narration LIỀN MẠCH theo STAGE 2 (Script DNA) của engine + cấu hình
    kênh. fmt='tiktok_short' chuyển sang luật SHORT-FORM dọc 9:16 (hook 1 giây,
    CTA + loop, bẻ nhịp giữa video) — khác hẳn essay dài YouTube."""
    short = fmt == "tiktok_short"
    chan = []
    if description:
        chan.append(f"- BỐI CẢNH KÊNH: {description}")
    if direction:
        chan.append(f"- ƯU TIÊN ĐỊNH HƯỚNG: {direction}")
    if hook:
        if short:
            # short: hook thương hiệu KHÔNG được chiếm vùng mở đầu (giết retention)
            chan.append(f"- Câu chốt thương hiệu \"{hook}\" chỉ được lồng NGẮN GỌN "
                        f"ở GẦN CUỐI (trước CTA), KHÔNG đặt ở phần mở đầu.")
        else:
            chan.append(f"- LỒNG câu chốt thương hiệu (hook) một cách TỰ NHIÊN "
                        f"ngay sau đoạn mở đầu: \"{hook}\"")
    chan_txt = ("\nCẤU HÌNH KÊNH:\n" + "\n".join(chan) + "\n") if chan else ""

    if short:
        seconds = max(20, int(minutes * 60))
        syl = int(seconds * 4.2)             # TTS tiếng Việt đọc ~4-4.5 âm tiết/giây
        beats = max(8, round(seconds / 3.6))  # ~1 câu mỗi 3.6 giây (đủ chỗ giải thích)
        prob = max(2, round(beats * 0.35))    # số câu cho phần Vấn đề & Hậu quả
        sol = max(2, round(beats * 0.30))     # số câu cho phần Giải pháp
        task = (
            f"NHIỆM VỤ (STAGE 2 — KỊCH BẢN VIDEO NGẮN DỌC 9:16):\n"
            f"Chủ đề đã chọn: \"{idea}\".\n"
            f"{chan_txt}"
            f"Viết narration cho VIDEO NGẮN DỌC (TikTok/Reels/Shorts) dài "
            f"~{seconds} giây: {beats}-{beats + 3} câu, TỔNG {int(syl * 0.85)}-"
            f"{syl} âm tiết — KHÔNG ĐƯỢC DƯỚI {int(syl * 0.85)} âm tiết. "
            f"Giữ đúng chất kênh ở trên (kiến thức, khoa học/sự thật).\n\n"
            f"CẤU TRÚC BẮT BUỘC — 5 phần theo ĐÚNG thứ tự, các câu NỐI NHAU thành "
            f"MỘT MẠCH nhân–quả liền (KHÔNG phải danh sách sự kiện rời rạc):\n"
            f"  ① HOOK (1 câu, trong 1 giây): mệnh lệnh hoặc đảo kỳ vọng "
            f"(\"Đừng…\", \"Ngừng…\", sự thật gây sốc). CẤM mở bằng dẫn nhập/"
            f"định nghĩa/câu chào.\n"
            f"  ② VẤN ĐỀ & HẬU QUẢ (~{prob} câu): nêu điều đang xảy ra rồi ĐẨY "
            f"CAO cái giá phải trả — mỗi câu nặng hơn câu trước, câu sau là HỆ "
            f"QUẢ TRỰC TIẾP của câu trước (nối bằng \"vì thế\", \"kết quả là\", "
            f"\"tệ hơn nữa\"…). Chỉ cơ chế/dữ kiện CÓ THẬT.\n"
            f"  ③ BƯỚC NGOẶT (1 câu bẻ nhịp: \"Khoan đã…\", \"Nhưng điều này mới "
            f"bất ngờ…\") + 1 insight ngược đời làm người xem à lên.\n"
            f"  ④ GIẢI PHÁP (~{sol} câu): CỤ THỂ, làm được NGAY, có con số/bước "
            f"rõ (bao lâu, bao nhiêu, khi nào) — cấm khuyên chung chung; nối tiếp "
            f"trực tiếp từ bước ngoặt (\"thay vào đó\", \"chỉ cần\"…).\n"
            f"  ⑤ CHỐT (2 câu): 1 CTA hành động NGAY BÂY GIỜ, rồi câu CUỐI lặp "
            f"lại ĐÚNG câu HOOK để video loop mượt.\n\n"
            f"QUY TẮC VIẾT:\n"
            f"- Mỗi câu 1 ý, ngắn, KHẨU NGỮ như đang nói; mỗi câu một dòng (làm "
            f"caption). Nhưng CẢ BÀI phải đọc thấy MỘT luồng suy nghĩ liền mạch, "
            f"không đứt đoạn — người sau không hiểu được nếu thiếu câu trước.\n"
            f"- TRẢ GIÁ TRỊ NGAY, TUYỆT ĐỐI KHÔNG hứa \"cuối video bạn sẽ biết\".\n"
            f"- Chỉ dữ kiện CÓ THẬT, không bịa số/nguồn. ẨN DỤ chỉ dùng khi CƠ CHẾ "
            f"phía sau CÓ THẬT và ĐÚNG (vd \"máu đặc lại\" là SAI → viết \"máu "
            f"chảy chậm, dồn ứ\"); ẩn dụ kêu mà vô nghĩa = CẤM.\n"
            f"- Nếu là chủ đề sức khỏe: 1 chạm rất ngắn \"mẹo chung thôi, không "
            f"thay lời bác sĩ\" (không thành đoạn riêng).\n"
            f"- NGÔN NGỮ: {language}. CHỈ xuất lời đọc thuần: không tiêu đề, "
            f"markdown, chú thích hình, mốc thời gian, chữ trong ngoặc chỉ dẫn.\n"
            f"\nTỰ KIỂM TRƯỚC KHI XUẤT (BẮT BUỘC):\n"
            f"- Đọc lại cả bài: đủ 5 phần chưa? Các câu có NỐI MẠCH nhân–quả "
            f"không, hay đang liệt kê rời? Chỗ nào rời thì thêm từ nối / viết lại.\n"
            f"- Câu 1 có phải hook mệnh lệnh/đảo kỳ vọng? Câu cuối có lặp hook để "
            f"loop? Tổng có đủ {int(syl * 0.85)}-{syl} âm tiết?\n"
            f"- Đọc thầm thành tiếng: chỗ nào vấp/cụt thì viết lại — nghe như MỘT "
            f"người đang kể, không phải máy đọc danh sách.\n"
            f"- Sửa xong mới xuất. KHÔNG in phần tự kiểm.\n"
        )
    else:
        words = int(minutes * 150)   # ~150 từ/phút thuyết minh
        task = (
            f"NHIỆM VỤ (STAGE 2 — VIẾT KỊCH BẢN):\n"
            f"Chủ đề đã chọn: \"{idea}\".\n"
            f"{chan_txt}"
            f"Viết TOÀN BỘ kịch bản thuyết minh (narration) theo ĐÚNG các quy tắc "
            f"STAGE 2 / Script DNA của kênh ở trên: hook 3-4 câu đầu cực mạnh, đúng "
            f"giọng & ngôi kể (POV) của kênh, nhịp câu như nhạc (câu ngắn xen câu dài "
            f"mang sức nặng), chèn câu hỏi tu từ, chỉ dùng dữ kiện CÓ THẬT (không bịa "
            f"tên/số/nguồn), giải nghĩa thuật ngữ ngay, và KẾT bằng câu vọng lại ý mở "
            f"đầu.\n"
            f"Ẩn dụ/hình ảnh hoá chỉ được dùng khi cơ chế phía sau CÓ THẬT và "
            f"ĐÚNG; ẩn dụ nghe kêu mà sai bản chất = CẤM.\n"
            f"- NGÔN NGỮ: {language}.\n"
            f"- ĐỘ DÀI: khoảng {words} từ (~{minutes:g} phút đọc).\n"
            f"- CHỈ XUẤT lời đọc thuần: KHÔNG tiêu đề, KHÔNG markdown/dấu sao, KHÔNG "
            f"gạch đầu dòng, KHÔNG chú thích hình ảnh, KHÔNG mốc thời gian, KHÔNG chữ "
            f"trong ngoặc chỉ dẫn. Vào thẳng nội dung.\n"
            f"\nTỰ KIỂM TRƯỚC KHI XUẤT (BẮT BUỘC — các bản trước đều lơi tay ở "
            f"nửa sau): đọc lại NỬA SAU bài, nếu có 3 câu liền cùng khuôn mở đầu "
            f"thì viết lại ít nhất 2 câu (2 câu liền kề không cùng kiểu mở). "
            f"Kiểm: hook 3-4 câu đầu đủ mạnh? câu kết có vọng lại ý mở đầu? "
            f"~{words} từ? Sửa xong mới xuất, KHÔNG in phần tự kiểm.\n"
        )
    # KHUNG CỨNG kiểm được bằng code (kiểu Revo): mục tiêu độ dài + số câu.
    if short:
        lo, hi, beats_min = int(syl * 0.80), int(syl * 1.20), max(4, beats - 1)
    else:
        lo, hi, beats_min = int(words * 0.6), int(words * 1.5), 0

    # chống lặp khuôn (bệnh AI viết tiếng Việt) + dòng kết chống cụt
    task += _anti_pattern_block(engine)
    task += (f"- KẾT THÚC bằng ĐÚNG 1 dòng cuối cùng: {_SENTINEL} "
             f"(để app biết bài KHÔNG bị cắt ngang; đây là dòng cuối duy nhất).\n")
    base = (f"{engine.system_prompt}\n\n"
            f"═══════════════════════════════════════\n{task}")

    feedback = ""
    best, best_nviol = "", None
    for _ in range(3):        # 1 lần đầu + tối đa 2 lần sửa theo lỗi
        prompt = base + (
            f"\n\nLẦN VIẾT TRƯỚC BỊ LỖI — SỬA HẾT rồi viết lại TOÀN BỘ:\n{feedback}\n"
            if feedback else "")
        raw = _chat(prompt, provider=provider, api_key=api_key, model=None)
        result, viol = _validate_script(raw, lo=lo, hi=hi, beats_min=beats_min,
                                        short=short)
        if not viol:
            return result
        # theo dõi bản ÍT LỖI NHẤT giữa các lượt (lượt sau có thể TỆ hơn lượt trước)
        if best_nviol is None or len(viol) < best_nviol:
            best, best_nviol = result, len(viol)
        feedback = "\n".join("- " + v for v in viol)
    return best       # hết lượt: trả bản tốt nhất hiện có


_SENTINEL = "===HẾT==="


def _anti_pattern_block(engine: Engine) -> str:
    s = ("\nTRÁNH LẶP KHUÔN (bệnh nặng nhất của AI viết tiếng Việt):\n"
         "- CẤM mở nhiều câu liền bằng cùng một khuôn: \"Với …,\", \"Là một …,\", "
         "\"Không chỉ … mà còn\", \"Trong … ngày nay\", \"Có thể nói rằng\", "
         "\"Chính vì vậy\".\n"
         "- 2 câu liền kề PHẢI khác kiểu mở đầu; xoay vòng: kể thẳng (chủ ngữ "
         "trước) / câu hỏi / mệnh lệnh / câu ngắn cụt / lấy sự vật làm chủ ngữ.\n"
         "- Cụm sáo rỗng (\"đóng vai trò quan trọng\", \"vô cùng cần thiết\", "
         "\"bí quyết vàng\") tối đa 1 lần cả bài.\n")
    av = engine.avoid_phrases
    if av:
        s += "- Riêng kênh này TRÁNH các cụm: " + ", ".join(av) + ".\n"
    return s


def _norm_line(s: str) -> set:
    s = re.sub(r"[^\wàáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ ]",
               "", s.lower())
    return set(w for w in s.split() if len(w) > 1)


def _validate_script(raw: str, *, lo: int, hi: int, beats_min: int,
                     short: bool) -> tuple[str, list[str]]:
    """Kiểm KHUNG CỨNG bằng code; trả (kịch bản đã dọn, danh sách lỗi để gọi lại)."""
    viol: list[str] = []
    lines = raw.strip().splitlines()
    # cắt sentinel + mọi thứ sau nó — CHỈ nhận đúng dòng kết ===HẾT===
    # (không đếm dấu = chung chung: model hay in dòng '===' phân cách ở đầu/giữa
    #  bài bắt chước prompt -> cắt rỗng/cụt cả kịch bản)
    sent_at = None
    for i, ln in enumerate(lines):
        t = ln.strip()
        if _SENTINEL in t or re.fullmatch(r"=+\s*HẾT\s*=+", t):
            sent_at = i
            break
    if sent_at is not None:
        lines = lines[:sent_at]
    # dọn markdown/nhãn thừa (bỏ luôn * # inline để output luôn sạch)
    clean_lines = []
    for ln in lines:
        t = re.sub(r"[*#`]", "", ln).strip()
        if t:
            clean_lines.append(t)
    clean = "\n".join(clean_lines)

    n = len(clean.split())
    if sent_at is None and n < lo:
        viol.append(f"Bài có vẻ BỊ CẮT (thiếu dòng kết {_SENTINEL} và quá ngắn) "
                    f"— viết lại ĐẦY ĐỦ.")
    if n < lo:
        viol.append(f"Chỉ {n} {'âm tiết' if short else 'từ'}, DƯỚI mức tối thiểu "
                    f"{lo} — thêm câu insight cụ thể (cơ chế thật/số đời thường), "
                    f"không lặp ý, không độn filler.")
    elif n > hi:
        viol.append(f"{n} {'âm tiết' if short else 'từ'}, VƯỢT {hi} — cắt gọn lại.")
    if re.search(r"\d{1,2}:\d{2}", clean):
        viol.append("Còn mốc thời gian trong lời đọc — bỏ đi, chỉ xuất lời đọc thuần.")
    if short and len(clean_lines) < beats_min:
        viol.append(f"Chỉ {len(clean_lines)} câu, cần ít nhất {beats_min} câu "
                    f"(mỗi câu một dòng).")
    if short and len(clean_lines) >= 3:
        first, last = _norm_line(clean_lines[0]), _norm_line(clean_lines[-1])
        if first and last:
            ov = len(first & last) / max(1, min(len(first), len(last)))
            if ov < 0.3:
                viol.append("Câu CUỐI chưa LẶP LẠI câu MỞ ĐẦU để video loop — "
                            "sửa câu cuối thành nhắc lại ý câu 1.")
    return clean, viol


# ---------- VISUAL ANCHOR: giữ NHẤT QUÁN nhân vật/phong cách xuyên cảnh ----------

def generate_visual_anchor(engine: Engine, script: str, idea: str, *,
                           provider: str = "gemini",
                           api_key: str | None = None) -> str:
    """Sinh 1 'hồ sơ hình' TIẾNG ANH (nhân vật cố định + phong cách điện ảnh) từ
    kịch bản, gắn vào MỌI prompt ảnh để nhân vật & phong cách không đổi giữa các
    cảnh. Engine STOCK (B-roll thật) không cần → trả rỗng."""
    if engine.engine_kind == "stock":
        return ""
    aspect = "vertical 9:16" if engine.aspect.startswith("9:16") else "landscape 16:9"
    eng_style = (engine.meta.get("visual_style") or engine.style_anchor or "").strip()
    style_line = (f"Phần STYLE PHẢI bám đúng phong cách hình của kênh: \"{eng_style}\" "
                  f"(KHÔNG đổi sang phong cách khác).\n" if eng_style else "")
    prompt = (
        f"Đây là kịch bản một video (chủ đề: {idea}):\n\"\"\"\n{script[:1600]}\n\"\"\"\n\n"
        f"Tạo VISUAL ANCHOR bằng TIẾNG ANH để MỌI cảnh của video giữ NHẤT QUÁN "
        f"nhân vật & phong cách. {style_line}"
        f"Trả về NGẮN GỌN đúng 1 đoạn (KHÔNG JSON, không giải thích), theo mẫu:\n"
        f"CHARACTERS: <(các) nhân vật/chủ thể chính = mô tả ngoại hình + trang "
        f"phục CỐ ĐỊNH, ngắn>; STYLE: <đúng phong cách kênh ở trên, nhất quán, "
        f"{aspect}>.\n"
        f"Nếu kịch bản KHÔNG có nhân vật cụ thể (giải thích/thiên nhiên/trừu "
        f"tượng) thì bỏ CHARACTERS, chỉ mô tả STYLE + tông màu nhất quán."
    )
    try:
        out = _chat(prompt, provider=provider, api_key=api_key, model=None).strip()
        return re.sub(r"\s+", " ", out)[:600]
    except Exception:  # noqa: BLE001
        return ""


# ---------- STAGE 3: cắt cảnh + prompt ảnh từ kịch bản ----------

def generate_storyboard(engine: Engine, script: str, *, n_scenes: int = 8,
                        provider: str = "gemini",
                        api_key: str | None = None,
                        fmt: str = "youtube_long") -> list[Scene]:
    """Từ kịch bản đã có -> chia ~n_scenes cảnh (lời đọc NGUYÊN VĂN theo thứ tự) +
    prompt hình TIẾNG ANH mỗi cảnh; đánh dấu video cho hook + vài beat cao trào.
    Short-form: gần như MỌI cảnh cần chuyển động (khán giả dọc lướt rất nhanh)."""
    if fmt == "tiktok_short":
        video_rule = ("- \"video\": true cho HẦU HẾT các cảnh (video ngắn dọc "
                      "cần chuyển động liên tục); false chỉ cho cảnh tĩnh có "
                      "chủ đích.\n"
                      "- Khung hình DỌC 9:16: \"visual\" phải hợp khung dọc "
                      "(chủ thể trung tâm, cận cảnh).\n")
    else:
        video_rule = ("- \"video\": true cho cảnh MỞ ĐẦU và 2-3 cảnh cao trào "
                      "nhất; còn lại false.\n")

    # Engine STOCK: SNAP visual về kho từ khoá tìm được thật trên Pexels/Pixabay
    # (fix lỗi thực tế: LLM trả 'animated cross-section', 'text overlay', logo…)
    stock_block = ""
    kws = engine.stock_keywords if engine.engine_kind == "stock" else []
    if kws:
        stock_block = (
            "\nKÊNH TƯ LIỆU STOCK THẬT — LUẬT HÌNH ẢNH (BẮT BUỘC, ưu tiên trên "
            "mọi luật khác về \"visual\"):\n"
            "- Mỗi \"visual\" PHẢI là MỘT cụm tìm kiếm stock NGẮN 2-6 từ TIẾNG "
            "ANH, tả một cảnh quay B-roll CÓ THẬT tìm được trên Pexels/Pixabay "
            "(vd: \"person slumping at desk\", \"person standing up stretching\").\n"
            "- CHỌN cụm khớp nhất trong BỘ TỪ KHOÁ sau; chỉ khi không cụm nào đủ "
            "gần mới tự viết cụm mới CÙNG KIỂU (ngắn, literal, quay được bằng "
            "máy quay thật):\n"
            f"  BỘ TỪ KHOÁ: {', '.join(kws)}\n"
            "- CẤM TUYỆT ĐỐI trong \"visual\": animation/hoạt hình, cross-section/"
            "mặt cắt, cảnh hiển vi/microscopic, mô phỏng 3D, chữ trên hình/text "
            "overlay, logo/icon/nút subscribe, hiệu ứng glow/flash.\n"
            "- Câu disclaimer/câu chốt thương hiệu KHÔNG cần cảnh riêng — gộp "
            "narration của chúng vào cảnh liền trước.\n")

    prompt = (
        f"Đây là kịch bản thuyết minh của một video:\n\"\"\"\n{script}\n\"\"\"\n\n"
        f"Chia kịch bản thành khoảng {n_scenes} cảnh nối tiếp theo đúng THỨ TỰ "
        f"THỜI GIAN. Với mỗi cảnh:\n"
        f"- \"narration\": lấy NGUYÊN VĂN một đoạn liền của kịch bản (không sửa, "
        f"không bỏ chữ; ghép hết các đoạn phải ra đúng kịch bản gốc).\n"
        f"- \"visual\": mô tả hình ảnh cho cảnh đó bằng TIẾNG ANH (cụ thể, hợp "
        f"phong cách kênh).\n"
        f"{video_rule}"
        f"{stock_block}"
        f"CHỈ trả JSON array: "
        f'[{{"narration":"...","visual":"english description","video":false}}]'
    )
    out = _chat(prompt, provider=provider, api_key=api_key, model=None)
    try:
        data = _coerce_list(_json_from(out))
    except Exception:  # noqa: BLE001 — JSON hỏng → trả rỗng để caller dùng fallback tách câu
        data = []
    scenes = []
    for d in data:
        if not isinstance(d, dict):
            continue
        scenes.append(Scene(narration=str(d.get("narration", "")).strip(),
                            visual=str(d.get("visual", "")).strip(),
                            is_video=bool(d.get("video", False))))
    return [s for s in scenes if s.narration and s.visual]


def generate_scenes(engine: Engine, idea: str, *, n_scenes: int = 8,
                    language: str = "Tiếng Việt", provider: str = "gemini",
                    api_key: str | None = None, minutes: float = 4.0,
                    description: str = "", direction: str = "", hook: str = "",
                    fmt: str = "youtube_long"):
    """Quy trình chuẩn Revo: STAGE 2 (kịch bản đầy đủ) -> STAGE 3 (cắt cảnh).
    Trả về (scenes, script) để UI vừa sửa cảnh vừa xem kịch bản gốc."""
    if fmt == "tiktok_short":
        # short cho phép 20s–105s (đủ chỗ giải thích cơ chế); chặn bẫy 4 phút.
        minutes = min(max(minutes, 0.33), 1.75)
        n_scenes = max(5, round(minutes * 60 / 3.6))
    script = generate_script(engine, idea, minutes=minutes, language=language,
                             provider=provider, api_key=api_key,
                             description=description, direction=direction,
                             hook=hook, fmt=fmt)
    scenes = generate_storyboard(engine, script, n_scenes=n_scenes,
                                 provider=provider, api_key=api_key, fmt=fmt)
    # LƯỢT QA (kiểu Revo "polish"): biên tập viên rà & sửa cảnh — lỗi thì giữ bản gốc
    if scenes:
        try:
            scenes = _qa_scenes(engine, script, scenes,
                                provider=provider, api_key=api_key)
        except Exception:  # noqa: BLE001
            pass
    # nếu cắt cảnh hỏng, fallback: mỗi câu 1 cảnh
    if not scenes:
        import re as _re
        parts = [s.strip() for s in _re.split(r"(?<=[.!?…])\s+", script) if s.strip()]
        scenes = [Scene(narration=p, visual=idea) for p in parts]
    return scenes, script


def _qa_scenes(engine: Engine, script: str, scenes: list[Scene], *,
               provider: str, api_key: str | None) -> list[Scene]:
    """Lượt 2 — QA & sửa storyboard: đảm bảo narration ghép lại = nguyên văn kịch
    bản, visual đúng luật (stock searchable nếu engine stock). Trả bản đã sửa;
    kết quả rỗng/hỏng thì caller giữ bản gốc."""
    scenes_json = json.dumps([{"narration": s.narration, "visual": s.visual,
                               "video": s.is_video} for s in scenes],
                             ensure_ascii=False)
    kws = engine.stock_keywords if engine.engine_kind == "stock" else []
    stock_line = (f"BỘ TỪ KHOÁ STOCK (visual phải chọn/bám theo): "
                  f"{', '.join(kws)}\n" if kws else "")
    stock_rule = (
        "2) \"visual\" phải là cụm stock 2-6 từ tiếng Anh QUAY THẬT được trên "
        "Pexels/Pixabay; gặp visual kiểu animation/cross-section/microscopic/"
        "3D/chữ trên hình/logo/icon thì THAY bằng cụm gần nhất trong bộ từ "
        "khoá.\n" if kws else
        "2) \"visual\" phải cụ thể, tả được bằng một khung hình, tiếng Anh.\n")
    prompt = (
        f"Bạn là biên tập viên QA của kênh. Dưới đây là KỊCH BẢN gốc và JSON "
        f"CẢNH đã cắt.\n\nKỊCH BẢN:\n\"\"\"\n{script}\n\"\"\"\n\n"
        f"CẢNH (JSON): {scenes_json}\n\n{stock_line}"
        f"RÀ VÀ SỬA theo checklist — trả về JSON array CÙNG SCHEMA "
        f"[{{\"narration\":\"...\",\"visual\":\"...\",\"video\":false}}]:\n"
        f"1) NGUYÊN VĂN: ghép mọi \"narration\" theo thứ tự phải ra đúng 100% "
        f"kịch bản gốc (không thiếu, không thừa, không sửa chữ). Sai thì CHIA "
        f"LẠI narration, KHÔNG viết lại kịch bản.\n"
        f"{stock_rule}"
        f"3) Câu disclaimer / câu chốt thương hiệu không đứng cảnh riêng — gộp "
        f"vào cảnh liền trước.\n"
        f"4) Giữ nguyên số lượng cảnh hợp lý (không tách vụn, không gộp quá tay).\n"
        f"CHỈ trả JSON array, không giải thích."
    )
    out = _chat(prompt, provider=provider, api_key=api_key, model=None)
    data = _json_from(out)
    fixed = [Scene(narration=str(d.get("narration", "")).strip(),
                   visual=str(d.get("visual", "")).strip(),
                   is_video=bool(d.get("video", False)))
             for d in data]
    fixed = [s for s in fixed if s.narration and s.visual]
    # bảo hiểm: QA làm mất quá nửa nội dung -> giữ bản gốc
    orig_len = sum(len(s.narration) for s in scenes)
    new_len = sum(len(s.narration) for s in fixed)
    if not fixed or new_len < orig_len * 0.7:
        return scenes
    return fixed


def generate_seo(engine: Engine, idea: str, script: str, *,
                 language: str = "Tiếng Việt", provider: str = "gemini",
                 api_key: str | None = None) -> dict:
    prompt = (
        f"Viết metadata YouTube bằng {language} cho video \"{idea}\".\n"
        f"Nội dung: {script[:2000]}\n"
        f"Trả JSON: {{\"title\": \"<70 ký tự\", \"description\": \"...\", "
        f"\"tags\": [\"tag1\", ...]}}"
    )
    try:
        out = _chat(prompt, provider=provider, api_key=api_key, model=None)
        return _json_from(out)
    except Exception:
        return {"title": idea, "description": "", "tags": []}


# ---------- Build video ----------

@dataclass
class AiStudioJob:
    engine_id: str
    idea: str
    out_path: str
    scenes: list = field(default_factory=list)   # list[Scene] hoặc list[dict]
    n_scenes: int = 8
    language: str = "Tiếng Việt"
    minutes: float = 4.0
    fmt: str = "youtube_long"       # youtube_long (16:9) | tiktok_short (dọc 9:16)
    # cấu hình kênh (bộ não) — dùng khi build phải tự sinh kịch bản
    description: str = ""
    direction: str = ""
    hook: str = ""
    series_type: str = "anthology"
    # LLM
    llm_provider: str = "gemini"
    llm_api_key: str | None = None
    # ảnh
    image_provider: str = "pollinations"
    image_api_key: str | None = None
    visual_anchor: str = ""         # hồ sơ nhân vật/phong cách cố định (nhất quán cảnh)
    # TTS
    tts_provider: str = "edge"
    tts_voice: str = "vi-VN-NamMinhNeural"
    tts_api_key: str | None = None
    # nhạc nền (đường dẫn file, tuỳ chọn)
    music_path: str | None = None
    music_volume: float = 0.12
    # tuỳ chọn dựng
    subtitles: bool = True       # burn phụ đề vào video
    transitions: bool = True     # hiệu ứng mờ chuyển cảnh
    make_seo: bool = True        # sinh tiêu đề/mô tả/tag YouTube


def _scene_objs(job: AiStudioJob) -> list[Scene]:
    objs = []
    for s in job.scenes:
        if isinstance(s, Scene):
            objs.append(s)
        else:
            objs.append(Scene(narration=s.get("narration", ""),
                              visual=s.get("visual", ""),
                              is_video=bool(s.get("video", s.get("is_video", False)))))
    return objs


def build(job: AiStudioJob, progress=None) -> str:
    import shutil

    p = progress or (lambda *_: None)
    engine = load_engine(job.engine_id)
    scenes = _scene_objs(job)
    if not scenes:
        p("Đang sinh kịch bản…")
        scenes, _ = generate_scenes(engine, job.idea, n_scenes=job.n_scenes,
                                    language=job.language, provider=job.llm_provider,
                                    api_key=job.llm_api_key, minutes=job.minutes,
                                    description=job.description, direction=job.direction,
                                    hook=job.hook, fmt=job.fmt)
    if not scenes:
        raise RuntimeError("Không sinh được cảnh nào.")

    tmpdir = tempfile.mkdtemp(prefix="aistudio_")
    try:
        # short-form LUÔN dọc 9:16, bất kể engine khai báo gì (fix TikTok landscape)
        w, h = (720, 1280) if job.fmt == "tiktok_short" else engine.size()
        tts_prov = tts.get_provider(job.tts_provider)
        fade = 0.18 if job.transitions else 0.0
        # seed ổn định giữa các lần chạy (hash() built-in bị salt theo tiến trình)
        seed_base = int(hashlib.md5((job.idea or "").encode("utf-8")).hexdigest(), 16) % 100000

        # VISUAL ANCHOR: sinh 1 lần (nếu chưa có) để nhân vật/phong cách nhất quán cả video
        anchor = job.visual_anchor or ""
        if not anchor and engine.engine_kind != "stock" and job.llm_provider != "none":
            try:
                p("Đang khoá nhân vật & phong cách (visual anchor)…")
                anchor = generate_visual_anchor(
                    engine, "\n".join(s.narration for s in scenes), job.idea,
                    provider=job.llm_provider, api_key=job.llm_api_key)
            except Exception:  # noqa: BLE001
                anchor = ""

        clips, subs, t0 = [], [], 0.0
        for i, sc in enumerate(scenes):
            clip = os.path.join(tmpdir, f"scene_{i:03d}.mp4")
            _, dur = render_scene_clip(
                sc, clip, engine=engine, job=job, anchor=anchor, size=(w, h),
                index=i, total=len(scenes), seed_base=seed_base, fade=fade,
                tts_prov=tts_prov, tmpdir=tmpdir, progress=p)
            clips.append(clip)
            subs.append((t0, t0 + dur, sc.narration))
            t0 += dur

        p("Đang nối các cảnh…")
        cur = os.path.join(tmpdir, "stitched.mp4")
        ff.concat_scenes(clips, cur)

        if job.subtitles:
            p("Đang ghép phụ đề…")
            srt = os.path.join(tmpdir, "subs.srt")
            ff.build_srt(subs, srt)
            subbed = os.path.join(tmpdir, "subbed.mp4")
            try:
                ff.burn_subtitles(cur, srt, subbed)
                cur = subbed
            except Exception as e:  # noqa: BLE001
                p(f"⚠ Bỏ qua phụ đề (lỗi): {e}")

        if job.music_path and os.path.exists(job.music_path):
            p("Đang ghép nhạc nền…")
            ff.add_background_music(cur, job.music_path, job.out_path,
                                    music_volume=job.music_volume)
        else:
            shutil.copy(cur, job.out_path)

        # Stage 4 — SEO: tiêu đề / mô tả / tags YouTube
        if job.make_seo and job.llm_provider and job.llm_provider != "none":
            try:
                p("Đang tạo SEO (tiêu đề/mô tả/tags)…")
                script_txt = "\n".join(s.narration for s in scenes)
                seo = generate_seo(engine, job.idea, script_txt, language=job.language,
                                   provider=job.llm_provider, api_key=job.llm_api_key)
                seo_path = os.path.splitext(job.out_path)[0] + "_seo.txt"
                with open(seo_path, "w", encoding="utf-8") as f:
                    f.write("TIÊU ĐỀ:\n" + str(seo.get("title", "")) + "\n\n")
                    f.write("MÔ TẢ:\n" + str(seo.get("description", "")) + "\n\n")
                    tags = seo.get("tags", [])
                    f.write("TAGS:\n" + (", ".join(tags) if isinstance(tags, list)
                                         else str(tags)))
                p(f"Đã lưu SEO: {seo_path}")
            except Exception as e:  # noqa: BLE001
                p(f"⚠ Bỏ qua SEO (lỗi): {e}")

        # lưu kịch bản cạnh video
        script_txt = os.path.splitext(job.out_path)[0] + "_kichban.txt"
        Path(script_txt).write_text(
            "\n\n".join(f"[Cảnh {i+1}] {s.narration}" for i, s in enumerate(scenes)),
            encoding="utf-8")
        p(f"✅ Hoàn tất: {job.out_path}")
        return job.out_path
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)   # dọn ảnh/tiếng/cảnh tạm (kể cả khi lỗi)


def _tts_scene(prov, job: AiStudioJob, text: str, out_mp3: str):
    kw: dict = {}
    if job.tts_provider == "edge":
        kw.update(voice=job.tts_voice)
    elif job.tts_provider == "kokoro":
        kw.update(voice=job.tts_voice or "vi_diem_trinh")
    elif job.tts_provider == "openai":
        kw.update(voice=job.tts_voice or "alloy", api_key=job.tts_api_key)
    elif job.tts_provider == "elevenlabs":
        kw.update(voice_id=job.tts_voice, api_key=job.tts_api_key)
    elif job.tts_provider == "minimax":
        kw.update(voice_id=job.tts_voice, api_key=job.tts_api_key)
    elif job.tts_provider == "vixtts":
        # thiếu nhánh này thì voice user chọn bị bỏ qua -> luôn đọc bằng
        # file mẫu đầu tiên trong refs/
        kw.update(voice=job.tts_voice or "")
    prov.synth(text, out_mp3, **kw)


def render_scene_clip(sc: "Scene", out_mp4: str, *, engine, job: AiStudioJob,
                      anchor: str = "", size, index: int = 0, total: int = 0,
                      seed_base: int = 0, fade: float = 0.0, tts_prov=None,
                      tmpdir: str = "", progress=None) -> tuple[str, float]:
    """Dựng MỘT cảnh AI: sinh ảnh → đọc lời → Ken Burns → mp4.
    Trả (out_mp4, duration). Dùng chung cho build() và 'chèn cảnh AI' để
    logic hình/giọng/seed không lệch nhau."""
    import shutil

    p = progress or (lambda *_: None)
    w, h = size
    tts_prov = tts_prov or tts.get_provider(job.tts_provider)
    own_tmp = not tmpdir      # tự tạo tmpdir -> tự dọn (fix rò rỉ khi gọi đứng riêng)
    tmpdir = tmpdir or tempfile.mkdtemp(prefix="scene_")
    try:
        suffix = f"/{total}" if total else ""
        # Engine STOCK + có key Pexels -> dùng ảnh thật thay AI (đúng DNA kênh)
        img_provider = job.image_provider
        if (engine.engine_kind == "stock" and img_provider == "pollinations"
                and (job.image_api_key or os.environ.get("PEXELS_API_KEY"))):
            img_provider = "pexels"
        # AI tạo hình: SEED CỐ ĐỊNH cả video (cùng anchor) -> nhân vật/phong cách
        # đồng nhất giữa các cảnh; stock/pexels thì đổi seed cho đa dạng ảnh.
        seed = seed_base if img_provider == "pollinations" else seed_base + index
        p(f"Cảnh {index+1}{suffix}: sinh ảnh…")
        img = os.path.join(tmpdir, f"img_{index:03d}.jpg")
        images.gen_image(sc.image_prompt(engine, anchor), img, provider=img_provider,
                         width=w, height=h, seed=seed, api_key=job.image_api_key)

        p(f"Cảnh {index+1}{suffix}: đọc lời…")
        mp3 = os.path.join(tmpdir, f"voice_{index:03d}.mp3")
        _tts_scene(tts_prov, job, sc.narration, mp3)
        dur = max(1.2, ff.get_duration(mp3))

        ff.ken_burns_scene(img, mp3, out_mp4, duration=dur, size=(w, h),
                           zoom_in=(index % 2 == 0), fade=fade)
        return out_mp4, dur
    finally:
        if own_tmp:
            shutil.rmtree(tmpdir, ignore_errors=True)
